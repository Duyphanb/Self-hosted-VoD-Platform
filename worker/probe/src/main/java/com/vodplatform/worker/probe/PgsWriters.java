package com.vodplatform.worker.probe;

import static com.vodplatform.worker.probe.WorkerFailureCode.PROBE_FAILED;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.CREATE_NEW;
import static java.nio.file.StandardOpenOption.READ;
import static java.nio.file.StandardOpenOption.WRITE;

import com.vodplatform.worker.probe.process.MediaProcessRunner;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/**
 * RLIMIT_FSIZE protects the seekable Matroska file. SUP has a different D6 cap in the same
 * FFmpeg run. Drain private job FIFOs and enforce that cap before each disk write.
 */
final class PgsWriters implements AutoCloseable {
    private final List<SeekableByteChannel> anchors = new ArrayList<>();
    private final List<Future<?>> copies = new ArrayList<>();
    private final ExecutorService readers = Executors.newThreadPerTaskExecutor(
            Thread.ofPlatform().daemon().name("pgs-writer-", 0).factory());

    static Path pipe(Path raw, int index) {
        return raw.resolveSibling("pgs-" + index + ".fifo");
    }

    void start(MediaProcessRunner runner, Path raw, List<Integer> indices, long limit,
               BooleanSupplier cancelled) throws IOException, InterruptedException {
        if (indices.isEmpty()) return;
        var command = new ArrayList<>(List.of("/usr/bin/mkfifo", "-m", "600", "--"));
        for (int index : indices) command.add(pipe(raw, index).toString());
        var result = runner.run(command, Duration.ofSeconds(5), (b, n) -> {}, (b, n) -> {}, cancelled);
        if (!result.succeeded()) throw new IOException("Cannot create private subtitle pipes");
        for (int index : indices) {
            Path fifo = pipe(raw, index);
            // Linux RDWR never waits for a peer. Open the real reader synchronously while this
            // writer is held, so even a child that never opens its output cannot strand a reader.
            anchors.add(Files.newByteChannel(fifo, READ, WRITE, NOFOLLOW_LINKS));
            InputStream input = Files.newInputStream(fifo, READ, NOFOLLOW_LINKS);
            Path output = raw.resolveSibling("pgs-" + index + ".sup");
            try {
                copies.add(readers.submit(() -> {
                    drain(input, output, limit);
                    return null;
                }));
            } catch (RuntimeException | Error failure) {
                input.close();
                throw failure;
            }
        }
    }

    private static void drain(InputStream input, Path output, long remaining) throws IOException {
        try (input; var file = Files.newOutputStream(output, CREATE_NEW, WRITE, NOFOLLOW_LINKS)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                // Drain the last packet even at the limit. The closed-file check rejects equality.
                int allowed = (int) Math.min(remaining, count);
                if (allowed > 0) file.write(buffer, 0, allowed);
                remaining -= allowed;
            }
        }
    }

    boolean failed() {
        return copies.stream().anyMatch(copy -> copy.state() == Future.State.FAILED);
    }

    @Override
    public void close() throws IOException {
        // Drop our FIFO anchors before joining. A surviving FFmpeg may still own another writer.
        IOException error = null;
        for (var anchor : anchors) {
            try {
                anchor.close();
            } catch (IOException failure) {
                error = failure;
            }
        }
        readers.shutdown();
        boolean interrupted = Thread.interrupted();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        try {
            while (!readers.isTerminated()) {
                long remaining = deadline - System.nanoTime();
                if (remaining <= 0) throw new StreamSelector.WriterDidNotStop();
                try {
                    readers.awaitTermination(remaining, TimeUnit.NANOSECONDS);
                } catch (InterruptedException e) {
                    interrupted = true;
                }
            }
        } finally {
            if (interrupted) Thread.currentThread().interrupt();
        }
        if (error != null) throw error;
        if (failed()) throw new WorkerFailureException(PROBE_FAILED, "Subtitle stream copy failed");
    }
}
