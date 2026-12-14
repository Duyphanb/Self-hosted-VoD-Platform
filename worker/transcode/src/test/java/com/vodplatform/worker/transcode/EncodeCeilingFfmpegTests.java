package com.vodplatform.worker.transcode;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.TrustedDemuxer;
import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.probe.process.OutputSink;
import com.vodplatform.worker.testsupport.MediaTools;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

@Tag(MediaTools.FFMPEG_TAG)
class EncodeCeilingFfmpegTests {
    private static final Duration DEADLINE = Duration.ofSeconds(90);
    private static final Duration SINK_WAIT = Duration.ofSeconds(10);
    private static final EncodeByteBudget BUDGET = new EncodeByteBudget(5000);
    private static final OutputSink DISCARD = (bytes, length) -> {};
    private static final TranscodeSettings SETTINGS = new TranscodeSettings(System.getenv("FFMPEG_PATH"), 90,
            BigDecimal.ONE, 2, 720, 4000, 1, 8);

    @TempDir
    static Path fixture;
    private static Path noisy;
    private static MediaTools tools;

    @BeforeAll
    static void source() {
        tools = MediaTools.fromEnvironment();
        noisy = fixture.resolve("noise.mp4");
        generate(noisy, "testsrc2=s=1280x720:r=25:d=8", "noise=alls=75:allf=t+u:all_seed=73");
    }

    @Test
    void boundedOutputMatchesStockAndExt4AllocationStaysWithinBPlusP(@TempDir Path job) throws Exception {
        Path stock = outputDirectory(job, "stock");
        Path hls = outputDirectory(job, "sink");
        MediaMetadata metadata = metadata(Duration.ofSeconds(8));
        var runner = new MediaProcessRunner();
        var stockArguments = FfmpegCommand.arguments(SETTINGS, TrustedDemuxer.MOV, noisy, stock, metadata);
        assertThat(runner.run(stockArguments, DEADLINE, DISCARD, DISCARD).succeeded()).isTrue();

        long overhead = EncodeFileSystem.verify(job, BUDGET.fileBytes(SETTINGS), EncodeFileSystem::allocatedBytes);
        long ceiling = BUDGET.totalBytes(metadata.duration());
        var sink = new HlsEncodeSink(hls, ceiling, BUDGET.fileBytes(SETTINGS), EncodeFileSystem::allocatedBytes);
        var store = Files.getFileStore(job);
        long startFree = store.getUsableSpace();
        long initiallyAllocated = sink.countedBytes();
        int samples = 0;
        try (var thread = Executors.newSingleThreadExecutor()) {
            var run = thread.submit(() -> runSink(runner, noisy, metadata, sink));
            try {
                while (!run.isDone()) {
                    long footprint = allocatedTree(hls);
                    long counted = sink.countedBytes();
                    long openFileExtentAllowance = (2 + BUDGET.fileBytes(SETTINGS) / 4096 / 340) * 4096;
                    // The two directories can gain blocks between the rename and the next stat.
                    assertThat(footprint).isLessThanOrEqualTo(counted + openFileExtentAllowance + 16 * 4096);
                    assertThat(footprint).isLessThanOrEqualTo(ceiling + overhead);
                    assertThat(startFree - store.getUsableSpace()).isLessThanOrEqualTo(
                            counted - initiallyAllocated + overhead);
                    samples++;
                    Thread.sleep(100);
                }
                assertThat(run.get(DEADLINE.toSeconds(), TimeUnit.SECONDS).succeeded()).isTrue();
                assertThat(sink.awaitPlaylist(SINK_WAIT)).isTrue();
            } finally {
                assertThat(sink.close(SINK_WAIT)).isTrue();
            }
        }
        assertThat(samples).isGreaterThan(1);
        assertThat(sink.countedBytes()).isEqualTo(allocatedTree(hls));
        HlsOutput result = HlsOutputValidator.validate(hls, metadata.duration());
        assertThat(result.segments()).hasSize(4);
        assertThat(Files.mismatch(stock.resolve("master.m3u8"), result.playlist())).isEqualTo(-1);
        for (Path segment : result.segments()) {
            assertThat(Files.mismatch(stock.resolve(hls.relativize(segment)), segment)).isEqualTo(-1);
        }
    }

