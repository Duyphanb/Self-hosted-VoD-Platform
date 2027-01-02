package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.SandboxExchange.*;
import static com.vodplatform.worker.queue.SandboxStatus.*;
import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.spy;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

@EnabledOnOs(OS.LINUX)
@Timeout(15)
class MediaSandboxTests {
    @TempDir
    Path mount;
    private final MediaSlot slot = new MediaSlot();
    private final UUID job = UUID.randomUUID();
    private final byte[] frame = new byte[SandboxOperation.INPUT_BYTES];
    private SandboxExchange files;

    @BeforeEach
    void open() throws IOException {
        files = new SandboxExchange(mount);
        restart();
    }

    private void restart() throws IOException {
        files.delete(CONTROL, BOOT);
        files.create(CONTROL, BOOT, UUID.randomUUID().toString().getBytes(StandardCharsets.US_ASCII));
    }

    @AfterEach
    void close() throws IOException {
        files.close();
    }

    @Test
    void chapterDeadlineOrCancellationBeforeDispatchLeavesNoJob() throws Exception {
        var client = new MediaSandbox(slot, files, SECONDS.toNanos(4), SECONDS.toNanos(1));
        var input = "{}".getBytes(StandardCharsets.UTF_8);
        assertThat(client.chapters(input, System.nanoTime(), () -> false).status()).isEqualTo("TIMEOUT");
        assertThatThrownBy(() -> client.chapters(input, System.nanoTime() + SECONDS.toNanos(4), () -> true))
                .isInstanceOf(java.util.concurrent.CancellationException.class);
        assertThat(client.chapters(new byte[262145], Long.MAX_VALUE, () -> false).status()).isEqualTo("LIMIT");
        assertThat(files.jobs()).isEmpty();
        assertThat(files.exists(CONTROL, FENCE)).isFalse();
    }

    @Test
    void chapterExchangeCleansTerminalAndHonoursCancellationDuringDispatch() throws Exception {
        var client = new MediaSandbox(slot, files, SECONDS.toNanos(4), SECONDS.toNanos(3));
        var supervisor = new SandboxSupervisor(files, mount);
        var input = "{\"chapters\":[]}".getBytes(StandardCharsets.UTF_8);
        try (var pool = Executors.newSingleThreadExecutor()) {
            for (boolean cancel : new boolean[] {false, true}) {
                var stopped = new java.util.concurrent.atomic.AtomicBoolean();
                var result = pool.submit(() ->
                        client.chapters(input, System.nanoTime() + SECONDS.toNanos(5), stopped::get));
                UUID current;
                do {
                    Thread.sleep(5);
                    current = files.jobs().stream().findFirst().orElse(null);
                } while (current == null || !files.published(current, REQUEST));
                assertThat(files.read(current, INPUT, 262144)).isEqualTo(input);
                if (cancel) {
                    stopped.set(true);
                    while (!files.exists(current, CANCEL)) Thread.sleep(5);
                }
                supervisor.scan(false);
                if (cancel) {
                    assertThatThrownBy(() -> result.get(3, SECONDS))
                            .hasCauseInstanceOf(java.util.concurrent.CancellationException.class);
                } else {
                    assertThat(result.get(3, SECONDS)).isEqualTo(ChapterData.absent("NONE"));
                }
                assertThat(files.jobs()).isEmpty();
                assertThat(client.available()).isTrue();
            }
        }
    }

    @Test
    void chapterTimeoutFencesUntilSupervisorRestartsAndReclaimsTheExactJob() throws Exception {
        var client = new MediaSandbox(slot, files, 0, 0);
        assertThat(client.chapters(new byte[16], System.nanoTime() + SECONDS.toNanos(5), () -> false).status())
                .isEqualTo("TIMEOUT");
        assertThat(client.available()).isFalse();
        assertThat(files.jobs()).hasSize(1);
        assertThat(client.chapters(new byte[16], System.nanoTime() + SECONDS.toNanos(5), () -> false).status())
                .isEqualTo("UNAVAILABLE");
        restart();
        new SandboxSupervisor(files, mount).scan(true);
        assertThat(client.available()).isTrue();
        assertThat(files.jobs()).isEmpty();
    }

    @Test
    void startupCannotRecreateATerminalCollectedBetweenStatAndRead() throws Exception {
        files.create(job, CLAIM, new byte[0]);
        files.publish(job, STATUS, DONE.bytes());
        var retiring = spy(files);
        doAnswer(call -> {
            files.delete(job, CLAIM);
            files.delete(job, STATUS);
            return call.callRealMethod();
        }).when(retiring).read(job, STATUS, 64);
        new SandboxSupervisor(retiring, mount).scan(true);
        assertThat(files.jobs()).isEmpty();
    }

