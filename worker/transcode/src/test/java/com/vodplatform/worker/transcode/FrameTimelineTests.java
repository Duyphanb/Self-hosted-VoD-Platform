package com.vodplatform.worker.transcode;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class FrameTimelineTests {
    @Test
    void halfOpenUnevenExtinfUsesTheLastShortSegmentAtTheBoundary() {
        var first = new HlsOutput.Segment(Path.of("one"), Duration.ofMillis(940), 1, "");
        var last = new HlsOutput.Segment(Path.of("two"), Duration.ofMillis(60), 1, "");
        var hls = new HlsOutput(Path.of("hls"), Path.of("master"), List.of(first.path(), last.path()),
                Duration.ofSeconds(1), List.of(first, last));
        assertThat(FrameTimeline.locate(hls, 94).segment()).isEqualTo(1);
        assertThat(FrameTimeline.locate(hls, 100).requestedNs()).isEqualTo(999999999);
    }

    @Test
    void unknownPixelAspectPreservesCodedGeometryWhileExplicitRatiosStillApply() {
        for (String sar : List.of("0/1", "4/3", "1/0", "0/0")) {
            var timeline = new FrameTimeline();
            timeline.accept("[Parsed_showinfo_0 @ x] config in time_base: 1/90000, frame_rate: 25/1");
            timeline.accept("[Parsed_showinfo_0 @ x] n: 0 pts: 90000 pts_time:1 sar:" + sar + " s:640x480 i:P");
            var sample = timeline.nearest(new FrameTimeline.Target(0, 0, 1000000000, 0));
            if (sar.endsWith("/0")) assertThat(sample).isNull();
            else assertThat(sample.scaledWidth(320, 180)).isEqualTo(sar.equals("0/1") ? 240 : 320);
        }
    }

    @Test
    void firstPresentationAndVariableGapsSurviveWrapWithEarlierTies() {
        var timeline = new FrameTimeline();
        timeline.accept("[Parsed_showinfo_0 @ x] config in time_base: 1/90000, frame_rate: 30/1");
        long anchor = FrameTimeline.WRAP - 9000;
        for (long pts : List.of(anchor, 9000L, 18000L)) {
            int index = pts == anchor ? 0 : (int) (pts / 9000);
            timeline.accept("[Parsed_showinfo_0 @ x] n: " + index + " pts: " + pts
                    + " pts_time:0 sar:1/1 s:640x480 i:P");
        }
        var tie = timeline.nearest(new FrameTimeline.Target(1, 200000000, 400000000, 300000000));
        assertThat(tie.index()).isZero();
        var later = timeline.nearest(new FrameTimeline.Target(1, 200000000, 400000000, 490000000));
        assertThat(later.actualUs()).isEqualTo(500000);
        assertThat(later.pts()).isEqualTo(anchor + 27000);
        assertThat(later.scaledWidth(320, 180)).isEqualTo(240);
        assertThat(later.fits(960, 540)).isFalse();
    }

    @Test
    void aSmallLitSubjectInAnOtherwiseBlackSceneIsNotALetterbox() {
        var dark = new byte[320 * 180];
        for (int row = 84; row < 96; row++) {
            java.util.Arrays.fill(dark, row * 320 + 150, row * 320 + 170, (byte) 128);
        }
        assertThat(FrameStage.acceptable(dark, 320, 180)).isFalse();
    }

    @Test
    void blackAndFlashThresholdIncludesExactlyNinetyFivePercent() {
        var pixels = new byte[100];
        java.util.Arrays.fill(pixels, (byte) 16);
        java.util.Arrays.fill(pixels, 95, 100, (byte) 64);
        assertThat(FrameStage.acceptable(pixels, pixels.length, 1)).isFalse();
        pixels[94] = 17;
        assertThat(FrameStage.acceptable(pixels, pixels.length, 1)).isTrue();
        java.util.Arrays.fill(pixels, (byte) 255);
        assertThat(FrameStage.acceptable(pixels, pixels.length, 1)).isFalse();
    }

    @Test
    void allKindsEnforcePixelAndByteBudgetsAndStopAtTheQualityFloor() {
        var caps = List.of(260, 1070, 320);
        for (var kind : WebpVariants.Kind.values()) {
            var sizes = WebpVariants.sizes(kind);
            assertThat(sizes.stream().mapToInt(WebpVariants.Size::kib).sum()).isEqualTo(caps.get(kind.ordinal()));
            var attempts = new ArrayList<Integer>();
            assertThat(WebpVariants.encode(kind, size -> true, (size, quality) -> {
                attempts.add(quality);
                return new byte[size.kib() * 1024 + 1];
            })).isEmpty();
            assertThat(attempts).containsExactly(85, 80, 75, 70);
        }
    }
}
