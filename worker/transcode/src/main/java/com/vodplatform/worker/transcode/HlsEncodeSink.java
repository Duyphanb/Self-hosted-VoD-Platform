package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import com.vodplatform.worker.probe.WorkerFailureException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** The sole writer of the HLS directory while FFmpeg runs (ADR-016 D2). */
final class HlsEncodeSink {
    private static final int CHUNK_BYTES = 16 * 1024;
    private static final Pattern SEGMENT = Pattern.compile("segments/seg_[0-9]{5}[.]ts");
    private static final String PLAYLIST = FfmpegCommand.PLAYLIST;
    private final HttpServer server;
    private final ThreadPoolExecutor requests;
    private final Path directory;
    private final Path segments;
    private final Path temporary;
    private final long ceiling;
    private final long fileLimit;
    private final EncodeFileSystem.AllocatedBytes allocated;
    private final FileWrites writes;
    private final String prefix = "/" + UUID.randomUUID() + "/";
    private final Object lifecycle = new Object();
    private final CountDownLatch stopped = new CountDownLatch(1);
    private final Map<String, WrittenFile> files = new HashMap<>();
    private long completedBytes;
    private long directoryBytes;

    private volatile WorkerFailureException failure;
    private volatile long countedBytes;
    private boolean active;
    private boolean playlistWritten;
    private volatile boolean closing;

    HlsEncodeSink(Path directory, long ceiling, long fileLimit, EncodeFileSystem.AllocatedBytes allocated)
            throws IOException {
        this(directory, ceiling, fileLimit, allocated, FileWrites.SYSTEM);
    }