    @Test
    void theSinkStopsRealFfmpegBeforeTheConfiguredCeiling(@TempDir Path job) throws Exception {
        Path hls = outputDirectory(job, "hls");
        long ceiling = 1024 * 1024;
        var sink = new HlsEncodeSink(hls, ceiling, BUDGET.fileBytes(SETTINGS), EncodeFileSystem::allocatedBytes);
        try {
            try {
                var result = runSink(new MediaProcessRunner(), noisy, metadata(Duration.ofSeconds(8)), sink);
                assertThat(result.succeeded()).isFalse();
            } catch (CancellationException expected) {
                assertThat(sink.failure()).isNotNull();
            }
        } finally {
            assertThat(sink.close(SINK_WAIT)).isTrue();
        }
        assertThat(sink.failure().code()).isEqualTo(MEDIA_LIMIT_EXCEEDED);
        assertThat(allocatedTree(hls)).isLessThanOrEqualTo(ceiling);
        assertThat(hls.resolve("master.m3u8")).doesNotExist();
    }

    @Test
    void prlimitPreventsFfmpegFromExtendingAFile(@TempDir Path job) throws Exception {
        Path output = outputDirectory(job, "hls");
        List<String> limited = new ArrayList<>(List.of("/usr/bin/prlimit", "--fsize=0", "--core=0", "--"));
        limited.addAll(FfmpegCommand.arguments(SETTINGS, TrustedDemuxer.MOV, noisy, output,
                metadata(Duration.ofSeconds(8))));
        var result = new MediaProcessRunner().run(limited, DEADLINE, DISCARD, DISCARD);
        assertThat(result.timedOut()).isFalse();
        assertThat(result.exitCode()).isNotZero();
        assertThat(output.resolve("master.m3u8")).doesNotExist();
        try (var files = Files.list(output.resolve("segments"))) {
            for (Path file : files.toList()) assertThat(Files.size(file)).isZero();
        }
    }

    @Test
    void toleranceAcceptsTheWholeVideoAndRejectsLongerOrGappedMedia(@TempDir Path root) throws IOException {
        var service = FfmpegHlsService.forWorkspace(SETTINGS, new MediaProcessRunner(), BUDGET, root);
        Path job = Files.createDirectory(root.resolve("half-second"));
        Path input = Files.copy(noisy, job.resolve("source.mp4"));
        HlsOutput whole = service.transcode(job, input, "mp4", metadata(Duration.ofMillis(7500)));
        assertThat(whole.playlistLength()).isEqualTo(Duration.ofSeconds(8));

        job = Files.createDirectory(root.resolve("over-tolerance"));
        Path overTolerance = Files.copy(noisy, job.resolve("source.mp4"));
        assertValidationFailure(service, job, overTolerance, Duration.ofMillis(6500));

        job = Files.createDirectory(root.resolve("duration-gap"));
        Path gap = job.resolve("source.mp4");
        generate(gap, "testsrc2=s=320x240:r=20:d=8", "setpts=PTS+if(gte(T\\,6)\\,5/TB\\,0)");
        assertValidationFailure(service, job, gap, Duration.ofSeconds(8));

        job = Files.createDirectory(root.resolve("thirty-seconds"));
        Path longSource = job.resolve("source.mp4");
        generate(longSource, "testsrc2=s=320x240:r=20:d=33", "null");
        assertValidationFailure(service, job, longSource, Duration.ofSeconds(3));
    }

    @ParameterizedTest
    @CsvSource({"3, success", "12, ENCODE_FAILED", "12, MEDIA_LIMIT_EXCEEDED"})
    void handlesTheLastPlaylistAndKeepsARefusalRecordedDuringClose(int delaySeconds, String expected,
                                                                  @TempDir Path job) throws IOException {
        // Use the small fixture so only the final playlist is held deliberately.
        Path input = job.resolve("source.mp4");
        generate(input, "testsrc2=s=320x240:r=20:d=3", "null");
        var service = new FfmpegHlsService(SETTINGS, new MediaProcessRunner(), BUDGET, path -> {
            if (path.getFileName().toString().equals(".hls-put") && isPlaylist(path)) {
                pause(Duration.ofSeconds(delaySeconds));
                if ("MEDIA_LIMIT_EXCEEDED".equals(expected)) return BUDGET.totalBytes(Duration.ofSeconds(3)) + 1;
            }
            return EncodeFileSystem.allocatedBytes(path);
        });

        if ("success".equals(expected)) {
            HlsOutput output = service.transcode(job, input, "mp4", metadata(Duration.ofSeconds(3)));
            assertThat(Files.readString(output.playlist())).contains("#EXT-X-ENDLIST");
        } else {
            assertThatThrownBy(() -> service.transcode(job, input, "mp4", metadata(Duration.ofSeconds(3))))
                    .isInstanceOfSatisfying(WorkerFailureException.class,
                            failure -> assertThat(failure.code().name()).isEqualTo(expected));
            assertThat(job.resolve("hls/master.m3u8")).doesNotExist();
        }
    }

