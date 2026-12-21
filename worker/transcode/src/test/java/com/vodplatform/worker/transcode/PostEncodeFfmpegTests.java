package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.testsupport.MediaTools;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

@Tag(MediaTools.FFMPEG_TAG)
class PostEncodeFfmpegTests {
    @TempDir Path job;
    private final MediaTools tools = MediaTools.fromEnvironment();
    private final TranscodeSettings settings = new TranscodeSettings(System.getenv("FFMPEG_PATH"), 60,
            BigDecimal.valueOf(8), 2, 720, 4000, 1, 8);
    private final MediaProcessRunner runner = new MediaProcessRunner();
    private final FfmpegHlsService service = new FfmpegHlsService(settings, runner, new EncodeByteBudget(5000),
            EncodeFileSystem::allocatedBytes);

    @Test
    void rejectingBeforeLaunchDoesNotStartAnIntegrityProcess() {
        // An inaccessible sentinel makes any unintended mandatory recheck fail this test.
        var path = job.resolve("unread.ts");
        var duration = Duration.ofSeconds(6);
        var hls = new HlsOutput(job, job.resolve("master.m3u8"), List.of(path), duration,
                List.of(new HlsOutput.Segment(path, duration, 188, "unused")));
        assertThat(service.frames(hls, Duration.ZERO, () -> false, () -> false).failure())
                .isEqualTo(FrameStage.Reason.TIMEOUT);
        assertThat(service.frames(hls, duration, () -> true, () -> false).failure())
                .isEqualTo(FrameStage.Reason.WATCHDOG);
        // The watchdog can trip between the budget check and the runner's last pre-launch poll.
        var polls = new java.util.concurrent.atomic.AtomicInteger();
        assertThat(service.frames(hls, duration, () -> polls.incrementAndGet() >= 2, () -> false).failure())
                .isEqualTo(FrameStage.Reason.WATCHDOG);
        // After launch cancellation still requires an independent integrity verdict.
        polls.set(0);
        assertThatThrownBy(() -> service.frames(hls, duration, () -> polls.incrementAndGet() >= 3, () -> false))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        e -> assertThat(e.code()).isEqualTo(ENCODE_FAILED));
    }

    @Test
    void skipsBlackOpeningAndLetterboxedFlashWithoutUpscaling() throws Exception {
        var hls = encode("testsrc2=s=640x360:r=24:d=8,drawbox=enable='lt(t,2)':color=black:t=fill,"
                + "drawbox=enable='between(t,1,1.95)':y=36:h=288:color=white:t=fill");
        var result = service.frames(hls, Duration.ofSeconds(20), () -> false, () -> false);
        assertThat(result.failure()).isNull();
        var winner = result.winner();
        assertThat(winner.segment()).isEqualTo(1);
        assertThat(winner.anchor()).isPositive();
        assertThat(winner.requestedUs()).isEqualTo(2_800_000);
        assertThat(winner.actualUs()).isBetween(2_780_000L, 2_820_000L);
        assertThat(winner.variants()).extracting(FrameStage.Variant::id).containsExactly("w320", "w640");
        assertThat(winner.variants().getFirst().bytes().length).isBetween(1, 40960);
        assertThat(service.frames(hls, Duration.ZERO, () -> false, () -> false).failure())
                .isEqualTo(FrameStage.Reason.TIMEOUT);
        assertThat(service.frames(hls, Duration.ofSeconds(20), () -> true, () -> false).failure())
                .isEqualTo(FrameStage.Reason.WATCHDOG);
        Files.write(hls.segments().getFirst(), new byte[188]);
        assertThatThrownBy(() -> service.frames(hls, Duration.ofSeconds(20), () -> false, () -> false))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        e -> assertThat(e.code()).isEqualTo(ENCODE_FAILED));
    }

    @Test
    void rejectsMiddleDamageTruncationAndWholePacketLossEvenWhenTheDecoderCanConcealIt() throws Exception {
        var hls = encode("testsrc2=s=640x360:r=30:d=8,select='not(between(t,0.5,1.5))'");
        var integrity = new SegmentIntegrity(settings, runner);
        var segment = hls.timeline().getFirst();
        byte[] original = Files.readAllBytes(segment.path());
        var middle = original.clone();
        Arrays.fill(middle, middle.length / 2, middle.length / 2 + 1024, (byte) 0x7f);
        int packet = original.length / 188 / 2;
        var missing = Arrays.copyOf(original, original.length - 188 * 10);
        System.arraycopy(original, (packet + 10) * 188, missing, packet * 188, missing.length - packet * 188);
        for (var damaged : List.of(middle, Arrays.copyOf(original, original.length - 93),
                new byte[original.length], missing, Arrays.copyOf(original, packet * 188))) {
            Files.write(segment.path(), damaged);
            assertThatThrownBy(() -> integrity.verify(hls.timeline(), hls.playlistLength(), () -> false))
                    .isInstanceOfSatisfying(WorkerFailureException.class,
                            failure -> assertThat(failure.code()).isEqualTo(ENCODE_FAILED));
        }
        Files.write(segment.path(), original);
        integrity.verify(hls.timeline(), hls.playlistLength(), () -> false);
    }

    @Test
    void packetAlignedCutStillDecodesButDoesNotMatchTheSink() throws Exception {
        Path path = job.resolve("seg_00000.ts");
        var generated = tools.ffmpeg(List.of("-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                "testsrc2=s=320x180:r=25:d=4,select='not(between(t,1,2))'", "-fps_mode", "vfr",
                "-c:v", "libx264", "-threads", "1", "-bf", "0", "-f", "mpegts", path.toString()));
        assertThat(generated.exitCode()).isZero();
        byte[] original = Files.readAllBytes(path);
        int cut = 0;
        for (int offset = 188; offset < original.length; offset += 188) {
            // Start of the final video PES. The previous frame is complete.
            if ((original[offset + 1] & 0x5f) == 0x41 && original[offset + 2] == 0) cut = offset;
        }
        assertThat(cut).isPositive();
        var duration = Duration.ofSeconds(4);
        var hash = java.security.MessageDigest.getInstance("SHA-256");
        var expected = new HlsOutput.Segment(path, duration, original.length,
                java.util.HexFormat.of().formatHex(hash.digest(original)));
        byte[] truncated = Arrays.copyOf(original, cut);
        Files.write(path, truncated);
        var decodable = new HlsOutput.Segment(path, duration, truncated.length,
                java.util.HexFormat.of().formatHex(hash.digest(truncated)));
        var integrity = new SegmentIntegrity(settings, runner);
        integrity.verify(List.of(decodable), duration, () -> false);
        assertThatThrownBy(() -> integrity.verify(List.of(expected), duration, () -> false))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        failure -> assertThat(failure.code()).isEqualTo(ENCODE_FAILED));
    }

    private HlsOutput encode(String video) throws Exception {
        Path input = job.resolve("input.mp4");
        var generated = tools.ffmpeg(List.of("-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", video,
                "-f", "lavfi", "-i", "sine=d=8", "-fps_mode", "vfr", "-c:v", "libx264", "-threads", "1",
                "-c:a", "aac", input.toString()));
        assertThat(generated.exitCode()).isZero();
        var metadata = new MediaMetadata(Duration.ofSeconds(8), 640, 360, 0, false, "h264", 1000, 0, 1, false, false);
        return service.transcode(job, input, "mp4", metadata);
    }
}
