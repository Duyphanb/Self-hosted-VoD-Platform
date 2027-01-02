package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.SandboxExchange.*;
import static java.util.concurrent.TimeUnit.MILLISECONDS;
import static java.util.concurrent.TimeUnit.SECONDS;

import com.vodplatform.worker.transcode.WebpVariants;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;

/** D8 dispatch. Status controls collection and pacing only. No disk reservation is owned by this transport. */
final class MediaSandbox implements HealthIndicator, AutoCloseable {
    private static final Logger log = LoggerFactory.getLogger(MediaSandbox.class);
    private static final List<String> FILES = List.of(REQUEST, CANCEL, INPUT, OUTPUT, CLAIM, RERUN,
            REQUEST + ".tmp", STATUS + ".tmp", STATUS);
    private static final long CHAPTER_CANCEL_RESERVE = MILLISECONDS.toNanos(650);
    private final MediaSlot slot;
    private final SandboxExchange files;
    private final long operationWait;
    private final long terminalWait;
    private volatile UUID fencedGeneration;

    MediaSandbox(MediaSlot slot, SandboxExchange files, long operationWait, long terminalWait) {
        this.slot = slot;
        this.files = files;
        this.operationWait = operationWait;
        this.terminalWait = terminalWait;
    }

    static MediaSandbox initialize(MediaSlot slot, Path mount, int sizeMb) throws IOException {
        var store = Files.getFileStore(mount);
        if (!mount.isAbsolute() || mount.normalize().startsWith("/tmp") || Files.isSymbolicLink(mount)
                || !store.type().equals("tmpfs")
                || sizeMb < 1 || sizeMb > 256 || store.getTotalSpace() != (long) sizeMb << 20) {
            throw new IOException("Expected a size-limited sandbox tmpfs");
        }
        var sandbox = new MediaSandbox(slot, new SandboxExchange(mount), SECONDS.toNanos(25), SECONDS.toNanos(5));
        sandbox.recover();
        return sandbox;
    }

    void recover() {
        try {
            Set<UUID> stale = files.jobs();
            if (files.exists(CONTROL, FENCE)) {
                // An incomplete write or a crash while armed must never count as clearance.
                fencedGeneration = generation();
                String saved = new String(files.read(CONTROL, FENCE, 36), StandardCharsets.US_ASCII);
                if (saved.length() == 36 && saved.indexOf(0) < 0) fencedGeneration = UUID.fromString(saved);
            }
            for (UUID job : stale) cancel(job);
            if (fencedGeneration != null) {
                available();
                return;
            }
            long start = System.nanoTime();
            for (UUID job : stale) {
                if (await(job, start, terminalWait) == null) {
                    fence(null);
                    return;
                }
                clean(job);
            }
        } catch (IOException | IllegalArgumentException failure) {
            if (fencedGeneration == null) fence(null);
        } catch (InterruptedException stopped) {
            fence(null);
            Thread.currentThread().interrupt();
        }
    }

    private UUID generation() {
        try {
            String value = new String(files.read(CONTROL, BOOT, 36), StandardCharsets.US_ASCII);
            if (value.length() == 36) return UUID.fromString(value);
        } catch (IOException | IllegalArgumentException ignored) {
            // Missing or malformed generation never lifts a fence.
        }
        return CONTROL;
    }

    private synchronized void fence(FileChannel armed) {
        // A restart during the grace period does not count as recovery from a later timeout.
        UUID generation = generation();
        fencedGeneration = generation;
        try {
            byte[] bytes = generation.toString().getBytes(StandardCharsets.US_ASCII);
            if (armed == null) {
                // Startup recovery of a job without a pre-existing worker record.
                files.create(CONTROL, FENCE, bytes);
            } else {
                ByteBuffer data = ByteBuffer.wrap(bytes);
                while (data.hasRemaining()) armed.write(data, data.position());
            }
        } catch (IOException unavailable) {
            log.error("Media sandbox could not persist its dispatch fence");
        }
        log.error("Media sandbox unavailable. Retaining exchange files until supervisor restart");
    }

