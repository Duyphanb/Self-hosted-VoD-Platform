package com.vodplatform.worker.transcode;

import static org.assertj.core.api.Assertions.assertThat;

import com.vodplatform.worker.probe.ProbeSettings;
import com.vodplatform.worker.probe.StreamSelector;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.testsupport.MediaFixture;
import com.vodplatform.worker.testsupport.MediaFixtures;
import com.vodplatform.worker.testsupport.MediaTools;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

@Tag(MediaTools.FFMPEG_TAG)
class StreamCopyFfmpegTests {
    private final MediaTools tools = MediaTools.fromEnvironment();
    private final StreamSelector selector = new StreamSelector(
            new ProbeSettings(System.getenv("FFPROBE_PATH"), 15, 10800, 1920, 1080, 8),
            32, 4, System.getenv("FFMPEG_PATH"), 60);

    @TempDir
    Path root;

    @ParameterizedTest
    @ValueSource(strings = {"dca", "truehd"})
    void blurayRemuxCopiesBothPgsStreamsAndEncodesMultichannelAudioToStereo(String codec) throws IOException {
        Path pgs = Files.write(root.resolve("display.sup"), MediaFixtures.displaySet());
        Path source = root.resolve("bluray.mkv");
        ffmpeg("-v", "error", "-f", "lavfi", "-i", "testsrc2=s=192x108:r=24:d=2",
                "-f", "lavfi", "-i", "sine=d=2:r=48000", "-f", "sup", "-i", pgs.toString(),
                "-map", "0:v", "-map", "1:a", "-map", "2", "-map", "2", "-c:v", "libx264",
                "-ac", "6", "-c:a", codec, "-strict", "experimental", "-c:s", "copy", source.toString());
        Path segment = encode(source, "mkv", true);
        for (int index : List.of(2, 3)) {
            assertThat(root.resolve("pgs-" + index + ".sup")).hasBinaryContent(MediaFixtures.displaySet());
        }
        var audio = tools.ffprobe(List.of("-v", "error", "-select_streams", "a", "-show_entries",
                "stream=codec_name,channels,sample_rate", "-of", "csv=p=0", segment.toString()));
        assertThat(audio.exitCode()).isZero();
        assertThat(audio.stdout()).contains("aac,48000,2");
    }

    @ParameterizedTest
    @CsvSource({"90,false", "0,true", "90,true", "270,false", "tag,false"})
    void copiedDisplayPixelsMatchTheNoCopyPath(String angle, boolean reflection) throws IOException {
        Path original = root.resolve("original.mp4");
        ffmpeg("-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=10:d=2",
                "-c:v", "libx264", "-bf", "0", original.toString());
        boolean legacy = angle.equals("tag");
        String extension = legacy ? "mkv" : "mp4";
        Path plain = Files.createDirectory(root.resolve("plain")).resolve("oriented." + extension);
        if (legacy) {
            // D25 exposes the legacy stream tag from Matroska, as in the Issue 5.5 fixture.
            ffmpeg("-v", "error", "-i", original.toString(), "-c", "copy", "-metadata:s:v:0", "rotate=90",
                    plain.toString());
        } else {
            ffmpeg("-v", "error", "-display_rotation:v:0", angle,
                    reflection ? "-display_vflip:v:0" : "-nodisplay_vflip:v:0",
                    "-i", original.toString(), "-c", "copy", plain.toString());
        }
        assertOrientation(plain, angle, reflection);
        String baseline = pixels(encode(plain, extension, false));
        if (!legacy) {
            Path cover = root.resolve("cover.png");
            ffmpeg("-v", "error", "-f", "lavfi", "-i", "color=s=32x32", "-frames:v", "1", cover.toString());
            Path mp4 = Files.createDirectory(root.resolve("cover")).resolve("oriented.mp4");
            ffmpeg("-v", "error", "-i", plain.toString(), "-i", cover.toString(), "-map", "0", "-map", "1",
                    "-c", "copy", "-disposition:v:1", "attached_pic", mp4.toString());
            assertOrientation(mp4, angle, reflection);
            assertThat(pixels(encode(mp4, "mp4", true))).isEqualTo(baseline);
        }
        // D25's mov/mp4 muxer rejects PGS. Keep the oriented source and add the SUP by stream copy in MKV.
        Path rich = root.resolve("oriented.mkv");
        Path sup = Files.write(root.resolve("sub.sup"), MediaFixtures.displaySet());
        ffmpeg("-v", "error", "-i", plain.toString(), "-f", "sup", "-i", sup.toString(),
                "-map", "0", "-map", "1", "-c", "copy", rich.toString());
        assertOrientation(rich, angle, reflection);
        assertThat(pixels(encode(rich, "mkv", true))).isEqualTo(baseline);
        assertThat(root.resolve("pgs-1.sup")).hasBinaryContent(MediaFixtures.displaySet());
    }

    // Check the actual muxed input independently of the worker's orientation parser. Otherwise
    // matching hashes could simply mean both the baseline and the copy fixture lost their transform.
    private void assertOrientation(Path path, String angle, boolean reflection) {
        var demuxer = path.toString().endsWith(".mp4") ? MediaFixture.Demuxer.MOV : MediaFixture.Demuxer.MATROSKA;
        var stream = tools.probeJson(path, demuxer).path("streams").get(0);
        if (angle.equals("tag")) {
            assertThat(stream.path("tags").path("ROTATE").asString()).isEqualTo("90");
            assertThat(stream.path("side_data_list").toString()).doesNotContain("Display Matrix");
            return;
        }
        var matrix = stream.path("side_data_list").valueStream()
                .filter(item -> "Display Matrix".equals(item.path("side_data_type").asString()))
                .findFirst().orElseThrow();
        String[] rows = matrix.path("displaymatrix").asString().strip().split("\\s+");
        // Expected signed entries of the two rows (16.16 fixed point), including the reflected turn.
        int[] expected = switch (angle) {
            case "0" -> new int[] {65536, 0, 0, -65536};
            case "90" -> new int[] {0, reflection ? 65536 : -65536, 65536, 0};
            case "270" -> new int[] {0, 65536, -65536, 0};
            default -> throw new AssertionError(angle);
        };
        assertThat(new int[] {Integer.parseInt(rows[1]), Integer.parseInt(rows[2]),
                Integer.parseInt(rows[5]), Integer.parseInt(rows[6])}).containsExactly(expected);
    }

    private Path encode(Path raw, String extension, boolean copy) throws IOException {
        var selection = selector.inventory(raw, extension, () -> false);
        selection.requireUsable();
        assertThat(selection.needsCopy()).isEqualTo(copy);
        Path input = copy ? selector.split(raw, extension, selection, () -> false).input() : raw;
        String demux = copy ? "mkv" : extension;
        var metadata = selector.probe(input, demux, () -> false, selection);
        var settings = new TranscodeSettings(System.getenv("FFMPEG_PATH"), 60, BigDecimal.TEN, 6, 720, 4000, 1, 8);
        var service = new FfmpegHlsService(settings, new MediaProcessRunner(), new EncodeByteBudget(5000),
                EncodeFileSystem::allocatedBytes);
        return service.transcode(raw.getParent(), input, demux, metadata).segments().getFirst();
    }

    private String pixels(Path segment) {
        return ffmpeg("-v", "error", "-noautorotate", "-i", segment.toString(), "-map", "0:v", "-f", "hash", "-");
    }

    private String ffmpeg(String... args) {
        var result = tools.ffmpeg(List.of(args));
        assertThat(result.exitCode()).as(result.stderr()).isZero();
        return result.stdout();
    }
}
