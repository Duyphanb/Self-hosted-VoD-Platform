package com.vodplatform.worker.probe.process;

import java.io.IOException;
import java.io.InputStream;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.SequencedSet;
import java.util.concurrent.CancellationException;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Runs one media tool (FFprobe here, FFmpeg in Issue 5.5) under the ADR-010 D6-D10 process rules
 * (SECURITY.md Media Processing Safeguards): a typed argument list started without a shell, stdin closed,
 * an environment cleared to PATH, LANG and HOME, stdout and stderr drained concurrently into bounded
 * {@link OutputSink}s so a full pipe never stalls the tool, and a deadline that kills the whole process
 * tree, descendants first. Exit values are reported, never interpreted: callers treat any non-zero exit as
 * a failure and must not depend on specific values, which differ between FFmpeg releases.
 *
 * <p>While the tool runs, its descendants are listed every {@link #TREE_POLL}. A descendant that outlives the
 * tool is re-parented away from it, but is still targeted when the run ends. File writers require confirmed
 * exit before their reservation can be released. A child started and orphaned between two listings cannot be
 * found; FFprobe and FFmpeg start no processes, so this bound concerns a misbehaving or compromised tool.
 */
public final class MediaProcessRunner {
    /** The only variables a media tool inherits; everything else in the worker environment is dropped. */
    public static final List<String> INHERITED_VARIABLES = List.of("PATH", "LANG", "HOME");
    static final Duration KILL_WAIT = Duration.ofSeconds(5);
    static final Duration DRAIN_GRACE = Duration.ofSeconds(2);
    static final Duration TREE_POLL = Duration.ofMillis(100);
    private static final Logger log = LoggerFactory.getLogger(MediaProcessRunner.class);
    private final Map<String, String> environment;

    /** Inherits PATH, LANG and HOME from the worker's own environment. */
    public MediaProcessRunner() {
        this(System::getenv);
    }

    /** Inherits PATH, LANG and HOME, where set, from {@code parentEnvironment} (a lookup by variable name). */
    public MediaProcessRunner(Function<String, String> parentEnvironment) {
        Objects.requireNonNull(parentEnvironment, "parentEnvironment");
        Map<String, String> inherited = new LinkedHashMap<>();
        for (String name : INHERITED_VARIABLES) {
            String value = parentEnvironment.apply(name);
            if (value != null) inherited.put(name, value);
        }
        this.environment = Map.copyOf(inherited);
    }

    /**
     * Starts {@code command} (executable first) and waits until it exits and its output is drained, or until
     * {@code timeout} has passed; then the process tree is killed and the result is {@link Result#timedOut()}.
     * Descendants still running when the run ends are killed on every outcome.
     *
     * @throws IOException when the executable cannot be started
     * @throws InterruptedException when the calling thread is interrupted; the process tree is killed first
     */
    public Result run(List<String> command, Duration timeout, OutputSink stdout, OutputSink stderr)
            throws IOException, InterruptedException {
        return run(command, timeout, stdout, stderr, () -> false);
    }

    /** The cancellation signal is checked while waiting. The same tree cleanup runs on cancellation. */
    public Result run(List<String> command, Duration timeout, OutputSink stdout, OutputSink stderr,
                      BooleanSupplier cancelled) throws IOException, InterruptedException {
        return run(command, timeout, stdout, stderr, cancelled, false);
    }

    /** Optional chapters must never start a second operation with a live probe. */
    public Result runExclusive(List<String> command, Duration timeout, OutputSink stdout, OutputSink stderr,
                               BooleanSupplier cancelled) throws IOException, InterruptedException {
        return run(command, timeout, stdout, stderr, cancelled, true);
    }

    /** A direct file writer must stop before the caller can discard its workspace or shrink its reservation. */
    public Result runFileWriter(List<String> command, Duration timeout, BooleanSupplier cancelled)
            throws IOException, InterruptedException {
        return run(command, timeout, (b, n) -> {}, (b, n) -> {}, cancelled, true);
    }

    /** No process exists and no input could have been read. Later cancellation still kills the tree. */
    public static final class CancelledBeforeStart extends CancellationException {
        private CancelledBeforeStart() {
            super("Media process cancelled");
        }
    }

    public static final class ProcessDidNotStop extends RuntimeException {
        public ProcessDidNotStop() {
            super("Media writer exit could not be confirmed");
        }
    }

    private Result run(List<String> command, Duration timeout, OutputSink stdout, OutputSink stderr,
                       BooleanSupplier cancelled, boolean writesFiles) throws IOException, InterruptedException {
        List<String> arguments = checked(command);
        if (timeout == null || timeout.isNegative() || timeout.isZero()) {
            throw new IllegalArgumentException("Timeout must be positive");
        }
        Objects.requireNonNull(stdout, "stdout");
        Objects.requireNonNull(stderr, "stderr");
        Objects.requireNonNull(cancelled, "cancelled");
        if (cancelled.getAsBoolean()) throw new CancelledBeforeStart();
        ProcessBuilder builder = new ProcessBuilder(arguments);
        builder.environment().clear();
        builder.environment().putAll(environment);
        long deadline = System.nanoTime() + timeout.toNanos();
        return runStarted(builder.start(), deadline, stdout, stderr, cancelled, writesFiles);
    }

    static Result runStarted(Process process, long deadline, OutputSink stdout, OutputSink stderr,
                             BooleanSupplier cancelled, boolean writesFiles) throws InterruptedException {
        ProcessTree tree = new ProcessTree(process);
        try {
            closeStdin(process);
            Drain out = Drain.start(process.getInputStream(), stdout, "media-stdout-" + process.pid());
            Drain err = Drain.start(process.getErrorStream(), stderr, "media-stderr-" + process.pid());
            if (!tree.waitFor(deadline, cancelled)) {
                tree.kill();
                out.await(DRAIN_GRACE);
                err.await(DRAIN_GRACE);
                return Result.TIMED_OUT;
            }
            // The deadline covers draining too: a descendant that outlived the tool may hold the pipes open.
            long drainDeadline = Math.max(deadline, System.nanoTime() + DRAIN_GRACE.toNanos());
            if (!awaitDrain(out, drainDeadline, cancelled) || !awaitDrain(err, drainDeadline, cancelled)) {
                log.warn("Media process {} exited but its output stayed open past the deadline", process.pid());
                tree.kill();
                out.await(DRAIN_GRACE);
                err.await(DRAIN_GRACE);
                return Result.TIMED_OUT;
            }
            out.rethrowSinkFailure();
            err.rethrowSinkFailure();
            return new Result(false, process.exitValue());
        } finally {
            // A timeout can already have attempted the kill. Cancellation and interruption come here directly.
            try {
                tree.kill();
            } finally {
                if (writesFiles && !tree.stopped) throw new ProcessDidNotStop();
            }
        }
    }

    /** Waits for {@code handle} to disappear until {@code deadline}; false when interrupted while waiting. */
    private static boolean awaitExit(ProcessHandle handle, long deadline) {
        while (handle.isAlive() && System.nanoTime() - deadline < 0) {
            try {
                Thread.sleep(10);
            } catch (InterruptedException e) {
                return false;
            }
        }
        return true;
    }

    private static Duration until(long deadline) {
        return Duration.ofNanos(Math.max(deadline - System.nanoTime(), 0));
    }

    private static boolean awaitDrain(Drain drain, long deadline, BooleanSupplier cancelled)
            throws InterruptedException {
        while (true) {
            if (cancelled.getAsBoolean()) throw new CancellationException("Media process cancelled");
            Duration remaining = until(deadline);
            Duration poll = remaining.compareTo(TREE_POLL) < 0 ? remaining : TREE_POLL;
            if (drain.await(poll)) return true;
            if (remaining.isZero()) return false;
        }
    }

    private static void closeStdin(Process process) {
        try {
            process.getOutputStream().close();
        } catch (IOException ignored) {
            // The tool already exited; it can no longer read stdin either way.
        }
    }

    private static List<String> checked(List<String> command) {
        if (command == null || command.isEmpty()) throw new IllegalArgumentException("Command must name an executable");
        for (String argument : command) {
            if (argument == null || argument.indexOf('\0') >= 0) {
                throw new IllegalArgumentException("Command arguments must be text without NUL characters");
            }
        }
        if (command.getFirst().isBlank()) throw new IllegalArgumentException("Command must name an executable");
        return List.copyOf(command);
    }

    /** How the tool finished: its exit code, or {@link #timedOut()} when the deadline killed its tree. */
    public record Result(boolean timedOut, int exitCode) {
        static final Result TIMED_OUT = new Result(true, -1);

        public boolean succeeded() {
            return !timedOut && exitCode == 0;
        }
    }

    /**
     * The tool and every descendant listed while it ran. A {@link ProcessHandle} also carries the process
     * start time, so a remembered handle never matches a later process that reuses the PID.
     */
    private static final class ProcessTree {
        /** Pruned of exited processes past this size, so a tool that keeps starting processes stays bounded. */
        private static final int MAX_REMEMBERED = 256;
        private final Process process;
        private final SequencedSet<ProcessHandle> remembered = new LinkedHashSet<>();
        private boolean killed;
        private boolean stopped;

        ProcessTree(Process process) {
            this.process = process;
        }

        /** Waits for the tool to exit until {@code deadline}, listing its descendants every {@link #TREE_POLL}. */
        boolean waitFor(long deadline, BooleanSupplier cancelled) throws InterruptedException {
            while (true) {
                long remaining = deadline - System.nanoTime();
                if (remaining <= 0) return !process.isAlive();
                if (cancelled.getAsBoolean()) throw new CancellationException("Media process cancelled");
                if (process.waitFor(Math.min(remaining, TREE_POLL.toNanos()), TimeUnit.NANOSECONDS)) return true;
                remember();
            }
        }

        /**
         * Kills the remembered and current descendants, then the tool. {@link Process#descendants()} lists
         * breadth first and later listings only add processes, so an ancestor is always remembered before its
         * descendants: the reversed order kills each process while its parent can still reap it, instead of
         * orphaning it first. Does nothing when no process of the tree is alive, or when it already ran.
         */
        void kill() {
            if (killed) return;
            killed = true;
            boolean interrupted = Thread.interrupted();
            boolean waiting = true;
            boolean toolExited = !process.isAlive();
            long deadline = System.nanoTime() + KILL_WAIT.toNanos();
            try {
                for (int round = 0; round < 3; round++) {
                    remember();
                    List<ProcessHandle> alive = remembered.reversed().stream().filter(ProcessHandle::isAlive).toList();
                    if (alive.isEmpty()) break;
                    if (toolExited && round == 0) {
                        log.warn("Media process {} exited and left {} descendant process(es) running; killing them",
                                process.pid(), alive.size());
                    }
                    for (ProcessHandle descendant : alive) {
                        descendant.destroyForcibly();
                        if (waiting && !awaitExit(descendant, deadline)) {
                            waiting = false;
                            interrupted = true;
                        }
                    }
                }
                if (process.isAlive()) {
                    process.destroyForcibly();
                    if (waiting) {
                        try {
                            process.waitFor(until(deadline).toNanos(), TimeUnit.NANOSECONDS);
                        } catch (InterruptedException e) {
                            interrupted = true;
                        }
                    }
                }
                long survivors = remembered.stream().filter(ProcessHandle::isAlive).count() + (process.isAlive() ? 1 : 0);
                stopped = survivors == 0;
                if (!stopped) {
                    log.warn("{} media process(es) of tree {} still alive after a forced kill", survivors, process.pid());
                }
            } finally {
                if (interrupted) Thread.currentThread().interrupt();
            }
        }

        /** Adds the tool's current descendants; once it has exited they are re-parented and no longer listed. */
        private void remember() {
            if (!process.isAlive()) return;
            process.descendants().forEach(remembered::add);
            if (remembered.size() > MAX_REMEMBERED) remembered.removeIf(handle -> !handle.isAlive());
        }
    }

    /** Copies one process stream into its sink on a daemon thread until end of stream. */
    private static final class Drain implements Runnable {
        private final InputStream in;
        private final OutputSink sink;
        private final Thread thread;
        private volatile RuntimeException failure;

        private Drain(InputStream in, OutputSink sink, String name) {
            this.in = in;
            this.sink = sink;
            this.thread = Thread.ofPlatform().daemon().name(name).unstarted(this);
        }

        static Drain start(InputStream in, OutputSink sink, String name) {
            Drain drain = new Drain(in, sink, name);
            drain.thread.start();
            return drain;
        }

        @Override
        public void run() {
            byte[] buffer = new byte[8192];
            try (in) {
                for (int read; (read = in.read(buffer)) != -1; ) {
                    // After a sink failure keep reading, so the tool never blocks on a full pipe.
                    if (read > 0 && failure == null) accept(buffer, read);
                }
            } catch (IOException ignored) {
                // The stream closed because the process died; there is nothing more to drain.
            } finally {
                if (failure == null) {
                    try {
                        sink.end();
                    } catch (RuntimeException e) {
                        failure = e;
                    }
                }
            }
        }

        private void accept(byte[] buffer, int length) {
            try {
                sink.accept(buffer, length);
            } catch (RuntimeException e) {
                failure = e;
            }
        }

        boolean await(Duration wait) throws InterruptedException {
            return thread.join(wait);
        }

        void rethrowSinkFailure() {
            if (failure != null) throw new IllegalStateException("Media output sink failed", failure);
        }
    }
}