    synchronized boolean available() {
        if (fencedGeneration == null) return true;
        UUID current = generation();
        if (current.equals(CONTROL) || current.equals(fencedGeneration)) return false;
        try {
            if (files.fenceInUse()) return false;
            for (UUID job : files.jobs()) {
                if (status(job) == null) return false;
                clean(job);
            }
            files.delete(CONTROL, FENCE);
            fencedGeneration = null;
            return true;
        } catch (IOException failure) {
            return false;
        }
    }

    @Override
    public Health health() {
        return available() ? Health.up().build() : Health.down().build();
    }

    byte[] checkFrame(UUID job, byte[] rgb) throws IOException, InterruptedException {
        if (job.equals(CONTROL) || rgb.length != SandboxOperation.INPUT_BYTES) {
            throw new IllegalArgumentException("Invalid test frame");
        }
        return slot.sandbox(() -> dispatch(job, rgb, SandboxOperation.CHECK_FRAME, () ->
                SandboxOperation.CHECK_FRAME.validate(files.read(job, OUTPUT, SandboxOperation.OUTPUT_BYTES))));
    }

    ChapterData chapters(byte[] input, long deadline, BooleanSupplier stopped)
            throws IOException, InterruptedException {
        if (input.length > com.vodplatform.worker.probe.ChapterProbe.INPUT_LIMIT) return ChapterData.absent("LIMIT");
        var job = UUID.randomUUID();
        return slot.sandbox(() -> {
            if (!available() || !files.jobs().isEmpty()) return ChapterData.absent("UNAVAILABLE");
            if (stopped.getAsBoolean()) throw new java.util.concurrent.CancellationException();
            if (deadline - System.nanoTime() <= CHAPTER_CANCEL_RESERVE) return ChapterData.absent("TIMEOUT");
            try (var armed = files.reserveFence()) {
                return runArmed(job, input, armed, SandboxOperation.CHAPTERS,
                        () -> ChapterData.collect(files.read(job, OUTPUT, ChapterData.OUTPUT_LIMIT)),
                        deadline, stopped);
            } catch (java.io.InterruptedIOException timeout) {
                return ChapterData.absent("TIMEOUT");
            }
        });
    }

    record Artwork(int width, int height, int orientation, int cropWidth, int cropHeight,
                   List<WebpVariants.Image> images) {}

    Artwork artwork(UUID job, byte[] original, String kind, String type) throws IOException, InterruptedException {
        if (job.equals(CONTROL) || original.length < 1 || original.length > 8388608) {
            throw new IOException("Invalid artwork dispatch");
        }
        var operation = SandboxOperation.artwork(kind, type);
        return slot.sandbox(() -> dispatch(job, original, operation, () -> collect(job, operation)));
    }

    private Artwork collect(UUID job, SandboxOperation operation) throws IOException {
        byte[] metadata = files.read(job, SandboxArtwork.INFO, 20);
        if (metadata.length != 20) throw new IOException("Invalid artwork metadata");
        var info = ByteBuffer.wrap(metadata);
        int width = info.getInt();
        int height = info.getInt();
        int orientation = info.getInt();
        int cropWidth = info.getInt();
        int cropHeight = info.getInt();
        if (width <= 0 || height <= 0 || width > 4096 || height > 4096 || (long) width * height > 12000000
                || orientation < 1 || orientation > 8) throw new IOException("Invalid artwork dimensions");
        boolean poster = operation.kind() == WebpVariants.Kind.POSTER;
        int x = poster ? 2 : 16;
        int y = poster ? 3 : 9;
        int scale = Math.min((orientation >= 5 ? height : width) / x, (orientation >= 5 ? width : height) / y);
        if (cropWidth != scale * x || cropHeight != scale * y) throw new IOException("Invalid artwork crop");
        var sizes = WebpVariants.sizes(operation.kind());
        var images = new java.util.ArrayList<WebpVariants.Image>();
        for (int i = 0; i < sizes.size(); i++) {
            var size = sizes.get(i);
            String leaf = "out-" + i;
            if (i > 0 && !files.exists(job, leaf)) continue;
            byte[] data = files.read(job, leaf, size.kib() * 1024);
            if (size.width() > cropWidth || !WebpVariants.valid(data, size)) {
                throw new IOException("Invalid artwork derivative");
            }
            images.add(new WebpVariants.Image(size, data));
        }
        return new Artwork(width, height, orientation, cropWidth, cropHeight, List.copyOf(images));
    }

