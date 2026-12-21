package com.vodplatform.worker.transcode;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/** MPEG-TS has a 33-bit 90 kHz clock. HLS here always starts at sequence zero. */
final class FrameTimeline {
    static final long WRAP = 1L << 33;
    private static final Pattern FRAME = Pattern.compile(
            " n:\\s*(\\d+) pts:\\s*(-?\\d+) .*? sar:(\\d+)/(\\d+) s:(\\d+)x(\\d+) ");
    private final List<Long> timestamps = new ArrayList<>();
    private boolean clock;
    private boolean invalid;
    private double aspect;
    private int width;
    private int height;

    record Target(int segment, long startNs, long lengthNs, long requestedNs) {}
    record Sample(int index, long anchor, long pts, long actualUs, int width, int height, double aspect) {
        boolean fits(int boxWidth, int boxHeight) {
            return Math.min(boxWidth, boxHeight * aspect) <= width + 0.001
                    && Math.min(boxHeight, boxWidth / aspect) <= height + 0.001;
        }

        int scaledWidth(int boxWidth, int boxHeight) {
            return even(Math.min(boxWidth, boxHeight * aspect));
        }

        int scaledHeight(int boxWidth, int boxHeight) {
            return even(Math.min(boxHeight, boxWidth / aspect));
        }

        private static int even(double value) {
            return Math.max(2, (int) Math.round(value / 2) * 2);
        }
    }

    static Target locate(HlsOutput hls, int percent) {
        long total = hls.playlistLength().toNanos();
        long requested = Math.clamp(total * percent / 100, 0L, total - 1);
        long start = 0;
        for (int i = 0; i < hls.timeline().size(); i++) {
            long length = hls.timeline().get(i).duration().toNanos();
            if (requested < start + length) return new Target(i, start, length, requested);
            start += length;
        }
        throw new IllegalArgumentException("Unmapped HLS target");
    }

    void accept(String line) {
        if (invalid || !line.startsWith("[Parsed_showinfo_")) return;
        if (line.contains("config in time_base:")) {
            invalid = clock || !line.contains("config in time_base: 1/90000,");
            clock = true;
        } else if (line.contains("] n:")) {
            var match = FRAME.matcher(line);
            if (!clock || !match.find() || timestamps.size() == 4096
                    || Integer.parseInt(match.group(1)) != timestamps.size()) {
                invalid = true;
                return;
            }
            int w = Integer.parseInt(match.group(5));
            int h = Integer.parseInt(match.group(6));
            int numerator = Integer.parseInt(match.group(3));
            int denominator = Integer.parseInt(match.group(4));
            // FFmpeg reports unknown pixel aspect as 0/1. Preserve the coded geometry in that case.
            double sar = numerator == 0 && denominator == 1 ? 1.0 : (double) numerator / denominator;
            double ratio = (double) w / h * sar;
            if (!(ratio > 0 && Double.isFinite(ratio)) || !timestamps.isEmpty()
                    && (width != w || height != h || aspect != ratio)) {
                invalid = true;
                return;
            }
            width = w;
            height = h;
            aspect = ratio;
            long pts = Long.parseLong(match.group(2));
            if (!timestamps.isEmpty()) pts = unwrap(pts, timestamps.getLast());
            if (!timestamps.isEmpty() && pts < timestamps.getLast()) invalid = true;
            timestamps.add(pts);
        }
    }

    static long unwrap(long pts, long reference) {
        return reference + Math.floorMod(pts - reference + WRAP / 2, WRAP) - WRAP / 2;
    }

    Sample nearest(Target target) {
        if (invalid || timestamps.isEmpty()) return null;
        long anchor = timestamps.getFirst();
        long distance = Long.MAX_VALUE;
        Sample best = null;
        for (int i = 0; i < timestamps.size(); i++) {
            long pts = timestamps.get(i);
            long offset = (pts - anchor) * 100_000L;
            if (offset >= target.lengthNs() * 9L) break;
            long delta = Math.abs(offset - (target.requestedNs() - target.startNs()) * 9L);
            if (delta < distance) {
                distance = delta;
                long actual = (target.startNs() + offset / 9) / 1000;
                best = new Sample(i, anchor, pts, actual, width, height, aspect);
            }
        }
        return best;
    }
}
