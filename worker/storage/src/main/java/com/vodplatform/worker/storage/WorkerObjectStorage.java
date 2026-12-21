package com.vodplatform.worker.storage;

import io.minio.GetObjectArgs;
import io.minio.MinioClient;
import io.minio.PutObjectArgs;
import io.minio.RemoveObjectArgs;
import io.minio.StatObjectArgs;
import io.minio.errors.MinioException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** Only the operations the worker needs for raw input and HLS output. */
public final class WorkerObjectStorage {
    private static final long PART_SIZE = 5L * 1024 * 1024;
    private static final Pattern ATTEMPT_PREFIX = Pattern.compile(
            "video-assets/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/attempt-[1-9][0-9]*/");
    private final MinioClient client;
    private final StorageProperties properties;
    private final Semaphore putPermits = new Semaphore(StorageConfiguration.MAX_CONCURRENT_PUTS, true);

    WorkerObjectStorage(MinioClient client, StorageProperties properties) {
        this.client = client;
        this.properties = properties;
    }

    /** Size used by the job's free-space check before downloading. */
    public long rawSize(String key) throws IOException {
        try {
            return client.statObject(StatObjectArgs.builder().bucket(properties.rawBucket()).object(key).build()).size();
        } catch (MinioException ignored) {
            throw new IOException("Object storage STAT failed");
        } catch (IllegalStateException failure) {
            if (!isTransportFailure(failure)) throw failure;
            throw new IOException("Object storage STAT failed");
        }
    }

    /** Stream to a caller-owned destination without closing it. */
    public long downloadRaw(String key, OutputStream destination) throws IOException {
        Objects.requireNonNull(destination);
        try (var response = client.getObject(GetObjectArgs.builder()
                .bucket(properties.rawBucket()).object(key).build())) {
            return response.transferTo(destination);
        } catch (MinioException | IOException ignored) {
            throw new IOException("Object storage GET failed");
        } catch (IllegalStateException failure) {
            if (!isTransportFailure(failure)) throw failure;
            throw new IOException("Object storage GET failed");
        }
    }

    public void putHls(String key, InputStream source, long size, String contentType) throws IOException {
        put(properties.hlsBucket(), key, source, size, contentType);
    }

    public byte[] readImageSource(String bucket, String key, int length) throws IOException {
        if (length <= 0 || length > 8388608) throw new IOException("Invalid image source length");
        try (var response = client.getObject(GetObjectArgs.builder().bucket(bucket).object(key).build())) {
            var data = new byte[length];
            if (response.readNBytes(data, 0, length) != length || response.read() != -1) {
                throw new IOException("Unexpected image source length");
            }
            return data;
        } catch (MinioException | IOException failure) {
            throw new IOException("Image source read failed");
        }
    }

    // One original buffer per worker. Compare each readback block against the already hashed input.
    public void verifyImageSource(String bucket, String key, byte[] expected) throws IOException {
        try (var response = client.getObject(GetObjectArgs.builder().bucket(bucket).object(key).build())) {
            var block = new byte[8192];
            for (int offset = 0; offset < expected.length; offset += block.length) {
                int count = Math.min(block.length, expected.length - offset);
                if (response.readNBytes(block, 0, count) != count
                        || !java.util.Arrays.equals(block, 0, count, expected, offset, offset + count)) {
                    throw new IOException("Image source mismatch");
                }
            }
            if (response.read() != -1) throw new IOException("Unexpected source suffix");
        } catch (MinioException | IOException failure) {
            throw new IOException("Image source verification failed");
        }
    }

    public void putArtwork(String bucket, String key, byte[] bytes, String type) throws IOException {
        put(bucket, key, new java.io.ByteArrayInputStream(bytes), bytes.length, type);
    }

    public void deleteArtwork(String bucket, String key) throws IOException {
        deleteFrame(bucket, key);
    }

    void putFrame(String bucket, String key, byte[] data) throws IOException {
        put(bucket, key, new java.io.ByteArrayInputStream(data), data.length, "image/webp");
    }

    void deleteFrame(String bucket, String key) throws IOException {
        try {
            client.removeObject(RemoveObjectArgs.builder().bucket(bucket).object(key).build());
        } catch (MinioException ignored) {
            throw new IOException("Frame deletion failed");
        }
    }

    private void put(String bucket, String key, InputStream source, long size, String contentType) throws IOException {
        if (size < 0) throw new IllegalArgumentException("Object length must be known and non-negative");
        Objects.requireNonNull(source);
        Objects.requireNonNull(contentType);
        boolean acquired = false;
        try {
            // Keep per-host dispatcher slots free for the multipart abort joined by the SDK callback.
            acquired = putPermits.tryAcquire(properties.connectTimeoutMs(), TimeUnit.MILLISECONDS);
            if (!acquired) throw new IOException("Object storage PUT failed");
            client.putObject(PutObjectArgs.builder().bucket(bucket).object(key)
                    .stream(source, size, PART_SIZE).contentType(contentType).build());
        } catch (MinioException ignored) {
            throw new IOException("Object storage PUT failed");
        } catch (IllegalStateException failure) {
            if (!isTransportFailure(failure)) throw failure;
            throw new IOException("Object storage PUT failed");
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
            throw new IOException("Object storage PUT failed");
        } finally {
            if (acquired) putPermits.release();
        }
    }

    public String hlsBucket() {
        return properties.hlsBucket();
    }

    /** Silo extension. A successful response means a delete was requested, not confirmed. */
    public void deleteHlsAttemptPrefix(String prefix) throws IOException {
        if (prefix == null || !ATTEMPT_PREFIX.matcher(prefix).matches()) {
            throw new IllegalArgumentException("Invalid HLS attempt prefix");
        }
        try {
            client.removeObject(RemoveObjectArgs.builder().bucket(properties.hlsBucket()).object(prefix)
                    .extraHeaders(Map.of("x-minio-force-delete", "true")).build());
        } catch (MinioException ignored) {
            throw new IOException("Object storage attempt-prefix delete failed");
        } catch (IllegalStateException failure) {
            if (!isTransportFailure(failure)) throw failure;
            throw new IOException("Object storage attempt-prefix delete failed");
        }
    }

    private static boolean isTransportFailure(IllegalStateException failure) {
        Throwable cause = failure.getCause();
        return cause instanceof Exception && !(cause instanceof RuntimeException);
    }
}
