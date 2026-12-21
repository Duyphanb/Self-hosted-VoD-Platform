package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;
import static java.nio.charset.StandardCharsets.US_ASCII;
import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HexFormat;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class HlsEncodeSinkTests {
    private static final long BLOCK = 4096;
    private static final Duration WAIT = Duration.ofSeconds(5);
    private static final String SEGMENT = "segments/seg_00000.ts";
    private static final String PLAYLIST = "master.m3u8";

    @TempDir
    Path directory;
    private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(WAIT).build();
    private HlsEncodeSink sink;

    @BeforeEach
    void makeSegments() throws IOException {
        Files.createDirectory(directory.resolve("segments"));
    }

    @AfterEach
    void close() {
        try {
            if (sink != null) assertThat(sink.close(WAIT)).isTrue();
        } finally {
            http.close();
        }
    }

    @Test
    void acceptsOnlyExactPutTargetsAndRecordsTheirBytes() throws Exception {
        start(16 * BLOCK, BLOCK);
        assertThat(send("GET", PLAYLIST, new byte[0])).isEqualTo(405);
        assertThat(send("PUT", "../" + PLAYLIST, new byte[1])).isEqualTo(404);
        assertThat(send("PUT", PLAYLIST + "?x=y", new byte[1])).isEqualTo(404);
        assertThat(send("PUT", "segments/seg_0000.ts", new byte[1])).isEqualTo(404);
        assertThat(send("PUT", "segments/%73eg_00000.ts", new byte[1])).isEqualTo(404);
        assertThat(send("PUT", SEGMENT, "abc".getBytes(US_ASCII))).isEqualTo(201);
        assertThat(send("PUT", SEGMENT, new byte[1])).isEqualTo(409);
        assertThat(send("PUT", PLAYLIST, "a".getBytes(US_ASCII))).isEqualTo(201);
        assertThat(send("PUT", PLAYLIST, "b".getBytes(US_ASCII))).isEqualTo(201);
        assertThat(sink.awaitPlaylist(WAIT)).isTrue();
        assertThat(sink.countedBytes()).isEqualTo(4 * BLOCK);
        assertThat(sink.close(WAIT)).isTrue();
        assertThat(sink.writtenFiles().get(SEGMENT)).isEqualTo(new HlsEncodeSink.WrittenFile(3, BLOCK,
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
        assertThat(directory.resolve(PLAYLIST)).hasContent("b");
        assertThat(directory.resolve(".hls-put")).doesNotExist();
        sink = null;
    }

    @Test
    void reservesWholeBlocksBeforeWritingEvenTheFirstChunk() throws Exception {
        start(2 * BLOCK + 3000, BLOCK);
        assertThat(send("PUT", SEGMENT, new byte[2000])).isEqualTo(413);
        assertThat(Files.size(directory.resolve(".hls-put"))).isZero();
        assertThat(sink.failure().code()).isEqualTo(MEDIA_LIMIT_EXCEEDED);
    }

    @Test
    void refusesMissingAndForeignAttemptPrefixesBeforeOpeningAFile() throws Exception {
        start(16 * BLOCK, BLOCK);
        URI base = URI.create(sink.baseUrl());
        for (String prefix : new String[] {"/", "/" + java.util.UUID.randomUUID() + "/"}) {
            var request = HttpRequest.newBuilder(base.resolve(prefix + PLAYLIST)).timeout(WAIT)
                    .PUT(HttpRequest.BodyPublishers.ofString("test")).build();
            assertThat(http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode()).isEqualTo(404);
        }
        assertThat(directory.resolve(PLAYLIST)).doesNotExist();
        assertThat(directory.resolve(".hls-put")).doesNotExist();
        assertThat(sink.failure()).isNull();
    }

    @Test
    void acceptsExactlyLButRefusesOneByteMoreWithoutWritingThatChunk() throws Exception {
        start(16 * BLOCK, BLOCK);
        assertThat(send("PUT", SEGMENT, new byte[(int) BLOCK])).isEqualTo(201);
        assertThat(send("PUT", PLAYLIST, new byte[(int) BLOCK + 1])).isEqualTo(413);
        assertThat(sink.failure().code()).isEqualTo(MEDIA_LIMIT_EXCEEDED);
        assertThat(Files.size(directory.resolve(".hls-put"))).isLessThanOrEqualTo(BLOCK);
        assertThat(directory.resolve(PLAYLIST)).doesNotExist();
    }

    @Test
    void anExistingPlaylistRemainsChargedUntilReplacement() throws Exception {
        start(3 * BLOCK, 2 * BLOCK);
        assertThat(send("PUT", PLAYLIST, "a".getBytes(US_ASCII))).isEqualTo(201);
        assertThat(send("PUT", PLAYLIST, "b".getBytes(US_ASCII))).isEqualTo(413);
        assertThat(sink.failure().code()).isEqualTo(MEDIA_LIMIT_EXCEEDED);
        assertThat(directory.resolve(PLAYLIST)).hasContent("a");
        assertThat(Files.size(directory.resolve(".hls-put"))).isZero();
    }

    @Test
    void rejectsTheFlushedAllocationBeforeItRenamesTheFile() throws Exception {
        sink = new HlsEncodeSink(directory, 3 * BLOCK, BLOCK,
                path -> path.getFileName().toString().equals(".hls-put") ? 2 * BLOCK : BLOCK);
        assertThat(send("PUT", SEGMENT, new byte[1])).isEqualTo(413);
        assertThat(sink.failure().code()).isEqualTo(MEDIA_LIMIT_EXCEEDED);
        assertThat(directory.resolve(SEGMENT)).doesNotExist();
    }

    @Test
    void tinySegmentsAreChargedForDirectoryGrowthAfterRename() throws Exception {
        int namesPerDirectoryBlock = 8;
        sink = new HlsEncodeSink(directory, (2 + namesPerDirectoryBlock) * BLOCK, BLOCK, path -> {
            if (path.equals(directory.resolve("segments"))) {
                try (var files = Files.list(path)) {
                    return (1 + files.count() / namesPerDirectoryBlock) * BLOCK;
                }
            }
            return allocated(path);
        });
        for (int index = 0; index < namesPerDirectoryBlock - 1; index++) {
            assertThat(send("PUT", "segments/seg_%05d.ts".formatted(index), new byte[1])).isEqualTo(201);
        }
        assertThat(send("PUT", "segments/seg_00007.ts", new byte[1])).isEqualTo(413);
        assertThat(sink.failure().code()).isEqualTo(MEDIA_LIMIT_EXCEEDED);
        assertThat(directory.resolve("master.m3u8")).doesNotExist();
    }

    @Test
    void earlyEofFailsAndNoQueuedPutIsWritten() throws Exception {
        start(16 * BLOCK, 2 * BLOCK);
        try (Socket first = partialPut(SEGMENT, 10)) {
            awaitTemporary();
            try (Socket second = partialPut(PLAYLIST, 1)) {
                first.shutdownOutput();
                assertThat(status(first)).isEqualTo(500);
                assertThat(status(second)).isEqualTo(503);
            }
        }
        assertThat(sink.failure().code()).isEqualTo(ENCODE_FAILED);
        assertThat(directory.resolve(SEGMENT)).doesNotExist();
        assertThat(directory.resolve(PLAYLIST)).doesNotExist();
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void aWriteOrFlushErrorRejectsLaterRequests(boolean failOnFlush) throws Exception {
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        sink = new HlsEncodeSink(directory, 16 * BLOCK, BLOCK, HlsEncodeSinkTests::allocated,
                failingWrites(failOnFlush, entered, release));
        try (Socket first = partialPut(SEGMENT, 1)) {
            assertThat(entered.await(WAIT.toMillis(), TimeUnit.MILLISECONDS)).isTrue();
            try (Socket later = partialPut(PLAYLIST, 1)) {
                release.countDown();
                assertThat(status(first)).isEqualTo(500);
                assertThat(status(later)).isEqualTo(503);
            }
        } finally {
            release.countDown();
        }
        assertThat(sink.failure().code()).isEqualTo(ENCODE_FAILED);
        assertThat(directory.resolve(PLAYLIST)).doesNotExist();
    }

    @Test
    void queuesABurstOfSmallSegmentsBehindAnIncompletePutWithoutLosingThePlaylist() throws Exception {
        start(32 * BLOCK, BLOCK);
        var burst = new java.util.ArrayList<Socket>();
        try (var first = partialPut(SEGMENT, 2)) {
            awaitTemporary();
            for (int i = 1; i <= 10; i++) burst.add(partialPut("segments/seg_%05d.ts".formatted(i), 1));
            burst.add(partialPut(PLAYLIST, 1));
            first.getOutputStream().write('y');
            assertThat(status(first)).isEqualTo(201);
            for (var socket : burst) assertThat(status(socket)).isEqualTo(201);
            assertThat(sink.awaitPlaylist(WAIT)).isTrue();
            assertThat(sink.close(WAIT)).isTrue();
            assertThat(sink.writtenFiles()).hasSize(12).containsKey(PLAYLIST);
            sink = null;
        } finally {
            for (var socket : burst) socket.close();
        }
    }

    @Test
    void closingUnblocksTheSocketAndRetainsTheRecordedFailure() throws Exception {
        start(16 * BLOCK, 2 * BLOCK);
        try (Socket ignored = partialPut(SEGMENT, 10)) {
            awaitTemporary();
            assertThat(sink.close(WAIT)).isTrue();
        }
        assertThat(sink.failure().code()).isEqualTo(ENCODE_FAILED);
        assertThat(sink.writtenFiles()).isEmpty();
        sink = null;
    }

    @Test
    void closingTimesOutIfAnInFlightDiskOperationDoesNotReturn() throws Exception {
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        sink = new HlsEncodeSink(directory, 16 * BLOCK, BLOCK, HlsEncodeSinkTests::allocated,
                failingWrites(true, entered, release));
        try (Socket ignored = partialPut(PLAYLIST, 1)) {
            assertThat(entered.await(WAIT.toMillis(), TimeUnit.MILLISECONDS)).isTrue();
            assertThat(sink.close(Duration.ofMillis(50))).isFalse();
        } finally {
            release.countDown();
        }
        assertThat(sink.close(WAIT)).isTrue();
        assertThat(sink.failure().code()).isEqualTo(ENCODE_FAILED);
        sink = null;
    }

    private static HlsEncodeSink.FileWrites failingWrites(boolean failOnFlush, CountDownLatch entered,
                                                           CountDownLatch release) {
        return new HlsEncodeSink.FileWrites() {
            @Override
            public void write(FileChannel output, ByteBuffer chunk) throws IOException {
                if (!failOnFlush) fail();
                SYSTEM.write(output, chunk);
            }

            @Override
            public void flush(FileChannel output) throws IOException {
                fail();
            }

            private void fail() throws IOException {
                entered.countDown();
                try {
                    if (!release.await(WAIT.toMillis(), TimeUnit.MILLISECONDS)) {
                        throw new IOException("Test did not release the file operation");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException(e);
                }
                throw new IOException("Injected disk failure");
            }
        };
    }

    private void start(long ceiling, long fileLimit) throws IOException {
        sink = new HlsEncodeSink(directory, ceiling, fileLimit, HlsEncodeSinkTests::allocated);
    }

    private static long allocated(Path path) throws IOException {
        return Files.isDirectory(path) ? BLOCK : EncodeFileSystem.roundedBytes(Files.size(path));
    }

    private int send(String method, String name, byte[] bytes) throws Exception {
        var request = HttpRequest.newBuilder(URI.create(sink.baseUrl() + name)).timeout(WAIT)
                .method(method, HttpRequest.BodyPublishers.ofByteArray(bytes)).build();
        return http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
    }

    private Socket partialPut(String name, int length) throws IOException {
        URI uri = URI.create(sink.baseUrl());
        Socket socket = new Socket(uri.getHost(), uri.getPort());
        socket.setSoTimeout((int) WAIT.toMillis());
        socket.getOutputStream().write(("PUT " + uri.getRawPath() + name + " HTTP/1.1\r\nHost: localhost\r\n"
                + "Content-Length: " + length + "\r\nConnection: close\r\n\r\nx").getBytes(US_ASCII));
        return socket;
    }

    private static int status(Socket socket) throws IOException {
        String line = new String(socket.getInputStream().readNBytes(12), US_ASCII);
        return Integer.parseInt(line.substring(9));
    }

    private void awaitTemporary() throws InterruptedException {
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (!Files.exists(directory.resolve(".hls-put")) && System.nanoTime() < deadline) Thread.sleep(10);
        assertThat(directory.resolve(".hls-put")).exists();
    }
}
