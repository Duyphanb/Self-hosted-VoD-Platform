package com.vodplatform.worker.cleanup;

import com.vodplatform.worker.probe.WorkerFailureCode;
import com.vodplatform.worker.status.WorkerJobStatus;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.status.WorkerJobStatus.CommitOutcomeUnknownException;
import com.vodplatform.worker.status.WorkerJobStatus.Failed;
import com.vodplatform.worker.status.WorkerJobStatus.Finish;
import com.vodplatform.worker.status.WorkerJobStatus.FinishOutcome;
import com.vodplatform.worker.storage.HlsUploadService;
import java.io.IOException;
import java.sql.SQLException;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Startup recovery requires exactly one worker with no overlapping recreation. */
public final class WorkerStartupRecovery {
    private static final Logger log = LoggerFactory.getLogger(WorkerStartupRecovery.class);
    private static final Failed INTERRUPTED = new Failed(WorkerFailureCode.WORKER_INTERRUPTED);
    private final JobWorkspace workspace;
    private final WorkerJobStatus status;
    private final AttemptPrefixCleanup cleanup;

    private final HlsUploadService uploads;
    private final String thumbnails;

    public WorkerStartupRecovery(JobWorkspace workspace, WorkerJobStatus status, AttemptPrefixCleanup cleanup,
                                 HlsUploadService uploads, String thumbnails) {
        this.uploads = Objects.requireNonNull(uploads);
        this.thumbnails = Objects.requireNonNull(thumbnails);
        this.workspace = Objects.requireNonNull(workspace, "workspace");
        this.status = Objects.requireNonNull(status, "status");
        this.cleanup = Objects.requireNonNull(cleanup, "cleanup");
    }

    public void recover() {
        try {
            log.info("Worker temporary recovery removed {} bytes in job files", workspace.sweep());
        } catch (IOException | RuntimeException ignored) {
            throw new IllegalStateException("Worker startup could not sweep the temporary workspace");
        }
        try {
            var attempts = status.processingAttempts();
            for (Attempt attempt : attempts) {
                boolean stopping = status.recoverOwner(attempt);
                Finish outcome = stopping ? stop(attempt) : interrupt(attempt);
                if (outcome.outcome() != FinishOutcome.COMPLETED) {
                    throw new IllegalStateException("Worker startup could not resolve an orphaned job");
                }
                cleanup.deleteUnreferenced(attempt, outcome.referencedHls());
                discardAbandonedFrames(attempt);
                status.endDelivery();
            }
            if (!status.processingAttempts().isEmpty()) {
                throw new IllegalStateException("Worker startup found unresolved processing jobs");
            }
            log.info("Worker database recovery completed for {} orphaned job pairs", attempts.size());
        } catch (SQLException failure) {
            // The SQLState is a fixed code; the message could carry connection details.
            log.warn("Worker startup database recovery failed with SQLState {}", failure.getSQLState());
            throw new IllegalStateException("Worker startup database recovery could not complete");
        }
    }

    // The failed pair is durable. A crash can leave any subset of the three D2 keys for
    // a reserved version. Do not list, delete prefixes or touch a version of unknown ownership.
    private void discardAbandonedFrames(Attempt attempt) {
        List<UUID> versions;
        try {
            versions = status.abandonedFrames(attempt);
        } catch (SQLException | RuntimeException failure) {
            log.warn("Deferred orphan frame audit for job {}", attempt.jobId());
            return;
        }
        for (UUID version : versions) {
            for (String id : List.of("w320", "w640", "w960")) {
                try {
                    uploads.deleteFrame(thumbnails, attempt.assetId(), attempt.number(), version, id);
                } catch (IOException | RuntimeException failure) {
                    log.warn("Deferred orphan frame cleanup for job {} attempt {}", attempt.jobId(), attempt.number());
                }
            }
        }
    }

    private Finish stop(Attempt attempt) throws SQLException {
        if (!status.cancelStopped(attempt)) throw new SQLException("Interrupted cancellation needs reconciliation");
        return new Finish(FinishOutcome.COMPLETED, null);
    }

    private Finish interrupt(Attempt attempt) throws SQLException {
        try {
            return status.finish(attempt, INTERRUPTED);
        } catch (CommitOutcomeUnknownException ignored) {
            Finish observed = status.readFinishAfterUnknownCommit(attempt, INTERRUPTED);
            return observed.outcome() == FinishOutcome.RETRY ? status.finish(attempt, INTERRUPTED) : observed;
        }
    }
}
