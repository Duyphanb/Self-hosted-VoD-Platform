package com.vodplatform.worker.queue;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.StreamSelection;
import com.vodplatform.worker.probe.StreamSelector;
import com.vodplatform.worker.probe.WorkerFailureCode;
import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.transcode.HlsOutput;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** Optional D9 metadata is bound to a claim only after mandatory output checks. */
final class ChapterStage {
    private ChapterStage() {}

    static ChapterData extract(MediaSandbox sandbox, StreamSelector probe, Path raw, String extension,
                               BooleanSupplier stopped) {
        if (sandbox == null) return ChapterData.absent("UNAVAILABLE");
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        var result = probe.chapters(raw, extension, stopped);
        if (result.status() != null) return ChapterData.absent(result.status());
        try {
            var parsed = sandbox.chapters(result.payload(), deadline, stopped);
            return deadline - System.nanoTime() > 0 ? parsed : ChapterData.absent("TIMEOUT");
        } catch (InterruptedException stop) {
            Thread.currentThread().interrupt();
            throw new WorkerFailureException(WorkerFailureCode.WORKER_INTERRUPTED, "Chapter exchange interrupted", stop);
        } catch (IOException unavailable) {
            return ChapterData.absent(deadline - System.nanoTime() <= 0 ? "TIMEOUT" : "UNAVAILABLE");
        }
    }

    private record Output(String jobId, String attempt, String status, List<ChapterData.Point> chapters,
                          ChapterClock clock) {}

    static String finish(Attempt attempt, ChapterData data, StreamSelection selection, MediaMetadata media,
                         HlsOutput hls) {
        String outcome = data.status();
        ChapterClock clock = null;
        if ("FOUND".equals(outcome)) {
            try {
                clock = ChapterClock.verify(data, selection.videoIndex(), selection.audioIndex(), media, hls);
                if (clock == null || data.points().getLast().timeMs() >= hls.playlistLength().toMillis()) {
                    outcome = "UNMAPPED";
                    clock = null;
                }
            } catch (IOException invalid) {
                outcome = "UNMAPPED";
            }
        }
        var body = new Output(attempt.jobId().toString(), Integer.toString(attempt.number()), outcome,
                clock == null ? List.of() : data.points(), clock);
        // Include a conservative allowance for PostgreSQL jsonb punctuation and whitespace.
        if (ChapterData.JSON.writeValueAsBytes(body).length > ChapterData.OUTPUT_LIMIT - 4096) {
            body = new Output(body.jobId, body.attempt, "LIMIT", List.of(), null);
        }
        return ChapterData.JSON.writeValueAsString(body);
    }
}