    HlsEncodeSink(Path directory, long ceiling, long fileLimit, EncodeFileSystem.AllocatedBytes allocated,
                  FileWrites writes) throws IOException {
        this.directory = directory;
        this.segments = directory.resolve(FfmpegCommand.SEGMENTS);
        this.temporary = directory.resolve(".hls-put");
        this.ceiling = ceiling;
        this.fileLimit = fileLimit;
        this.allocated = allocated;
        this.writes = writes;
        refreshDirectories();
        server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 8);
        requests = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(8),
                Thread.ofPlatform().daemon().name("hls-put").factory());
        server.createContext("/", this::handle);
        // A low-bitrate encode can send more than eight PUTs during one fsync. Backpressure
        // the HTTP dispatcher instead of dropping a segment or running a second writer.
        requests.setRejectedExecutionHandler(this::awaitCapacity);
        server.setExecutor(requests);
        server.start();
    }

    private void awaitCapacity(Runnable task, ThreadPoolExecutor pool) {
        try {
            while (!closing && !pool.isShutdown()) {
                if (pool.getQueue().offer(task, 50, TimeUnit.MILLISECONDS)) return;
            }
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        }
        throw new RejectedExecutionException("HLS sink is stopping");
    }

    String baseUrl() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + prefix;
    }

    WorkerFailureException failure() {
        return failure;
    }

    long countedBytes() {
        return countedBytes;
    }

    private void handle(HttpExchange exchange) {
        synchronized (lifecycle) {
            if (closing) {
                exchange.close();
                return;
            }
            active = true;
        }
        try (exchange) {
            String path = exchange.getRequestURI().getRawPath();
            if (!"PUT".equals(exchange.getRequestMethod())) {
                respond(exchange, 405);
            } else if (!path.startsWith(prefix) || exchange.getRequestURI().getRawQuery() != null
                    || !validName(path.substring(prefix.length()))) {
                respond(exchange, 404);
            } else if (failure != null) {
                respond(exchange, 503);
            } else {
                accept(exchange, path.substring(prefix.length()));
            }
        } finally {
            synchronized (lifecycle) {
                active = false;
                lifecycle.notifyAll();
            }
        }
    }

    private static boolean validName(String name) {
        return PLAYLIST.equals(name) || SEGMENT.matcher(name).matches();
    }

    private void accept(HttpExchange exchange, String name) {
        boolean playlist = PLAYLIST.equals(name);
        WrittenFile previous = files.get(name);
        if (!playlist && previous != null) {
            respond(exchange, 409);
            return;
        }
        try {
            InputStream body = exchange.getRequestBody();
            MessageDigest sha256 = sha256();
            long size = 0;
            try (FileChannel output = FileChannel.open(temporary, StandardOpenOption.CREATE_NEW,
                    StandardOpenOption.WRITE)) {
                refreshDirectories();
                byte[] chunk = new byte[CHUNK_BYTES];
                int read;
                while ((read = body.read(chunk)) != -1) {
                    long next = size + read;
                    checkLimit(next, EncodeFileSystem.roundedBytes(next));
                    writes.write(output, ByteBuffer.wrap(chunk, 0, read));
                    sha256.update(chunk, 0, read);
                    size = next;
                }
                writes.flush(output);
            }
            if (Files.size(temporary) != size) throw new IOException("Unexpected HLS temporary file size");
            long used = allocated.read(temporary);
            checkLimit(size, used);
            if (closing) throw new IOException("HLS sink closed before the file could be committed");
            Files.move(temporary, directory.resolve(name), StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
            if (previous != null) completedBytes -= previous.allocatedBytes();
            completedBytes += used;
            files.put(name, new WrittenFile(size, used, HexFormat.of().formatHex(sha256.digest())));
            refreshDirectories();
            if (playlist) {
                synchronized (lifecycle) {
                    playlistWritten = true;
                }
            }
            respond(exchange, 201);
        } catch (WorkerFailureException e) {
            recordFailure(e);
            respond(exchange, 413);
        } catch (IOException | RuntimeException e) {
            recordFailure(new WorkerFailureException(ENCODE_FAILED, "HLS sink could not finish a PUT", e));
            respond(exchange, 500);
        }
    }

    private void recordFailure(WorkerFailureException reason) {
        synchronized (lifecycle) {
            if (failure == null) failure = reason;
            lifecycle.notifyAll();
        }
    }

    private void refreshDirectories() throws IOException {
        directoryBytes = Math.addExact(allocated.read(directory), allocated.read(segments));
        checkLimit(0, 0);
    }

    private void checkLimit(long size, long used) {
        if (size > fileLimit || used > ceiling - directoryBytes - completedBytes) {
            throw new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "HLS output exceeded its byte limit");
        }
        countedBytes = directoryBytes + completedBytes + used;
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    private static void respond(HttpExchange exchange, int status) {
        try {
            exchange.getResponseHeaders().set("Connection", "close");
            exchange.sendResponseHeaders(status, -1);
        } catch (IOException ignored) {
            // FFmpeg may already have closed its socket after sending the final PUT.
        }
    }

    boolean awaitPlaylist(Duration timeout) throws InterruptedException {
        long deadline = System.nanoTime() + timeout.toNanos();
        synchronized (lifecycle) {
            while (failure == null && (!playlistWritten || active)) {
                long remaining = deadline - System.nanoTime();
                if (remaining <= 0) return false;
                TimeUnit.NANOSECONDS.timedWait(lifecycle, remaining);
            }
            return failure == null && playlistWritten;
        }
    }

    /** Stops socket I/O before waiting for the one request that may still be writing to disk. */
    boolean close(Duration timeout) {
        long deadline = System.nanoTime() + timeout.toNanos();
        synchronized (lifecycle) {
            if (!closing) {
                closing = true;
                Thread.ofPlatform().daemon().name("hls-sink-close").start(this::stop);
            }
        }

        boolean interrupted = false;
        try {
            while (true) {
                try {
                    return stopped.await(remaining(deadline), TimeUnit.NANOSECONDS)
                            && requests.awaitTermination(remaining(deadline), TimeUnit.NANOSECONDS);
                } catch (InterruptedException e) {
                    interrupted = true;
                }
            }
        } finally {
            if (interrupted) Thread.currentThread().interrupt();
        }
    }

    private void stop() {
        try {
            server.stop(0);
        } finally {
            requests.shutdown();
            stopped.countDown();
        }
    }

    private static long remaining(long deadline) {
        return Math.max(0, deadline - System.nanoTime());
    }

    Map<String, WrittenFile> writtenFiles() {
        if (!requests.isTerminated()) throw new IllegalStateException("The HLS sink is still running");
        return Map.copyOf(files);
    }

    record WrittenFile(long size, long allocatedBytes, String sha256) {}

    interface FileWrites {
        FileWrites SYSTEM = new FileWrites() {
            @Override
            public void write(FileChannel output, ByteBuffer chunk) throws IOException {
                while (chunk.hasRemaining()) output.write(chunk);
            }

            @Override
            public void flush(FileChannel output) throws IOException {
                output.force(true);
            }
        };

        void write(FileChannel output, ByteBuffer chunk) throws IOException;
        void flush(FileChannel output) throws IOException;
    }
}
