package com.vodplatform.worker.probe;

import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;
import static com.vodplatform.worker.probe.WorkerFailureCode.PROBE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.UNSUPPORTED_MEDIA;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.worker.testsupport.MediaFixture;
import com.vodplatform.worker.testsupport.MediaFixtures;
import com.vodplatform.worker.testsupport.MediaTools;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

@Tag(MediaTools.FFMPEG_TAG)
class StreamSelectorFfmpegTests {
    private final MediaTools tools = MediaTools.fromEnvironment();
    private final ProbeSettings settings = new ProbeSettings(System.getenv("FFPROBE_PATH"), 15, 10800, 1920, 1080, 8);
    private final StreamSelector selector = new StreamSelector(settings, 32, 4, System.getenv("FFMPEG_PATH"), 60);

    @TempDir
    Path job;

    @Test
    void emptyWhitelistAloneFailsButInventoryWorksWithoutAnyDecoderAndMapsTheLateDefault() {
        Path input = job.resolve("web.mkv");
        var args = source();
        args.addAll(List.of("-map", "0:v"));
        for (int i = 0; i < 5; i++) args.addAll(List.of("-map", "1:a"));
        args.addAll(List.of("-disposition:a:0", "0", "-disposition:a:4", "default",
                "-metadata:s:a:4", "language=eng", "-metadata:s:a:0", "language=not-a-language",
                "-metadata:s:a:4", "title=private", "-c:a", "aac", input.toString()));
        generate(args);
        var command = selector.inventoryCommand(input, "mkv");
        assertThat(command).containsSequence("-codec_whitelist", "none", "-max_streams", "32")
                .contains("-nofind_stream_info", "--fsize=0", "--as=1073741824");
        var rejected = tools.ffprobe(command.subList(command.indexOf("-hide_banner"), command.size()));
        assertThat(rejected.exitCode()).isNotZero();
        assertThat(rejected.stderr()).contains("not on whitelist");
        var selection = selector.inventory(input, "mkv", () -> false);
        assertThat(selection.needsCopy()).isFalse();
        var report = selection.report(false);
        assertThat(report.get(1).language()).isNull();
        assertThat(report.get(5).language()).isEqualTo("eng");
        assertThat(report).extracting(StreamSelection.SourceStream::reason).containsExactly(null,
                "AUDIO_NOT_PACKAGED", "AUDIO_NOT_PACKAGED", "AUDIO_NOT_PACKAGED", "AUDIO_TRACK_CAP", null);
        assertThat(report.toString()).doesNotContain("private");
        assertThat(selector.probe(input, "mkv", () -> false, selection).audioIndex()).isEqualTo(5);
    }

    @Test
    void fansubWithFontsSplitsAt32AndRefusesAnExtraAttachmentEvenIfFfprobeExitsZero() throws IOException {
        Path font = Files.write(job.resolve("sample.ttf"), new byte[16 * 1024]);
        Path subtitles = Files.writeString(job.resolve("sub.srt"), "1\n00:00:00,000 --> 00:00:00,500\nTest\n");
        for (int count : List.of(29, 30)) {
            var args = source();
            Path raw = job.resolve("many-" + count + ".mkv");
            args.addAll(List.of("-i", subtitles.toString(), "-map", "0:v", "-map", "1:a", "-map", "2:s",
                    "-c:a", "aac", "-c:s", "ass"));
            for (int i = 0; i < count; i++) args.addAll(List.of("-attach", font.toString()));
            args.addAll(List.of("-metadata:s:t", "mimetype=application/x-truetype-font", raw.toString()));
            generate(args);
            if (count == 30) {
                assertThatThrownBy(() -> selector.inventory(raw, "mkv", () -> false))
                        .isInstanceOfSatisfying(WorkerFailureException.class, e -> assertThat(e.code())
                                .isEqualTo(MEDIA_LIMIT_EXCEEDED));
                continue;
            }
            var selection = selector.inventory(raw, "mkv", () -> false);
            assertThat(selection.needsCopy()).isTrue();
            var report = selection.report(false);
            assertThat(report).hasSize(32);
            assertThat(report.get(2).reason()).isEqualTo("TEXT_SUBTITLE");
            assertThat(report.subList(3, 32)).allMatch(t -> t.reason().equals("ATTACHMENT"));
            var split = selector.split(raw, "mkv", selection, () -> false);
            assertThat(selector.probe(split.input(), "mkv", () -> false, selection).audioIndex()).isEqualTo(1);
        }
    }

