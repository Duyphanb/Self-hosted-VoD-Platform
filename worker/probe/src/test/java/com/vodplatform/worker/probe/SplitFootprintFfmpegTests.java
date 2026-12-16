package com.vodplatform.worker.probe;

import static org.assertj.core.api.Assertions.assertThat;

import com.vodplatform.worker.testsupport.MediaFixtures;
import com.vodplatform.worker.testsupport.MediaTools;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** D9/D14. Report host free space separately: other writers may share the filesystem in CI. */
@Tag(MediaTools.FFMPEG_TAG)
class SplitFootprintFfmpegTests {
    @ParameterizedTest
    @ValueSource(ints = {1, 2, 8, 31})
    void concurrentSubtitleOutputsAreCompleteAndClosedBeforeReturn(int count, @TempDir Path root) throws Exception {
        var tools = MediaTools.fromEnvironment();
        var selector = new StreamSelector(new ProbeSettings(System.getenv("FFPROBE_PATH"), 15, 10800, 1920, 1080, 8),
                32, 4, System.getenv("FFMPEG_PATH"), 90);
        Path sup = root.resolve("source.sup");
        try (var out = Files.newOutputStream(sup)) {
            byte[] display = MediaFixtures.displaySet();
            var timing = ByteBuffer.wrap(display);
            for (int i = 0; i < 4096; i++) {
                // Both segments share the same timestamp, in 90 kHz ticks. No rounding in Matroska.
                // Matroska carries one timestamp. SUP remux writes it to both PTS and DTS.
                timing.putInt(2, i * 90).putInt(6, i * 90).putInt(26, i * 90).putInt(30, i * 90);
                out.write(display);
            }
        }
        Path job = Files.createDirectory(root.resolve("job"));
        Path raw = job.resolve("source.mkv");
        var args = new ArrayList<>(List.of("-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:d=5:r=10",
                "-f", "sup", "-i", sup.toString(), "-map", "0:v"));
        for (int i = 0; i < count; i++) args.addAll(List.of("-map", "1:s"));
        args.addAll(List.of("-c:v", "libx264", "-c:s", "copy", raw.toString()));
        var mux = tools.ffmpeg(args);
        assertThat(mux.exitCode()).as(mux.stderr()).isZero();
        var selection = selector.inventory(raw, "mkv", () -> false);
        assertThat(selection.pgs()).hasSize(count);
        long copyLimit = Files.size(raw) + StreamSelector.COPY_MARGIN;
        long supLimit = Files.size(sup) + 4096;
        long bound = Files.size(raw) + copyLimit + count * supLimit;
        var store = Files.getFileStore(job);
        long startFree = store.getUsableSpace();
        long start = allocated(job);
        long peak = start;
        long drop = 0;
        int samples = 0;
        var thread = Executors.newSingleThreadExecutor(Thread.ofVirtual().factory());
        try {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(95);
            var run = thread.submit(() -> selector.split(raw, "mkv", selection, () -> false, copyLimit, supLimit));
            do {
                peak = Math.max(peak, allocated(job));
                drop = Math.max(drop, startFree - store.getUsableSpace());
                samples++;
                if (!run.isDone()) Thread.sleep(20);
            } while (!run.isDone() && deadline - System.nanoTime() > 0);
            var result = run.get(deadline - System.nanoTime(), TimeUnit.NANOSECONDS);
            assertThat(result.sidecarBytes()).isEqualTo(count * Files.size(sup));
        } finally {
            thread.shutdownNow();
            assertThat(thread.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
        peak = Math.max(peak, allocated(job));
        drop = Math.max(drop, startFree - store.getUsableSpace());
        System.out.printf("split pgs=%d samples=%d allocatedStart=%d peak=%d bound=%d freeDrop=%d%n",
                count, samples, start, peak, bound, drop);
        assertThat(peak).isLessThanOrEqualTo(bound);
        for (int index : selection.pgs()) {
            assertThat(Files.mismatch(sup, job.resolve("pgs-" + index + ".sup"))).isEqualTo(-1);
        }
    }

    private long allocated(Path job) throws IOException, InterruptedException {
        var du = new ProcessBuilder("/usr/bin/du", "-s", "-B1", "--", job.toString()).start();
        try {
            assertThat(du.waitFor(5, TimeUnit.SECONDS)).isTrue();
            assertThat(du.exitValue()).isZero();
            try (var lines = du.inputReader()) {
                return Long.parseLong(lines.readLine().split("\t")[0]);
            }
        } finally {
            du.destroyForcibly();
        }
    }
}
