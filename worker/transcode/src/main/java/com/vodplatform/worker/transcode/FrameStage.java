package com.vodplatform.worker.transcode;

import com.vodplatform.worker.probe.process.LineOutput;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.probe.process.OutputSink;
import com.vodplatform.worker.transcode.FrameTimeline.Sample;
import com.vodplatform.worker.transcode.HlsOutput.Segment;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.function.BooleanSupplier;

/** D4 T1. Never read an input other than a verified segment. All image output goes to bounded pipes. */
public final class FrameStage {
    public enum Reason { TIMEOUT, OUTPUT_LIMIT, PROCESS_FAILED, UPLOAD_FAILED, WATCHDOG }
    public record Variant(String id, int width, int height, byte[] bytes) {}
    public record Winner(int segment, long anchor, long pts, long requestedUs, long actualUs, List<Variant> variants) {}
    public record Result(Winner winner, Reason failure) {}

    private static final int PIPE_LIMIT = 1 << 20;
    private final TranscodeSettings settings;
    private final MediaProcessRunner runner;
    private final BooleanSupplier cancelled;
    private final long deadline;
    private Segment current;
    private Segment failedRead;

    FrameStage(TranscodeSettings settings, MediaProcessRunner runner, Duration timeout, BooleanSupplier cancelled) {
        this.settings = settings;
        this.runner = runner;
        this.cancelled = cancelled;
        deadline = System.nanoTime() + timeout.toNanos();
    }

    Result run(HlsOutput hls, BooleanSupplier stopping) {
        try {
            var winner = choose(hls);
            remaining();
            return new Result(winner, null);
        } catch (RuntimeException failure) {
            // Only a failed process needs a recheck. A pre-launch timeout did not read the segment.
            if (failedRead != null && !stopping.getAsBoolean()) {
                new SegmentIntegrity(settings, runner).verify(List.of(failedRead), failedRead.duration(), stopping);
            }
            Reason reason = failure instanceof Rejected rejected ? rejected.reason : Reason.PROCESS_FAILED;
            return new Result(null, cancelled.getAsBoolean() ? Reason.WATCHDOG : reason);
        }
    }

    private Winner choose(HlsOutput hls) {
        var clocks = new HashMap<Integer, FrameTimeline>();
        var seen = new HashSet<String>();
        for (int percent : List.of(10, 20, 35, 50, 65, 80)) {
            var target = FrameTimeline.locate(hls, percent);
            current = hls.timeline().get(target.segment());
            FrameTimeline timeline = clocks.computeIfAbsent(target.segment(), ignored -> readClock());
            Sample sample = timeline.nearest(target);
            if (sample == null || !sample.fits(320, 180)
                    || !seen.add(target.segment() + "/" + sample.index())) continue;
            if (!acceptable(sample)) continue;
            var images = WebpVariants.encode(WebpVariants.Kind.FRAME,
                    size -> sample.fits(size.width(), size.height()),
                    (size, quality) -> encode(sample, size, quality));
            if (images.isEmpty()) throw new Rejected(Reason.OUTPUT_LIMIT);
            var variants = images.stream().map(image -> new Variant(image.size().id(), image.size().width(),
                    image.size().height(), image.bytes())).toList();
            return new Winner(target.segment(), sample.anchor(), sample.pts(), target.requestedNs() / 1000,
                    sample.actualUs(), variants);
        }
        return null;
    }

    private FrameTimeline readClock() {
        var timeline = new FrameTimeline();
        run(List.of("-vf", "showinfo=checksum=0", "-fps_mode", "passthrough", "-f", "null", "-"),
                (bytes, length) -> {}, new LineOutput(2048, timeline::accept), true);
        return timeline;
    }

    private boolean acceptable(Sample sample) {
        int width = sample.scaledWidth(320, 180);
        int height = sample.scaledHeight(320, 180);
        String filter = "select=eq(n\\," + sample.index() + "),scale=" + width + ":" + height
                + ":out_range=full,format=gray";
        byte[] pixels = capture(filter, List.of("-c:v", "rawvideo", "-f", "rawvideo"));
        if (pixels.length != width * height) throw new Rejected(Reason.PROCESS_FAILED);
        return acceptable(pixels, width, height);
    }

