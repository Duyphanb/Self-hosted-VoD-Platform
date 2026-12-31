package com.vodplatform.worker.storage;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.READ;

import com.vodplatform.worker.transcode.HlsOutput;
import java.io.FilterInputStream;
import java.io.IOException;
import java.nio.channels.Channels;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.LongConsumer;
import java.util.regex.Pattern;

/** Publishes the validated D27 output to one private attempt prefix. */
public final class HlsUploadService {
    private static final String PLAYLIST = "master.m3u8";
    private static final String SEGMENTS = "segments";
    private static final Pattern SEGMENT_NAME = Pattern.compile("[A-Za-z0-9._-]+\\.ts");

    private final WorkerObjectStorage storage;
    private final String hlsBucket;
    private final HlsWriteGuard writes;

    HlsUploadService(WorkerObjectStorage storage, String hlsBucket, HlsWriteGuard writes) {
        this.storage = storage;
        this.hlsBucket = hlsBucket;
        this.writes = writes;
    }

    public record UploadedHls(String bucket, String masterObjectKey) {}

    /** The caller persists the returned location only in its conditional READY transaction. */
    public UploadedHls upload(UUID assetId, int attempt, HlsOutput output) throws IOException {
        return uploadFiles(assetId, attempt, output, List.of(), () -> false, ignored -> {});
    }

    public UploadedHls upload(UUID assetId, int attempt, HlsOutput output, BooleanSupplier cancelled) throws IOException {
        return upload(assetId, attempt, output, cancelled, ignored -> {});
    }

    public UploadedHls upload(UUID assetId, int attempt, HlsOutput output, BooleanSupplier cancelled,
                              LongConsumer stored) throws IOException {
        return upload(assetId, attempt, output, List.of(), cancelled, stored);
    }

    public UploadedHls upload(UUID assetId, int attempt, HlsOutput output, List<Integer> pgs,
                              BooleanSupplier cancelled, LongConsumer stored) throws IOException {
        writes.begin(cancelled);
        try {
            return uploadFiles(assetId, attempt, output, pgs, cancelled, stored);
        } finally {
            writes.end();
        }
    }

    public void uploadFrames(String bucket, UUID asset, int attempt, UUID version,
                             List<com.vodplatform.worker.transcode.FrameStage.Variant> variants,
                             BooleanSupplier cancelled, LongConsumer stored) throws IOException {
        writes.begin(cancelled);
        try {
            for (var variant : variants) {
                String key = frameKey(asset, attempt, version, variant.id());
                HlsWriteGuard.check(cancelled);
                storage.putFrame(bucket, key, variant.bytes());
                stored.accept(variant.bytes().length);
                HlsWriteGuard.check(cancelled);
            }
        } finally {
            writes.end();
        }
    }

    public void deleteFrame(String bucket, UUID asset, int attempt, UUID version, String id) throws IOException {
        storage.deleteFrame(bucket, frameKey(asset, attempt, version, id));
    }

    static String frameKey(UUID asset, int attempt, UUID version, String id) {
        if (!List.of("w320", "w640", "w960").contains(id)) throw new IllegalArgumentException("Invalid frame");
        return attemptPrefix(asset, attempt) + "frames/" + Objects.requireNonNull(version) + "/" + id + ".webp";
    }

    /** The media slot scopes this check across HLS, multipart requests and optional frames. */
    public void authorizeWrites(Runnable authorization) {
        writes.authorizeWrites(authorization);
    }

    public void cancelActiveUpload() {
        writes.cancelActiveWrites();
    }

    private UploadedHls uploadFiles(UUID assetId, int attempt, HlsOutput output, List<Integer> pgs,
                                    BooleanSupplier cancelled, LongConsumer stored) throws IOException {
        String prefix = attemptPrefix(assetId, attempt);
        Path directory = output.directory().toAbsolutePath().normalize();
        Path segmentsDirectory = directory.resolve(SEGMENTS);
        Path playlist = output.playlist().toAbsolutePath().normalize();
        try {
            if (!directory.equals(directory.toRealPath()) || !Files.isDirectory(segmentsDirectory, NOFOLLOW_LINKS)
                    || !playlist.equals(directory.resolve(PLAYLIST)) || output.segments().isEmpty()) {
                throw invalidOutput();
            }
            requireNonemptyFile(playlist);
            var segments = new ArrayList<Path>(output.segments().size());
            var names = new HashSet<String>();
            for (Path supplied : output.segments()) {
                Path segment = supplied.toAbsolutePath().normalize();
                if (!segmentsDirectory.equals(segment.getParent())) throw invalidOutput();
                String name = segment.getFileName().toString();
                if (!SEGMENT_NAME.matcher(name).matches() || !names.add(name)) throw invalidOutput();
                requireNonemptyFile(segment);
                segments.add(segment);
            }
            for (int index : pgs) {
                if (index < 0 || index >= 32) throw invalidOutput();
                String name = "pgs-" + index + ".sup";
                Path file = directory.resolveSibling(name);
                requireNonemptyFile(file);
                stored.accept(put(file, prefix + "sidecars/" + name, "application/octet-stream", cancelled));
            }
            // Publish the playlist only after every referenced segment has been written.
            for (Path segment : segments) {
                stored.accept(put(segment, prefix + SEGMENTS + "/" + segment.getFileName(), "video/mp2t", cancelled));
            }
            String masterKey = prefix + PLAYLIST;
            stored.accept(put(playlist, masterKey, "application/vnd.apple.mpegurl", cancelled));
            HlsWriteGuard.check(cancelled);
            return new UploadedHls(hlsBucket, masterKey);
        } catch (IOException ignored) {
            throw new IOException("HLS upload failed");
        }
    }

    public static String attemptPrefix(UUID assetId, int attempt) {
        Objects.requireNonNull(assetId, "assetId");
        if (attempt < 1) throw new IllegalArgumentException("Attempt must be positive");
        return "video-assets/" + assetId + "/attempt-" + attempt + "/";
    }

    private long put(Path file, String key, String contentType, BooleanSupplier cancelled) throws IOException {
        HlsWriteGuard.check(cancelled);
        try (var channel = Files.newByteChannel(file, READ, NOFOLLOW_LINKS)) {
            long size = channel.size();
            if (size == 0) throw invalidOutput();
            var input = new FilterInputStream(Channels.newInputStream(channel)) {
                @Override
                public int read() throws IOException {
                    HlsWriteGuard.check(cancelled);
                    return in.read();
                }

                @Override
                public int read(byte[] bytes, int offset, int length) throws IOException {
                    HlsWriteGuard.check(cancelled);
                    return in.read(bytes, offset, length);
                }
            };
            storage.putHls(key, input, size, contentType);
            return size;
        }
    }

    private static void requireNonemptyFile(Path file) throws IOException {
        var attributes = Files.readAttributes(file, BasicFileAttributes.class, NOFOLLOW_LINKS);
        if (!attributes.isRegularFile() || attributes.size() == 0) throw invalidOutput();
    }

    private static IOException invalidOutput() {
        return new IOException("Invalid validated HLS output");
    }
}