    @Test
    void aStalledSinkGrowsNothingAndKillingFfmpegFailsWithoutAPlaylist(@TempDir Path job) throws Exception {
        Path input = Files.copy(noisy, job.resolve("source.mp4"));
        Path hls = job.resolve("hls");
        Path partial = hls.resolve(".hls-put");
        CountDownLatch opened = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        var service = new FfmpegHlsService(SETTINGS, new MediaProcessRunner(), BUDGET, path -> {
            if (path.equals(hls) && Files.exists(partial)) {
                opened.countDown();
                try {
                    if (!release.await(15, TimeUnit.SECONDS)) throw new IOException("Test did not release the sink");
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException(e);
                }
            }
            return EncodeFileSystem.allocatedBytes(path);
        });
        try (var executor = Executors.newSingleThreadExecutor()) {
            var result = executor.submit(() -> service.transcode(job, input, "mp4", metadata(Duration.ofSeconds(8))));
            try {
                assertThat(opened.await(30, TimeUnit.SECONDS)).isTrue();
                long before = allocatedTree(hls);
                Thread.sleep(500);
                assertThat(allocatedTree(hls)).isEqualTo(before);
                assertThat(Files.size(partial)).isZero();
                var ffmpeg = ProcessHandle.current().children()
                        .filter(child -> child.info().arguments().stream()
                                .anyMatch(args -> List.of(args).contains("file:" + input))).toList();
                assertThat(ffmpeg).hasSize(1);
                assertThat(ffmpeg.getFirst().destroyForcibly()).isTrue();
                ffmpeg.getFirst().onExit().get(5, TimeUnit.SECONDS);
            } finally {
                release.countDown();
            }
            assertThatThrownBy(() -> result.get(15, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(WorkerFailureException.class)
                    .cause().isInstanceOfSatisfying(WorkerFailureException.class,
                            failure -> assertThat(failure.code()).isEqualTo(ENCODE_FAILED));
            assertThat(hls.resolve("master.m3u8")).doesNotExist();
        }
    }

    private static boolean isPlaylist(Path path) throws IOException {
        try (var input = Files.newInputStream(path)) {
            return Arrays.equals(input.readNBytes(7), new byte[] {'#', 'E', 'X', 'T', 'M', '3', 'U'});
        }
    }

    private static void pause(Duration duration) throws IOException {
        try {
            Thread.sleep(duration);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException(e);
        }
    }

    private static void assertValidationFailure(FfmpegHlsService service, Path job, Path input, Duration duration) {
        assertThatThrownBy(() -> service.transcode(job, input, "mp4", metadata(duration)))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        failure -> assertThat(failure.code()).isEqualTo(ENCODE_FAILED));
    }

    private static MediaProcessRunner.Result runSink(MediaProcessRunner runner, Path source, MediaMetadata metadata,
                                                       HlsEncodeSink sink) throws Exception {
        var command = FfmpegCommand.sinkArguments(SETTINGS, TrustedDemuxer.MOV, source, sink, metadata);
        assertThat(command).startsWith("/usr/bin/prlimit", "--fsize=0", "--core=0", "--", SETTINGS.ffmpegPath())
                .containsSubsequence("-method", "PUT", "-protocol_whitelist", "http,tcp")
                .doesNotContain("-t", "-readrate");
        return runner.run(command, DEADLINE, DISCARD, DISCARD, () -> sink.failure() != null);
    }

    private static long allocatedTree(Path directory) throws IOException {
        long total = EncodeFileSystem.allocatedBytes(directory);
        total += EncodeFileSystem.allocatedBytes(directory.resolve("segments"));
        try (var children = Files.list(directory.resolve("segments"))) {
            for (Path segment : children.toList()) total += EncodeFileSystem.allocatedBytes(segment);
        }
        for (String name : List.of(".hls-put", "master.m3u8")) {
            Path child = directory.resolve(name);
            try {
                Files.size(child);
                total += EncodeFileSystem.allocatedBytes(child);
            } catch (NoSuchFileException ignored) {
                // The file has not arrived or its rename completed between samples.
            } catch (IOException e) {
                if (Files.exists(child)) throw e;
            }
        }
        return total;
    }

    private static Path outputDirectory(Path job, String name) throws IOException {
        return Files.createDirectories(job.resolve(name).resolve("segments")).getParent();
    }

    private static MediaMetadata metadata(Duration duration) {
        return new MediaMetadata(duration, 1280, 720, 0, false, "h264", null);
    }

    private static void generate(Path output, String source, String filter) {
        var result = tools.ffmpeg(List.of("-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                source, "-vf", filter, "-fps_mode", "vfr", "-c:v", "libx264", "-preset", "ultrafast",
                "-threads", "1", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output.toString()));
        assertThat(result.exitCode()).as(result.stderr()).isZero();
    }
}