    @Test
    void noRequestCanEscapeBeforeSpaceForTheFenceIsReserved() throws Exception {
        var full = spy(files);
        doThrow(new IOException("No space left")).when(full).reserveFence();
        var sandbox = new MediaSandbox(slot, full, 0, 0);
        assertThatThrownBy(() -> sandbox.checkFrame(job, frame)).hasMessage("No space left");
        assertThat(files.jobs()).isEmpty();
        assertThat(files.exists(CONTROL, FENCE)).isFalse();
    }

    @Test
    void aWorkerCrashWithAnUnsettledMarkerNeverTrustsALateStatus() throws Exception {
        try (var marker = files.reserveFence()) {
            assertThat(marker.size()).isEqualTo(36);
            files.create(job, INPUT, frame);
            files.publish(job, REQUEST, SandboxOperation.CHECK_FRAME.request());
        }
        files.publish(job, STATUS, CANCELLED.bytes());
        var successor = new MediaSandbox(slot, files, 0, 0);
        successor.recover();
        assertThat(successor.health().getStatus().getCode()).isEqualTo("DOWN");
        assertThat(files.exists(job, CANCEL)).isTrue();
        assertThat(files.exists(job, INPUT)).isTrue();
        restart();
        assertThat(successor.health().getStatus().getCode()).isEqualTo("UP");
        assertThat(files.exists(CONTROL, FENCE)).isFalse();
    }

    @Test
    void missingTerminalFencesOnlySandboxUntilRestartAndTerminal() throws Exception {
        var sandbox = new MediaSandbox(slot, files, 0, 0);
        assertThatThrownBy(() -> sandbox.checkFrame(job, frame)).isInstanceOf(IOException.class);
        assertThat(files.exists(job, CANCEL)).isTrue();
        assertThat(files.exists(job, INPUT)).isTrue();
        assertThat(sandbox.health().getStatus().getCode()).isEqualTo("DOWN");
        var encoded = new CountDownLatch(1);
        slot.encode(encoded::countDown);
        assertThat(encoded.getCount()).isZero();
        files.publish(job, STATUS, CANCELLED.bytes());
        assertThatThrownBy(() -> sandbox.checkFrame(UUID.randomUUID(), frame)).hasMessageContaining("fenced");
        var successor = new MediaSandbox(slot, files, 0, 0);
        successor.recover();
        assertThat(successor.health().getStatus().getCode()).isEqualTo("DOWN");
        restart();
        assertThat(successor.health().getStatus().getCode()).isEqualTo("UP");
        assertThat(files.jobs()).isEmpty();
    }

    @Test
    void aRestartDuringTheJobCannotClearAFenceSetAfterThatRestart() throws Exception {
        var sandbox = new MediaSandbox(slot, files, SECONDS.toNanos(1), 0);
        try (var executor = Executors.newSingleThreadExecutor()) {
            var reply = executor.submit(() -> sandbox.checkFrame(job, frame));
            awaitRequest();
            restart();
            assertThatThrownBy(() -> reply.get(3, SECONDS)).hasCauseInstanceOf(IOException.class);
            files.publish(job, STATUS, CANCELLED.bytes());
            assertThat(sandbox.health().getStatus().getCode()).isEqualTo("DOWN");
            restart();
            assertThat(sandbox.health().getStatus().getCode()).isEqualTo("UP");
        }
    }

    @Test
    void startupCancelsAllStaleJobsEvenBeforeRequestPublication() throws Exception {
        files.create(job, INPUT, frame);
        UUID interrupted = UUID.randomUUID();
        files.create(interrupted, CLAIM, new byte[0]);
        var sandbox = new MediaSandbox(slot, files, 0, 0);
        sandbox.recover();
        assertThat(files.exists(job, CANCEL)).isTrue();
        assertThat(files.exists(interrupted, CANCEL)).isTrue();
        restart();
        assertThat(sandbox.health().getStatus().getCode()).isEqualTo("DOWN");
        new SandboxSupervisor(files, mount).scan(true);
        assertThat(sandbox.health().getStatus().getCode()).isEqualTo("UP");
        assertThat(files.jobs()).isEmpty();
    }

