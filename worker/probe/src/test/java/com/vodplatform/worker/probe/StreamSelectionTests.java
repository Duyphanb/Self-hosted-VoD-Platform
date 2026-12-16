package com.vodplatform.worker.probe;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

class StreamSelectionTests {
    @Test
    void neverFallsThroughToASecondVideoEvenWhenItIsUsable() {
        var selection = select(track(0, "video", "mpeg2video"), track(1, "video", "h264"));
        assertThatThrownBy(selection::requireUsable).isInstanceOfSatisfying(WorkerFailureException.class,
                e -> assertThat(e.code()).isEqualTo(WorkerFailureCode.UNSUPPORTED_MEDIA));
    }

    @Test
    void firstUsableAudioSurvivesUnsupportedTracksAndEveryOtherStreamGetsAReason() {
        var selection = select(track(0, "audio", "mp2"), track(1, "video", "h264"), track(2, "audio", "dts"),
                track(3, "audio", "truehd"), track(4, "data", "bin_data"), track(5, "video", "vp8"),
                track(6, "subtitle", "subrip"), track(7, "attachment", "ttf"));
        selection.requireUsable();
        assertThat(selection.needsCopy()).isTrue();
        assertThat(selection.videoIndex()).isEqualTo(1);
        assertThat(selection.audioIndex()).isEqualTo(2);
        assertThat(selection.report(false)).extracting(StreamSelection.SourceStream::reason)
                .containsExactly("UNSUPPORTED_CODEC", null, null, "AUDIO_NOT_PACKAGED", "DATA_STREAM",
                        "UNSUPPORTED_CODEC", "TEXT_SUBTITLE", "ATTACHMENT");
    }

    @Test
    void rejectsInvalidFlagsAndDuplicateOrNonContiguousIndices() {
        String first = track(0, "video", "h264");
        for (String bad : List.of(first, track(2, "audio", "aac"), track(1, "audio", "aac")
                .replace("\"default\":0", "\"default\":2"))) {
            assertThatThrownBy(() -> select(first, bad)).isInstanceOfSatisfying(WorkerFailureException.class,
                    e -> assertThat(e.code()).isEqualTo(WorkerFailureCode.PROBE_FAILED));
        }
    }

    @Test
    void forbidsRaisingEitherPolicyCap() {
        var settings = new ProbeSettings("ffprobe", 15, 10800, 1920, 1080, 8);
        assertThatThrownBy(() -> new StreamSelector(settings, 33, 4, "ffmpeg", 60))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new StreamSelector(settings, 32, 5, "ffmpeg", 60))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static StreamSelection select(String... streams) {
        String json = "{\"streams\":[" + String.join(",", streams) + "]}";
        return StreamSelection.read(json.getBytes(StandardCharsets.UTF_8), 32, 4, 8);
    }

    private static String track(int index, String type, String codec) {
        return """
                {"index":%d,"codec_type":"%s","codec_name":"%s","disposition":{"default":0,"attached_pic":0}}
                """.formatted(index, type, codec);
    }
}
