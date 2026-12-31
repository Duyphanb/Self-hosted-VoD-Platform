package com.vodplatform.encoding.admin;

import com.vodplatform.catalog.service.EpisodeRowLocks;
import com.vodplatform.encoding.exception.VideoAssetNotFoundException;
import com.vodplatform.encoding.messaging.EncodingJobMessage;
import com.vodplatform.encoding.service.EncodingJobService;
import com.vodplatform.shared.error.ApiException;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class EncodingRetry {
    private static final Logger log = LoggerFactory.getLogger(EncodingRetry.class);
    private final JdbcTemplate jdbc;
    private final EpisodeRowLocks locks;
    private final EncodingJobService jobs;
    private final TransactionTemplate transaction;

    public EncodingRetry(JdbcTemplate jdbc, EpisodeRowLocks locks, EncodingJobService jobs,
                         PlatformTransactionManager manager) {
        this.jdbc = jdbc;
        this.locks = locks;
        this.jobs = jobs;
        transaction = new TransactionTemplate(manager);
        transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        transaction.setTimeout(20);
    }

    public void retry(UUID assetId, Optional<String> requestId) {
        EncodingJobService.requireNoTransaction();
        log.info("Manual encoding retry requested videoAssetId={}", assetId);
        EncodingJobMessage message = transaction.execute(status -> enqueue(assetId));
        jobs.publish(message, requestId);
    }

    private EncodingJobMessage enqueue(UUID assetId) {
        // Capture the attempted generation before waiting. A fast re-failure must not turn the loser into attempt n+2.
        var target = jdbc.query("""
                SELECT a.episode_id, a.status, j.attempt, j.status AS job_status
                FROM video_assets a LEFT JOIN LATERAL (
                    SELECT attempt, status FROM encoding_jobs WHERE video_asset_id = a.id ORDER BY attempt DESC LIMIT 1
                ) j ON true WHERE a.id = ?
                """, (row, index) -> new Target(row.getObject("episode_id", UUID.class), row.getInt("attempt"),
                "FAILED".equals(row.getString("status")) && "FAILED".equals(row.getString("job_status"))),
                assetId).stream().findFirst().orElseThrow(VideoAssetNotFoundException::new);
        if (!target.failed()) throw conflict();

        locks.lockForMediaWrite(target.episodeId());
        // The enqueue trigger reads this gate. Match QueueControls' lock order even for stale commands.
        jdbc.queryForObject("SELECT singleton FROM encoding_queue_control WHERE singleton FOR SHARE", Boolean.class);
        int claimed = jdbc.update("""
                UPDATE video_assets SET status = 'QUEUED', failure_reason = NULL, updated_at = clock_timestamp()
                WHERE id = ? AND episode_id = ? AND status = 'FAILED'
                  AND id = (SELECT id FROM video_assets WHERE episode_id = ? ORDER BY created_at DESC, id DESC LIMIT 1)
                  AND NOT EXISTS (SELECT FROM video_assets WHERE episode_id = ?
                                  AND status IN ('UPLOADED', 'QUEUED', 'PROCESSING'))
                  AND ? = (SELECT max(attempt) FROM encoding_jobs WHERE video_asset_id = ?)
                """, assetId, target.episodeId(), target.episodeId(), target.episodeId(), target.attempt(), assetId);
        if (claimed != 1) throw conflict();

        UUID job = UUID.randomUUID();
        int attempt = Math.incrementExact(target.attempt());
        int inserted = jdbc.update("""
                INSERT INTO encoding_jobs (id, video_asset_id, attempt, status, queued_at, published_at)
                SELECT ?, a.id, ?, 'QUEUED', a.updated_at, NULL FROM video_assets a
                JOIN episodes e ON e.id = a.episode_id JOIN titles t ON t.id = e.title_id
                WHERE a.id = ? AND a.status = 'QUEUED'
                  AND (CASE WHEN t.content_type = 'MOVIE' THEN t.status ELSE e.status END) = 'DRAFT'
                """, job, attempt, assetId);
        if (inserted != 1) {
            throw new ApiException(HttpStatus.CONFLICT, "VIDEO_DRAFT_REQUIRED", "Withdraw before changing video");
        }
        return new EncodingJobMessage(job, assetId, attempt);
    }

    private static ApiException conflict() {
        return new ApiException(HttpStatus.CONFLICT, "VIDEO_ASSET_NOT_RETRYABLE", "This asset cannot be retried");
    }

    private record Target(UUID episodeId, int attempt, boolean failed) {}
}
