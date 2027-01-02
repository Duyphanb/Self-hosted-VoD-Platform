package com.vodplatform.worker.queue;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

import com.vodplatform.worker.probe.ChapterProbe;
import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.StreamSelection;
import com.vodplatform.worker.probe.StreamSelector;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.transcode.HlsOutput;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ChapterStageTests {
    @TempDir Path directory;
    private final Attempt attempt = new Attempt(UUID.randomUUID(), UUID.randomUUID(), 2);

    @Test
    void skipsProbeWhenDisabledAndDoesNotSwallowCancellationOrUnjoinedWriters() throws Exception {
        var probe = mock(StreamSelector.class);
        var sandbox = mock(MediaSandbox.class);
        var raw = directory.resolve("raw");
        assertThat(ChapterStage.extract(null, probe, raw, "mp4", () -> false).status()).isEqualTo("UNAVAILABLE");
        verifyNoInteractions(probe);
        when(probe.chapters(eq(raw), eq("mp4"), any()))
                .thenReturn(new ChapterProbe.Result("TIMEOUT", null))
                .thenReturn(new ChapterProbe.Result(null, new byte[4]))
                .thenThrow(new CancellationException()).thenThrow(new StreamSelector.WriterDidNotStop());
        when(sandbox.chapters(any(), anyLong(), any())).thenThrow(new IOException());
        var timeout = ChapterStage.extract(sandbox, probe, raw, "mp4", () -> false);
        assertThat(timeout.status()).isEqualTo("TIMEOUT");
        var report = ChapterData.JSON.readTree(ChapterStage.finish(attempt, timeout, null, null, null));
        assertThat(report.get("jobId").asString()).isEqualTo(attempt.jobId().toString());
        assertThat(report.get("attempt").asString()).isEqualTo("2");
        assertThat(report.get("chapters").isEmpty()).isTrue();
        verifyNoInteractions(sandbox);
        assertThat(ChapterStage.extract(sandbox, probe, raw, "mp4", () -> false).status()).isEqualTo("UNAVAILABLE");
        assertThatThrownBy(() -> ChapterStage.extract(sandbox, probe, raw, "mp4", () -> true))
                .isInstanceOf(CancellationException.class);
        assertThatThrownBy(() -> ChapterStage.extract(sandbox, probe, raw, "mp4", () -> false))
                .isInstanceOf(StreamSelector.WriterDidNotStop.class);
    }

    private static byte[] pes(int id, long stamp) {
        byte[] b = new byte[188];
        b[0] = 0x47;
        b[1] = 0x40;
        b[3] = 0x10;
        b[6] = 1;
        b[7] = (byte) id;
        b[10] = (byte) 0x80;
        b[11] = (byte) 0x80;
        b[12] = 5;
        b[13] = (byte) (0x21 | ((stamp >>> 29) & 14));
        b[14] = (byte) (stamp >>> 22);
        b[15] = (byte) (1 | (stamp >>> 14));
        b[16] = (byte) (stamp >>> 7);
        b[17] = (byte) (1 | stamp << 1);
        return b;
    }

    private String outcome(long raw, long video, long hlsVideo, long last) throws IOException {
        var segment = directory.resolve("first.ts");
        try (var file = Files.newOutputStream(segment)) {
            file.write(pes(0xe0, hlsVideo));
            file.write(pes(0xc0, 126000));
        }
        var duration = Duration.ofMillis(10001);
        var hls = new HlsOutput(directory, directory.resolve("master.m3u8"), List.of(segment), duration,
                List.of(new HlsOutput.Segment(segment, duration, 376, "test")));
        var metadata = new MediaMetadata(duration, 640, 480, 0, false, "h264", null, 0, 1, false, false, 0L, video);
        var selection = mock(StreamSelection.class);
        when(selection.videoIndex()).thenReturn(2);
        when(selection.audioIndex()).thenReturn(5);
        var data = new ChapterData("FOUND", List.of(new ChapterData.Point(0, "Đầu"), new ChapterData.Point(last, "Sau")),
                List.of(new ChapterData.Anchor(2, raw, true), new ChapterData.Anchor(5, 0, true)));
        var result = ChapterData.JSON.readTree(ChapterStage.finish(attempt, data, selection, metadata, hls));
        var outcome = result.get("status").asString();
        assertThat(result.get("chapters").size()).isEqualTo(outcome.equals("FOUND") ? 2 : 0);
        return outcome;
    }

    @Test
    void acceptsZeroAndPrimingButRejectsLateStartRemuxDriftOrOutOfBoundsWithoutClamping() throws Exception {
        assertThat(outcome(0, 0, 126000, 10000)).isEqualTo("FOUND");
        assertThat(outcome(21000, 21000, 129810, 10000)).isEqualTo("FOUND");
        assertThat(outcome(21000, 21000, 129810, 10001)).isEqualTo("UNMAPPED");
        assertThat(outcome(21000, 19000, 129810, 5000)).isEqualTo("UNMAPPED");
        assertThat(outcome(0, 0, 129810, 5000)).isEqualTo("UNMAPPED");
        assertThat(outcome(3000000, 3000000, 126000, 3000)).isEqualTo("UNMAPPED");
    }
}