    @Test
    void coverArtIsRemovedAndStrictProbeRejectsASubstituteCopy() throws IOException {
        var fixtures = new MediaFixtures(tools, job);
        Path raw = fixtures.path(MediaFixture.VIDEO_WITH_COVER_ART_MP4);
        var selection = selector.inventory(raw, "mp4", () -> false);
        assertThat(selection.report(false).getLast().reason()).isEqualTo("ATTACHED_PICTURE");
        var split = selector.split(raw, "mp4", selection, () -> false);
        assertThat(selector.probe(split.input(), "mkv", () -> false, selection).width()).isEqualTo(320);
        Path substitute = fixtures.path(MediaFixture.VP9_OPUS_WEBM);
        assertThatThrownBy(() -> selector.probe(substitute, "mkv", () -> false, selection))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        e -> assertThat(e.code()).isEqualTo(PROBE_FAILED));
    }

    @Test
    void audioPresentButUnusableFailsWhileSilentVideoHasNoAudioMap() {
        var fixtures = new MediaFixtures(tools, job);
        var bad = selector.inventory(fixtures.path(MediaFixture.MP2_AUDIO_MKV), "mkv", () -> false);
        assertThatThrownBy(bad::requireUsable).isInstanceOfSatisfying(WorkerFailureException.class,
                e -> assertThat(e.code()).isEqualTo(UNSUPPORTED_MEDIA));
        assertThat(bad.report(false).getLast().reason()).isEqualTo("UNSUPPORTED_CODEC");
        var silent = fixtures.path(MediaFixture.SILENT_H264_MP4);
        var selection = selector.inventory(silent, "mp4", () -> false);
        assertThat(selector.probe(silent, "mp4", () -> false, selection).audioIndex()).isNull();
    }

    @Test
    @org.junit.jupiter.api.Timeout(15)
    void splitFailureBeforeOpeningPipesCannotStrandTheReaders() throws IOException {
        var fixtures = new MediaFixtures(tools, job);
        Path raw = fixtures.withPgs(MediaFixture.H264_AAC_MP4, job.resolve("raw.mkv"));
        var selection = selector.inventory(raw, "mkv", () -> false);
        var failing = new StreamSelector(settings, 32, 4, "/usr/bin/false", 5);
        assertThatThrownBy(() -> failing.split(raw, "mkv", selection, () -> false))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        e -> assertThat(e.code()).isEqualTo(PROBE_FAILED));
        assertThat(job.resolve("pgs-2.sup")).hasSize(0);
    }

    @Test
    @org.junit.jupiter.api.Timeout(15)
    void cancellationWithAllSubtitlePipesOpenJoinsReadersBeforeReturning() throws IOException {
        var fixtures = new MediaFixtures(tools, job);
        Path raw = fixtures.withPgs(MediaFixture.H264_AAC_MP4, job.resolve("raw.mkv"));
        var selection = selector.inventory(raw, "mkv", () -> false);
        Path marker = job.resolve("opened");
        Path child = Files.writeString(job.resolve("stall"), """
                #!/bin/sh
                cd "$(dirname "$0")"
                exec 3>pgs-2.fifo
                printf data >&3
                mkdir opened
                exec /bin/sleep 60
                """);
        assertThat(child.toFile().setExecutable(true)).isTrue();
        var stalled = new StreamSelector(settings, 32, 4, child.toString(), 30);
        assertThatThrownBy(() -> stalled.split(raw, "mkv", selection, () -> Files.exists(marker)))
                .isInstanceOf(java.util.concurrent.CancellationException.class);
        assertThat(job.resolve("pgs-2.sup")).hasContent("data");
        assertThat(Thread.getAllStackTraces().keySet()).noneMatch(t -> t.getName().startsWith("pgs-writer-"));
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void sizeAtOrAboveEitherFsLimitIsNeverSuccess(boolean capCopy) throws IOException {
        var fixtures = new MediaFixtures(tools, job);
        Path raw = fixtures.withPgs(MediaFixture.H264_AAC_MP4, job.resolve("raw.mkv"));
        var selection = selector.inventory(raw, "mkv", () -> false);
        long copy = capCopy ? 1024 : Files.size(raw) + StreamSelector.COPY_MARGIN;
        long pgs = capCopy ? StreamSelector.PGS_LIMIT : 8;
        assertThatThrownBy(() -> selector.split(raw, "mkv", selection, () -> false, copy, pgs))
                .isInstanceOfSatisfying(WorkerFailureException.class,
                        e -> assertThat(e.code()).isEqualTo(MEDIA_LIMIT_EXCEEDED));
        assertThat(Files.size(job.resolve(capCopy ? "selected.mkv" : "pgs-2.sup")))
                .isEqualTo(capCopy ? copy : pgs);
        assertThat(selection.report(false)).noneMatch(t -> t.outcome().equals("PRESERVED"));
        assertThat(selection.report(false).getLast().reason()).isEqualTo("PGS_NOT_PRESERVED");
    }

    private static ArrayList<String> source() {
        return new ArrayList<>(List.of("-v", "error", "-f", "lavfi", "-i", "testsrc2=s=128x96:r=10:d=2",
                "-f", "lavfi", "-i", "sine=d=2:r=48000"));
    }

    private void generate(List<String> args) {
        var result = tools.ffmpeg(args);
        assertThat(result.exitCode()).as(result.stderr()).isZero();
    }
}