    private <T> T dispatch(UUID job, byte[] rgb, SandboxOperation operation, MediaSlot.SandboxWork<T> collect)
            throws IOException, InterruptedException {
        if (!available()) throw new IOException("Media sandbox fenced");
        if (!files.jobs().isEmpty()) throw new IOException("Unexpected sandbox job");
        try (FileChannel armed = files.reserveFence()) {
            return runArmed(job, rgb, armed, operation, collect, 0, () -> false);
        }
    }

    private <T> T runArmed(UUID job, byte[] rgb, FileChannel armed, SandboxOperation operation,
                           MediaSlot.SandboxWork<T> collect, long deadline, BooleanSupplier stopped)
            throws IOException, InterruptedException {
        boolean sent = false;
        boolean terminal = false;
        try {
            files.create(job, INPUT, rgb);
            files.publish(job, REQUEST, operation.request());
            sent = true;
            boolean limited = operation == SandboxOperation.CHAPTERS;
            long start = System.nanoTime();
            long budget = limited ? Math.min(operationWait, deadline - start - CHAPTER_CANCEL_RESERVE)
                    : operationWait;
            SandboxStatus result = await(job, start, budget, stopped);
            if (result == null) {
                if (stopped.getAsBoolean()) throw new java.util.concurrent.CancellationException();
                throw new java.io.InterruptedIOException("Sandbox deadline exceeded");
            }
            terminal = true;
            if (result != SandboxStatus.DONE) throw new IOException("Sandbox job failed");
            for (String name : files.entries()) {
                if (!name.startsWith(job + ".")) continue;
                String leaf = name.substring(37);
                if (FILES.contains(leaf)) continue;
                if (!limited && operation != SandboxOperation.CHECK_FRAME && (leaf.equals(SandboxArtwork.INFO)
                        || leaf.matches(operation.kind() == WebpVariants.Kind.POSTER ? "out-[1-2]" : "out-[1-4]"))) {
                    continue;
                }
                throw new IOException("Unexpected sandbox result");
            }
            return collect.run();
        } finally {
            if (sent && !terminal) {
                long grace = operation == SandboxOperation.CHAPTERS
                        ? Math.min(terminalWait, deadline - System.nanoTime()) : terminalWait;
                cancelAndWait(job, armed, grace);
            } else {
                try {
                    clean(job);
                    files.delete(CONTROL, FENCE);
                } catch (IOException failure) {
                    fence(armed);
                    throw failure;
                }
            }
        }
    }

    private void cancelAndWait(UUID job, FileChannel armed, long grace) {
        try {
            cancel(job);
            if (await(job, System.nanoTime(), grace) != null) {
                clean(job);
                files.delete(CONTROL, FENCE);
                return;
            }
        } catch (IOException ignored) {
            // No usable terminal result.
        } catch (InterruptedException stopped) {
            fence(armed);
            Thread.currentThread().interrupt();
            return;
        }
        fence(armed);
    }

    private void cancel(UUID job) throws IOException {
        if (!files.exists(job, CANCEL)) files.create(job, CANCEL, new byte[0]);
    }

    private SandboxStatus await(UUID job, long start, long budget) throws IOException, InterruptedException {
        return await(job, start, budget, () -> false);
    }

    private SandboxStatus await(UUID job, long start, long budget, BooleanSupplier stopped)
            throws IOException, InterruptedException {
        while (true) {
            if (stopped.getAsBoolean()) return null;
            SandboxStatus result = status(job);
            if (result != null || System.nanoTime() - start >= budget) return result;
            MILLISECONDS.sleep(25);
        }
    }

    private SandboxStatus status(UUID job) throws IOException {
        if (!files.published(job, STATUS)) return null;
        return SandboxStatus.parse(files.read(job, STATUS, 64));
    }

    private void clean(UUID job) throws IOException {
        // Retire triggers first. Keep the terminal marker until the other names are gone.
        files.delete(job, REQUEST);
        files.delete(job, CANCEL);
        String prefix = job + ".";
        for (String name : files.entries()) {
            if (name.startsWith(prefix) && !name.equals(prefix + STATUS)) {
                files.delete(job, name.substring(prefix.length()));
            }
        }
        files.delete(job, STATUS);
    }

    @Override
    public void close() throws IOException {
        files.close();
    }
}
