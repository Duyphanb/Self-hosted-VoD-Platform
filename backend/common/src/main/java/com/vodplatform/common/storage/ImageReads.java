package com.vodplatform.common.storage;

import io.minio.Signer;
import jakarta.annotation.PreDestroy;
import java.security.MessageDigest;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import okhttp3.Call;
import okhttp3.ConnectionPool;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Each worker owns one physical call until close, even after caller cancellation. */
@Component
public final class ImageReads {
    private static final Logger LOG = LoggerFactory.getLogger(ImageReads.class);
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'")
            .withZone(ZoneOffset.UTC);
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(16, 16, 0, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(16), Thread.ofPlatform().daemon().name("art-read-", 0).factory());
    private final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1,
            Thread.ofPlatform().daemon().name("art-deadline").factory());
    private final Source source;
    private final long deadlineMs;

    public record Manifest(String key, int length, String hash) {}

    @FunctionalInterface
    interface Source {
        Call open(String key) throws Exception;
    }

    @Autowired
    public ImageReads(StorageProperties storage, @Value("${storage.thumbnails-bucket}") String bucket) {
        this(silo(storage, bucket), 5000);
    }

    ImageReads(Source source, long deadlineMs) {
        this.source = source;
        this.deadlineMs = deadlineMs;
        timer.setRemoveOnCancelPolicy(true);
    }

    private static Source silo(StorageProperties storage, String bucket) {
        if (!bucket.matches("[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]") || bucket.equals(storage.hlsBucket())) {
            throw new IllegalArgumentException("Invalid thumbnail bucket");
        }
        var http = new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
                // Retire idle sockets before the pinned Silo closes them at about 30 s.
                // Keep OkHttp's five idle slots and fail a broken read without retrying it.
                .connectionPool(new ConnectionPool(5, 20, TimeUnit.SECONDS))
                .retryOnConnectionFailure(false).callTimeout(5, TimeUnit.SECONDS)
                .dns(new BoundedStorageDns(Math.min(5000, storage.connectTimeoutMs()))).build();
        String base = storage.endpoint().replaceAll("/$", "") + "/" + bucket + "/";
        String empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        return key -> {
            var url = okhttp3.HttpUrl.get(base + key);
            var request = new Request.Builder().url(url).header("Host", url.uri().getRawAuthority())
                    .header("Accept-Encoding", "identity").header("X-Amz-Date", DATE.format(Instant.now()))
                    .header("X-Amz-Content-Sha256", empty).build();
            return http.newCall(Signer.signV4S3(request, "us-east-1", storage.accessKey(), storage.secretKey(), empty));
        };
    }

    public CompletableFuture<byte[]> fetch(Manifest manifest) {
        if (manifest.length() < 1 || manifest.length() > 450 * 1024) {
            return CompletableFuture.failedFuture(new IllegalArgumentException("Invalid image length"));
        }
        var task = new Read(manifest);
        try {
            workers.execute(task);
            var queue = timer.schedule(() -> {
                if (workers.remove(task)) task.timeout();
            }, 250, TimeUnit.MILLISECONDS);
            var deadline = timer.schedule(task::timeout, deadlineMs, TimeUnit.MILLISECONDS);
            task.result.whenComplete((bytes, failure) -> {
                queue.cancel(false);
                deadline.cancel(false);
                if (failure != null) {
                    workers.remove(task);
                    Call call = task.call;
                    if (call != null) call.cancel();
                }
            });
        } catch (RejectedExecutionException full) {
            task.result.completeExceptionally(full);
        }
        return task.result;
    }

    private final class Read implements Runnable {
        final Manifest manifest;
        final long queued = System.nanoTime();
        final CompletableFuture<byte[]> result = new CompletableFuture<>();
        volatile Call call;

        Read(Manifest manifest) {
            this.manifest = manifest;
        }

        void timeout() {
            result.completeExceptionally(new TimeoutException());
        }

        @Override
        public void run() {
            long start = System.nanoTime();
            if (start - queued > 250_000_000L || result.isDone()) {
                timeout();
                return;
            }
            try {
                call = source.open(manifest.key());
                if (result.isDone()) {
                    call.cancel();
                    return;
                }
                byte[] data;
                try (var response = call.execute()) {
                    if (response.code() == 404 && response.peekBody(4096).string().contains("<Code>NoSuchKey</Code>")) {
                        result.complete(null);
                        return;
                    }
                    long length = response.body().contentLength();
                    if (response.code() != 200 || (length != -1 && length != manifest.length())) {
                        throw new IllegalStateException();
                    }
                    data = response.body().byteStream().readNBytes(manifest.length() + 1);
                }
                long read = System.nanoTime();
                if (data.length != manifest.length() || !HexFormat.of().formatHex(
                        MessageDigest.getInstance("SHA-256").digest(data)).equals(manifest.hash())) {
                    throw new IllegalStateException();
                }
                long end = System.nanoTime();
                LOG.debug("Image waitNs={} readNs={} hashNs={} totalNs={}",
                        start - queued, read - start, end - read, end - queued);
                if (end - queued >= TimeUnit.MILLISECONDS.toNanos(deadlineMs)) timeout();
                else result.complete(data);
            } catch (Exception failure) {
                result.completeExceptionally(failure);
            }
        }
    }

    @PreDestroy
    void close() {
        workers.shutdownNow();
        timer.shutdownNow();
    }
}