    // The preview precedes our own padding. Also exclude paired solid bars encoded into the source.
    static boolean acceptable(byte[] pixels, int width, int height) {
        int top = 0;
        int left = 0;
        while (top * 2 + 2 < height && blackLine(pixels, top * width, 1, width)
                && blackLine(pixels, (height - 1 - top) * width, 1, width)) top++;
        while (left * 2 + 2 < width && blackLine(pixels, left, width, height)
                && blackLine(pixels, width - 1 - left, width, height)) left++;
        // A small lit subject in a dark field is not evidence of a letterbox. Only trim one axis,
        // preserving at least half the original picture. Unknown geometry keeps the full raster.
        if (top * 4 > height || left * 4 > width || (top > 0 && left > 0)) {
            top = 0;
            left = 0;
        }
        int black = 0;
        int white = 0;
        for (int y = top; y < height - top; y++) {
            for (int x = left; x < width - left; x++) {
                int luma = pixels[y * width + x] & 255;
                if (luma <= 16) black++;
                if (luma >= 245) white++;
            }
        }
        return Math.max(black, white) * 100 < (width - 2 * left) * (height - 2 * top) * 95;
    }

    private static boolean blackLine(byte[] pixels, int offset, int stride, int count) {
        for (int i = 0; i < count; i++) {
            if ((pixels[offset + i * stride] & 255) > 16) return false;
        }
        return true;
    }

    private byte[] encode(Sample sample, WebpVariants.Size size, int quality) {
        int w = size.width();
        int h = size.height();
        // D27 output has already been rotated. Convert BT.709 to the sRGB transfer and WebP's YUV matrix.
        String filter = "select=eq(n\\," + sample.index() + "),scale=" + sample.scaledWidth(w, h)
                + ":" + sample.scaledHeight(w, h) + ",setsar=1,pad=" + w + ":" + h + ":(ow-iw)/2:(oh-ih)/2,"
                + "zscale=pin=709:tin=709:min=709:p=709:t=iec61966-2-1:m=170m,format=yuv420p";
        return capture(filter, List.of("-c:v", "libwebp", "-quality", Integer.toString(quality), "-f", "webp"));
    }

    private byte[] capture(String filter, List<String> codec) {
        // Six previews + twelve trials at 1 MiB each, no filesystem scratch or master.
        var args = new ArrayList<>(List.of("-vf", filter, "-frames:v", "1", "-fs", Integer.toString(PIPE_LIMIT)));
        args.addAll(codec);
        args.add("pipe:1");
        var buffer = new ByteArrayOutputStream();
        run(args, (bytes, length) -> {
            if (buffer.size() <= PIPE_LIMIT) buffer.write(bytes, 0, Math.min(length, PIPE_LIMIT + 1 - buffer.size()));
        }, (bytes, length) -> {}, false);
        if (buffer.size() > PIPE_LIMIT) throw new Rejected(Reason.OUTPUT_LIMIT);
        return buffer.toByteArray();
    }

    private void run(List<String> output, OutputSink stdout, OutputSink stderr, boolean clock) {
        String threads = Integer.toString(settings.threads());
        var args = new ArrayList<>(List.of("/usr/bin/prlimit", "--fsize=0", "--core=0", "--",
                settings.ffmpegPath(), "-hide_banner", "-nostdin", "-nostats", "-loglevel", clock ? "info" : "error",
                "-copyts", "-xerror", "-protocol_whitelist", "file", "-codec_whitelist", "h264",
                "-max_streams", Integer.toString(settings.maxStreams()), "-threads", threads, "-an",
                "-f", "mpegts", "-i", "file:" + current.path(), "-map", "0:v:0", "-map_metadata", "-1",
                "-threads", threads, "-filter_threads", threads));
        args.addAll(output);
        Duration budget = remaining();
        try {
            var result = runner.run(args, budget, stdout, stderr, cancelled);
            if (result.timedOut()) throw new Rejected(Reason.TIMEOUT);
            if (!result.succeeded()) throw new Rejected(Reason.PROCESS_FAILED);
        } catch (MediaProcessRunner.CancelledBeforeStart failure) {
            throw new Rejected(Reason.WATCHDOG);
        } catch (IOException failure) {
            // MediaProcessRunner reports IOException only when the executable could not start.
            throw new Rejected(Reason.PROCESS_FAILED);
        } catch (InterruptedException failure) {
            failedRead = current;
            Thread.currentThread().interrupt();
            throw new Rejected(Reason.PROCESS_FAILED);
        } catch (RuntimeException failure) {
            failedRead = current;
            throw failure;
        }
    }

    private Duration remaining() {
        if (cancelled.getAsBoolean()) throw new Rejected(Reason.WATCHDOG);
        long nanos = deadline - System.nanoTime();
        if (nanos <= 0) throw new Rejected(Reason.TIMEOUT);
        return Duration.ofNanos(nanos);
    }

    private static final class Rejected extends RuntimeException {
        private final Reason reason;

        Rejected(Reason reason) {
            this.reason = reason;
        }
    }
}
