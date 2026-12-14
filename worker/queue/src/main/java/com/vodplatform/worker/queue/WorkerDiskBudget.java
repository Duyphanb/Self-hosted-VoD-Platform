package com.vodplatform.worker.queue;

import static com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK;
import static com.vodplatform.worker.probe.WorkerFailureCode.INTERNAL_ERROR;
import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;

import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.transcode.EncodeByteBudget;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** D27 disk calculations and the one-second encode/upload reserve monitor. */
final class WorkerDiskBudget implements AutoCloseable {
    private static final Logger log = LoggerFactory.getLogger(WorkerDiskBudget.class);
    private final DirectorySize directorySize;
    private final long overhead;
    private static final long MIB = 1024L * 1024;
    private final EncodeByteBudget outputBudget;
    private final long reserve;
    private final FreeSpace freeSpace;
    private final ScheduledExecutorService sampler = Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("worker-disk-watchdog").factory());

    WorkerDiskBudget(int outputKbps, int reserveMib, FreeSpace freeSpace) {
        this(new EncodeByteBudget(outputKbps), reserveMib, 0, freeSpace, ignored -> 0);
    }

    WorkerDiskBudget(EncodeByteBudget outputBudget, int reserveMib, long overhead) {
        this(outputBudget, reserveMib, overhead, path -> Files.getFileStore(path).getUsableSpace(),
                WorkerDiskBudget::allocatedTree);
    }

    WorkerDiskBudget(EncodeByteBudget outputBudget, int reserveMib, long overhead, FreeSpace freeSpace,
                     DirectorySize directorySize) {
        this.overhead = overhead;
        this.directorySize = directorySize;
        if (reserveMib <= 0) throw new IllegalArgumentException("Disk budget must be positive");
        this.outputBudget = outputBudget;
        this.reserve = reserveMib * MIB;
        this.freeSpace = freeSpace;
    }

    void beforeDownload(Path jobDirectory, long rawBytes) {
        if (usableSpace(jobDirectory) - reserve < rawBytes) throw insufficient();
    }

    long requiredAfterProbe(long rawBytes, Duration duration) {
        long output = outputBudget.totalBytes(duration);
        return reserve + Math.max(output, 2 * output - rawBytes);
    }

    void afterProbe(Path jobDirectory, long rawBytes, Duration duration) {
        if (usableSpace(jobDirectory) < requiredAfterProbe(rawBytes, duration)) throw insufficient();
    }

    Watch watch(Path jobDirectory, Runnable cancelUpload) {
        return new Watch(jobDirectory, cancelUpload, Long.MAX_VALUE);
    }

    Watch watchEncode(Path job, long sourceBytes, Duration duration) {
        long limit = Math.addExact(sourceBytes, Math.addExact(outputBudget.totalBytes(duration), overhead));
        return new Watch(job, () -> {}, limit);
    }

    void beforeUpload(Path hls, Duration duration) {
        checkFootprint(hls, outputBudget.totalBytes(duration));
    }

    private void checkFootprint(Path directory, long limit) {
        long bytes;
        try {
            bytes = directorySize.bytes(directory);
        } catch (IOException | RuntimeException ignored) {
            throw new WorkerFailureException(INTERNAL_ERROR, "Worker disk usage could not be determined");
        }
        if (bytes > limit) {
            log.error("Measured worker output of {} bytes exceeded the {} byte bound", bytes, limit);
            throw new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "Worker output exceeded the disk bound");
        }
    }

    // GNU du includes directories and extent blocks. Retry a traversal racing the sink's atomic rename.
    static long allocatedTree(Path directory) throws IOException {
        var runner = new MediaProcessRunner();
        var command = List.of("/usr/bin/du", "-s", "-B1", "--", directory.toString());
        for (int attempt = 0; attempt < 2; attempt++) {
            var output = new ByteArrayOutputStream();
            try {
                var result = runner.run(command, Duration.ofSeconds(2), (bytes, length) -> {
                    if (output.size() + length > 8192) throw new IllegalStateException("Invalid du output");
                    output.write(bytes, 0, length);
                }, (bytes, length) -> {});
                if (result.succeeded()) {
                    String line = output.toString(StandardCharsets.US_ASCII);
                    long size = Long.parseLong(line.substring(0, line.indexOf('	')));
                    if (size < 0) throw new IOException("Invalid disk usage");
                    return size;
                }
                if (result.timedOut()) break;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("Disk usage interrupted", e);
            }
        }
        throw new IOException("Unable to measure worker directory");
    }

    private long usableSpace(Path path) {
        try {
            return freeSpace.bytes(path);
        } catch (IOException ignored) {
            throw new WorkerFailureException(INTERNAL_ERROR, "Worker free space could not be determined");
        }
    }

    private static WorkerFailureException insufficient() {
        return new WorkerFailureException(INSUFFICIENT_DISK, "Worker free space is below the disk budget");
    }

    @Override
    public void close() {
        sampler.shutdownNow();
    }

    @FunctionalInterface
    interface FreeSpace {
        long bytes(Path path) throws IOException;
    }

    @FunctionalInterface
    interface DirectorySize {
        long bytes(Path directory) throws IOException;
    }

    final class Watch implements AutoCloseable {
        private final long limit;
        private final ScheduledFuture<?> future;
        private volatile WorkerFailureException failure;
        private boolean closed;

        private Watch(Path directory, Runnable cancelUpload, long limit) {
            this.limit = limit;
            sample(directory, cancelUpload);
            future = sampler.scheduleAtFixedRate(() -> sample(directory, cancelUpload), 1, 1, TimeUnit.SECONDS);
        }

        private synchronized void sample(Path directory, Runnable cancelUpload) {
            if (closed || failure != null) return;
            try {
                if (usableSpace(directory) < reserve) throw insufficient();
                if (limit != Long.MAX_VALUE) checkFootprint(directory, limit);
            } catch (WorkerFailureException diskFailure) {
                failure = diskFailure;
                cancelUpload.run();
            }
        }

        boolean failed() {
            return failure != null;
        }

        void check() {
            WorkerFailureException result = failure;
            if (result != null) throw result;
        }

        @Override
        public synchronized void close() {
            closed = true;
            future.cancel(false);
        }
    }
}
