package com.vodplatform.worker.queue;

import com.vodplatform.worker.status.WorkerJobStatus;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.status.WorkerJobStatus.Derivative;
import com.vodplatform.worker.status.WorkerJobStatus.Manifest;
import com.vodplatform.worker.storage.HlsUploadService;
import com.vodplatform.worker.transcode.FfmpegHlsService;
import com.vodplatform.worker.transcode.FrameStage;
import com.vodplatform.worker.transcode.FrameStage.Reason;
import com.vodplatform.worker.transcode.HlsOutput;
import java.io.IOException;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.SQLException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Optional phases have distinct watchdog lifetimes. A recheck failure in frames() remains required. */
record FramePublication(WorkerJobStatus status, HlsUploadService upload, WorkerDiskBudget disk,
                        String bucket, int timeoutSeconds) {
    private static final Logger log = LoggerFactory.getLogger(FramePublication.class);

    FrameStage.Winner select(Attempt attempt, FfmpegHlsService service, HlsOutput hls, Path job, long sidecars,
                             Duration duration, BooleanSupplier stopping) {
        var watch = disk.watchUpload(job, sidecars, duration, () -> {});
        FrameStage.Result result;
        try (watch) {
            result = service.frames(hls, Duration.ofSeconds(timeoutSeconds),
                    () -> stopping.getAsBoolean() || watch.failed(), stopping);
        }
        if (watch.failed() || result.failure() != null) {
            warn(attempt, watch.failed() ? Reason.WATCHDOG : result.failure());
            return null;
        }
        if (result.winner() == null) {
            log.info("Frame noWinner=1 job={} asset={} attempt={}", attempt.jobId(), attempt.assetId(), attempt.number());
        }
        return result.winner();
    }

    final class Pending {
        private final Attempt attempt;
        private Manifest manifest;
        private boolean uploaded;
        private long requiredBytes;

        Pending(Attempt attempt) {
            this.attempt = attempt;
        }

        Manifest store(FrameStage.Winner winner, Path job, long sidecars, Duration duration,
                       WorkerDiskAdmission.Reservation reservation, BooleanSupplier stopping) {
            if (winner == null) return null;
            try {
                var version = status.reserveFrame(attempt, reservation.reservationId());
                if (version == null) throw new SQLException("Frame reservation rejected");
                var variants = winner.variants().stream().map(FramePublication::descriptor).toList();
                manifest = new Manifest(version, winner.segment(), winner.anchor(), winner.pts(),
                        winner.requestedUs(), winner.actualUs(), variants);
            } catch (SQLException | RuntimeException failure) {
                warn(attempt, Reason.UPLOAD_FAILED);
                return null;
            }
            // Snapshot confirmed HLS and sidecars before any optional PUT adds to the ledger.
            requiredBytes = reservation.uploadedBytes();
            var watch = disk.watchUpload(job, sidecars, duration, upload::cancelActiveUpload);
            try (watch) {
                upload.uploadFrames(bucket, attempt.assetId(), attempt.number(), manifest.version(), winner.variants(),
                        () -> stopping.getAsBoolean() || watch.failed(), reservation::stored);
                uploaded = true;
            } catch (IOException | RuntimeException ignored) {
                // The request may have persisted. Keep the exact keys for fenced cleanup.
            } finally {
                reservation.storageEnded();
            }
            uploaded &= !watch.failed();
            if (uploaded) return manifest;
            warn(attempt, watch.failed() ? Reason.WATCHDOG : Reason.UPLOAD_FAILED);
            return null;
        }

        void afterFinish(WorkerDiskAdmission.Reservation reservation) {
            if (manifest == null) return;
            try {
                if (!status.discardable(attempt, manifest.version())) return;
            } catch (SQLException | RuntimeException unknown) {
                log.warn("Deferred frame reconciliation for job {}", attempt.jobId());
                return;
            }
            if (uploaded) warn(attempt, Reason.UPLOAD_FAILED);
            reservation.report(requiredBytes);
            for (var variant : manifest.variants()) {
                try {
                    upload.deleteFrame(bucket, attempt.assetId(), attempt.number(), manifest.version(), variant.id());
                } catch (IOException | RuntimeException ignored) {
                    log.warn("Deferred frame cleanup for job {} attempt {}", attempt.jobId(), attempt.number());
                }
            }
            reservation.storageEnded();
        }
    }

    private static Derivative descriptor(FrameStage.Variant variant) {
        try {
            var hash = MessageDigest.getInstance("SHA-256").digest(variant.bytes());
            return new Derivative(variant.id(), variant.width(), variant.height(), variant.bytes().length,
                    HexFormat.of().formatHex(hash));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("Missing SHA-256");
        }
    }

    private static void warn(Attempt attempt, Reason reason) {
        log.warn("Frame stage job={} asset={} attempt={} reason={}", attempt.jobId(), attempt.assetId(),
                attempt.number(), reason);
    }
}