    @Test
    void forgedDoneCannotBypassCountSizeSignatureOrDimensions() throws Exception {
        byte[] badSignature = bitmap();
        badSignature[0] = 0;
        byte[] badHeight = bitmap();
        badHeight[22] = 17;
        rejectResult(null, false);
        rejectResult(badSignature, false);
        rejectResult(badHeight, false);
        rejectResult(new byte[SandboxOperation.OUTPUT_BYTES + 1], false);
        rejectResult(bitmap(), true);
        assertThatThrownBy(() -> SandboxStatus.parse("{\"status\":\"DONE\",\"args\":[]}".getBytes()))
                .isInstanceOf(IOException.class);
    }

    @Test
    void forgedArtworkTerminalCannotSubstituteAFileOrPipe() throws Exception {
        try (var executor = Executors.newSingleThreadExecutor()) {
            for (String attack : java.util.List.of("symlink", "fifo", "bad", "extra")) {
                var sandbox = new MediaSandbox(slot, files, SECONDS.toNanos(2), 0);
                var reply = executor.submit(() -> sandbox.artwork(job, frame, "poster", "image/png"));
                awaitRequest();
                files.create(job, SandboxArtwork.INFO, ByteBuffer.allocate(20).putInt(192).putInt(288)
                        .putInt(1).putInt(192).putInt(288).array());
                Path path = mount.resolve(job + "." + OUTPUT);
                switch (attack) {
                    case "symlink" -> Files.createSymbolicLink(path, mount.resolve(job + "." + INPUT));
                    case "fifo" -> assertThat(new ProcessBuilder("mkfifo", path.toString()).start().waitFor()).isZero();
                    case "extra" -> files.create(job, "out-4", frame);
                    default -> files.create(job, OUTPUT, frame);
                }
                files.publish(job, STATUS, DONE.bytes());
                assertThatThrownBy(() -> reply.get(3, SECONDS)).hasCauseInstanceOf(IOException.class);
            }
        }
    }

    private void rejectResult(byte[] result, boolean extra) throws Exception {
        try (var executor = Executors.newSingleThreadExecutor()) {
            var sandbox = new MediaSandbox(slot, files, SECONDS.toNanos(2), 0);
            var reply = executor.submit(() -> sandbox.checkFrame(job, frame));
            awaitRequest();
            if (result != null) files.create(job, OUTPUT, result);
            if (extra) files.create(job, "out-1", bitmap());
            files.publish(job, STATUS, DONE.bytes());
            assertThatThrownBy(() -> reply.get(3, SECONDS)).hasCauseInstanceOf(IOException.class);
            assertThat(files.jobs()).isEmpty();
        }
    }

