package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.SandboxExchange.*;
import static com.vodplatform.worker.queue.SandboxStatus.*;
import static java.util.concurrent.TimeUnit.MILLISECONDS;
import static java.util.concurrent.TimeUnit.SECONDS;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.UUID;

/** Single supervisor under Docker init. Only a fresh container can take over an interrupted claim. */
final class SandboxSupervisor {
    private final SandboxExchange files;
    private final Path mount;
    private FileChannel guard;
    private Object guardedFence;

    SandboxSupervisor(SandboxExchange files, Path mount) {
        this.files = files;
        this.mount = mount;
    }

    static void start() {
        Path mount = Path.of(System.getenv("MEDIA_SANDBOX_DIR"));
        try (var exchange = new SandboxExchange(mount)) {
            new SandboxSupervisor(exchange, mount).serve();
        } catch (IOException | InterruptedException failure) {
            throw new IllegalStateException("Media sandbox supervisor stopped");
        }
    }

    private void serve() throws IOException, InterruptedException {
        try {
            files.create(CONTROL, BOOT, new byte[0]);
        } catch (FileAlreadyExistsException restart) {
            // Keep one stable inode across container restarts while the worker holds the volume.
        }
        try (FileChannel owner = files.open(CONTROL, BOOT);
             var lock = owner.tryLock()) {
            if (lock == null) throw new IOException("Another supervisor is running");
            // Load the bounded parser before advertising readiness, outside the first job's deadline.
            ChapterData.process("{\"chapters\":[]}".getBytes(StandardCharsets.US_ASCII));
            var generation = ByteBuffer.wrap(UUID.randomUUID().toString().getBytes(StandardCharsets.US_ASCII));
            while (generation.hasRemaining()) owner.write(generation);
            owner.truncate(36);
            scan(true);
            while (true) {
                scan(false);
                MILLISECONDS.sleep(100);
            }
        } finally {
            if (guard != null) guard.close();
        }
    }

    void scan(boolean startup) throws IOException, InterruptedException {
        for (UUID job : files.jobs()) {
            try {
                process(job, startup);
            } catch (IOException invalidJob) {
                // Never let one planted name restart the supervisor and replay unrelated work.
                try {
                    if (!files.exists(job, STATUS)) files.publish(job, STATUS, FAILED.bytes());
                } catch (IOException cannotReport) {
                    // No safe terminal publication. The worker retains the files and fences dispatch.
                }
            }
        }
    }

    private void process(UUID job, boolean startup) throws IOException, InterruptedException {
        // The worker retires the triggers before removing STATUS. Read them after the status check.
        try {
            if (files.published(job, STATUS)) {
                if (startup) SandboxStatus.parse(files.read(job, STATUS, 64));
                return;
            }
        } catch (NoSuchFileException retired) {
            // The worker can collect this terminal between published() and read() during startup.
            return;
        } catch (IOException invalidStatus) {
            // A malformed marker is not a terminal result. Only restart may reclaim an interrupted job.
            if (!startup || (!files.exists(job, CLAIM) && !files.exists(job, CANCEL))) throw invalidStatus;
            files.delete(job, STATUS);
        }
        boolean claimed = files.exists(job, CLAIM);
        if (claimed && !startup) return;
        if (!claimed && !files.published(job, REQUEST) && !files.exists(job, CANCEL)) return;
        if (claimed) {
            // A crash between exclusive reservation and rename can leave an empty status and a temp.
            files.delete(job, STATUS);
            files.delete(job, STATUS + ".tmp");
        } else {
            files.create(job, CLAIM, new byte[0]);
        }
        files.publish(job, STATUS, execute(job, claimed).bytes());
    }

    private SandboxStatus execute(UUID job, boolean interrupted) throws IOException, InterruptedException {
        if (files.exists(job, CANCEL)) return CANCELLED;
        if (interrupted) {
            // CREATE_NEW makes a second interrupted attempt terminal, including a crash before exec.
            files.create(job, RERUN, new byte[0]);
            for (int i = 0; i < 5; i++) files.delete(job, "out-" + i);
            files.delete(job, SandboxArtwork.INFO);
        }
        var operation = SandboxOperation.parse(files.read(job, REQUEST, 128));
        if (!files.exists(job, INPUT) || files.exists(job, OUTPUT)) return FAILED;
        guardDispatch();
        if (operation == SandboxOperation.CHAPTERS) {
            byte[] raw = files.read(job, INPUT, com.vodplatform.worker.probe.ChapterProbe.INPUT_LIMIT);
            if (files.exists(job, CANCEL)) return CANCELLED;
            files.create(job, OUTPUT, ChapterData.process(raw));
            return files.exists(job, CANCEL) ? CANCELLED : DONE;
        }
        if (operation != SandboxOperation.CHECK_FRAME) {
            try {
                new SandboxArtwork(files, mount, job, operation, System.nanoTime()).produce();
                return files.exists(job, CANCEL) ? CANCELLED : DONE;
            } catch (IOException | IllegalArgumentException | java.awt.color.CMMException rejected) {
                return files.exists(job, CANCEL) ? CANCELLED : FAILED;
            }
        }
        var builder = new ProcessBuilder(operation.command(job)).directory(mount.toFile())
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment().clear();
        long start = System.nanoTime();
        Process child = builder.start();
        boolean exited;
        try {
            child.getOutputStream().close();
            while (!(exited = child.waitFor(50, MILLISECONDS))) {
                if (files.exists(job, CANCEL) || expired(start)) break;
            }
        } finally {
            stopGroup(child);
        }
        // Linearize the outcome after teardown, including a cancel that raced exit or the deadline.
        if (files.exists(job, CANCEL)) return CANCELLED;
        return exited && !expired(start) && child.exitValue() == 0 ? DONE : FAILED;
    }

    private void guardDispatch() throws IOException {
        // An open descriptor pins the old inode even if a later dispatch reuses the job UUID.
        // Stat only. Closing a second descriptor for the same inode can release POSIX locks.
        Object current = files.fenceKey();
        if (guard != null) {
            if (guardedFence.equals(current)) throw new IOException("Previous dispatch not retired");
            guard.close();
            guard = null;
        }
        if (current != null) {
            guard = files.guardPendingFence(current);
            guardedFence = current;
        }
    }

    private static boolean expired(long start) {
        return System.nanoTime() - start >= SECONDS.toNanos(20);
    }

    static void stopGroup(Process child) throws InterruptedException {
        // setsid makes the child its own process group leader. Bash supplies kill on trixie-slim.
        // The sole variable is a kernel PID, never any part of a request.
        try {
            // Stop the leader first. This also covers cancellation before setsid establishes the PGID.
            if (child.isAlive()) child.destroyForcibly();
            if (!child.waitFor(1, SECONDS)) throw new IOException("Child did not exit");
            Process drain = new ProcessBuilder("/bin/bash", "-c", """
                    while kill -0 -- "-$1" 2>/dev/null; do
                        kill -KILL -- "-$1" 2>/dev/null || true
                        sleep .01 || exit 1
                    done
                    """, "kill-group", Long.toString(child.pid())).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!drain.waitFor(2, SECONDS) || drain.exitValue() != 0) {
                drain.destroyForcibly();
                throw new IOException("Group did not exit");
            }
        } catch (IOException unsafe) {
            // Fail the supervisor rather than publish a terminal result while a group may still be running.
            throw new IllegalStateException("Cannot stop sandbox group");
        }
    }
}
