package com.vodplatform.worker.transcode;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Duration;

/** ADR-010 D27 output budget and ADR-016 D2 per-file limit. */
public final class EncodeByteBudget {
    static final long MIB = 1024L * 1024;
    private final long bytesPerSecond;

    public EncodeByteBudget(int outputKbps) {
        if (outputKbps <= 0) throw new IllegalArgumentException("WORKER_OUTPUT_BUDGET_KBPS must be positive");
        bytesPerSecond = outputKbps * 125L;
    }

    public long totalBytes(Duration duration) {
        BigDecimal seconds = BigDecimal.valueOf(duration.getSeconds()).add(BigDecimal.valueOf(duration.getNano(), 9));
        long mediaBytes = seconds.multiply(BigDecimal.valueOf(bytesPerSecond)).setScale(0, RoundingMode.CEILING)
                .longValueExact();
        return Math.addExact(mediaBytes, 16 * MIB);
    }

    long fileBytes(TranscodeSettings settings) {
        long seconds = settings.segmentSeconds();
        long limit = bytesPerSecond * seconds + 8 * MIB;
        long largestSegment = (settings.videoMaxrateKbps() * (seconds + 2) + 128 * seconds) * 125;
        if (limit < 2 * largestSegment) {
            throw new IllegalArgumentException("HLS segment byte limit is less than twice the VBV bound");
        }
        return limit;
    }
}