    @Test
    void encodeWaitsForCollectionAndLaterWritesCannotChangeValidatedBytes() throws Exception {
        var sandbox = new MediaSandbox(slot, files, SECONDS.toNanos(4), 0);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var reply = executor.submit(() -> sandbox.checkFrame(job, frame));
            awaitRequest();
            var encode = executor.submit(() -> slot.encode(() -> {}));
            assertThatThrownBy(() -> encode.get(100, java.util.concurrent.TimeUnit.MILLISECONDS))
                    .isInstanceOf(TimeoutException.class);
            files.create(job, OUTPUT, bitmap());
            files.publish(job, STATUS, DONE.bytes());
            byte[] collected = reply.get(3, SECONDS);
            encode.get(1, SECONDS);
            assertThat(files.jobs()).isEmpty();
            files.create(job, OUTPUT, new byte[1]);
            assertThat(collected).containsExactly(bitmap());
        }
    }

    private static byte[] bitmap() {
        return ByteBuffer.allocate(SandboxOperation.OUTPUT_BYTES).order(ByteOrder.LITTLE_ENDIAN)
                .putShort((short) 0x4d42).putInt(SandboxOperation.OUTPUT_BYTES).putInt(0).putInt(54)
                .putInt(40).putInt(16).putInt(16).putShort((short) 1).putShort((short) 24).array();
    }

    private void awaitRequest() throws Exception {
        long start = System.nanoTime();
        while (!files.published(job, REQUEST)) {
            if (System.nanoTime() - start > SECONDS.toNanos(2)) throw new TimeoutException();
            Thread.sleep(5);
        }
    }

    @Test
    void aForgedMalformedTerminalCannotPreventRecoveryAfterRestart() throws Exception {
        files.create(job, CLAIM, new byte[0]);
        files.publish(job, STATUS, "{\"status\":\"UNKNOWN\"}".getBytes(StandardCharsets.US_ASCII));
        var sandbox = new MediaSandbox(slot, files, 0, 0);
        sandbox.recover();
        assertThat(sandbox.health().getStatus().getCode()).isEqualTo("DOWN");
        assertThat(files.exists(job, CANCEL)).isTrue();
        restart();
        new SandboxSupervisor(files, mount).scan(true);
        assertThat(SandboxStatus.parse(files.read(job, STATUS, 64))).isEqualTo(CANCELLED);
        assertThat(files.exists(job, RERUN)).isFalse();
        assertThat(sandbox.health().getStatus().getCode()).isEqualTo("UP");
        assertThat(files.jobs()).isEmpty();
    }

    @Test
    void plantedStatusDirectoriesCannotBlockRestartOrRedirectCleanup() throws Exception {
        Path outside = Files.writeString(mount.resolveSibling("sentinel-" + job), "intact");
        try {
            UUID other = UUID.randomUUID();
            files.create(job, CLAIM, new byte[0]);
            files.create(other, CLAIM, new byte[0]);
            Files.createDirectory(mount.resolve(name(job, STATUS)));
            Path directory = Files.createDirectory(mount.resolve(name(other, STATUS)));
            Files.createSymbolicLink(directory.resolve("link"), outside);
            var sandbox = new MediaSandbox(slot, files, 0, 0);
            sandbox.recover();
            assertThat(sandbox.health().getStatus().getCode()).isEqualTo("DOWN");
            restart();
            new SandboxSupervisor(files, mount).scan(true);
            assertThat(SandboxStatus.parse(files.read(job, STATUS, 64))).isEqualTo(CANCELLED);
            assertThat(SandboxStatus.parse(files.read(other, STATUS, 64))).isEqualTo(CANCELLED);
            assertThat(sandbox.health().getStatus().getCode()).isEqualTo("UP");
            assertThat(files.jobs()).isEmpty();
            assertThat(Files.readString(outside)).isEqualTo("intact");
            assertThat(files.entries()).anyMatch(name -> name.startsWith(CONTROL + ".rejected-"));
        } finally {
            Files.delete(outside);
        }
    }

    @Test
    void reservedNamesAreNotMessagesAndARejectedLeafCannotStopTheSupervisor() throws Exception {
        var supervisor = new SandboxSupervisor(files, mount);
        files.create(job, REQUEST, new byte[0]);
        supervisor.scan(false);
        assertThat(files.exists(job, CLAIM)).isFalse();

        UUID broken = UUID.randomUUID();
        Files.createDirectory(mount.resolve(name(broken, STATUS)));
        UUID badClaim = UUID.randomUUID();
        Files.createSymbolicLink(mount.resolve(name(badClaim, CLAIM)), Path.of("outside"));
        files.create(job, CLAIM, new byte[0]);
        files.create(job, CANCEL, new byte[0]);
        files.create(job, STATUS, new byte[0]);
        files.create(job, STATUS + ".tmp", DONE.bytes());
        supervisor.scan(true);
        assertThat(SandboxStatus.parse(files.read(job, STATUS, 64))).isEqualTo(CANCELLED);
        assertThat(SandboxStatus.parse(files.read(badClaim, STATUS, 64))).isEqualTo(FAILED);
        assertThat(mount.resolve(name(broken, STATUS))).isDirectory();
    }

    @Test
    void rejectsAnyRequestArgumentAndBoundsRestartAttempts() throws Exception {
        var supervisor = new SandboxSupervisor(files, mount);
        files.create(job, INPUT, frame);
        files.publish(job, REQUEST, "{\"operation\":\"CHECK_FRAME\",\"arg\":\"-version\"}".getBytes());
        supervisor.scan(false);
        assertThat(SandboxStatus.parse(files.read(job, STATUS, 64))).isEqualTo(FAILED);
        assertThat(files.exists(job, OUTPUT)).isFalse();
        files.delete(job, STATUS);
        supervisor.scan(false);
        assertThat(files.exists(job, RERUN)).isFalse();
        supervisor.scan(true);
        assertThat(files.exists(job, RERUN)).isTrue();
        files.delete(job, STATUS);
        files.delete(job, REQUEST);
        files.publish(job, REQUEST, SandboxOperation.CHECK_FRAME.request());
        supervisor.scan(true);
        assertThat(SandboxStatus.parse(files.read(job, STATUS, 64))).isEqualTo(FAILED);
        assertThat(files.exists(job, OUTPUT)).isFalse();
    }
}
