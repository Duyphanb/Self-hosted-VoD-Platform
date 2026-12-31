package com.vodplatform.encoding.admin;

import com.vodplatform.shared.error.ApiException;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Revision checks serialize on the same gate as dispatch and claim. Finishes lock asset before job. */
@Service
public class QueueControls {
    public enum Action { HOLD, RELEASE, PRIORITY, CANCEL }
    public enum Priority { LOW, NORMAL, HIGH }

    public record Pause(Boolean paused, Long revision) {}
    public record Change(Long revision, Action action, Priority priority) {}
    public record Result(long revision, String phase) {}

    private final JdbcTemplate jdbc;

    public QueueControls(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Transactional
    public Result pause(Pause command) {
        if (command == null || command.paused() == null || command.revision() == null || command.revision() < 0) {
            throw invalid();
        }
        var changed = jdbc.query("""
                UPDATE encoding_queue_control SET paused=? WHERE singleton AND revision=? AND paused<>?
                RETURNING revision
                """, (row, index) -> row.getLong(1), command.paused(), command.revision(), command.paused());
        if (changed.isEmpty()) throw stale();
        return new Result(changed.getFirst(), command.paused() ? "PAUSED" : "OPEN");
    }

    @Transactional
    public Result change(UUID jobId, Change command) {
        if (command == null || command.revision() == null || command.revision() < 0 || command.action() == null
                || (command.action() == Action.PRIORITY) != (command.priority() != null)) throw invalid();

        UUID ticket = jdbc.queryForObject("""
                SELECT dispatch_job_id FROM encoding_queue_control WHERE singleton FOR UPDATE
                """, UUID.class);
        var targets = jdbc.queryForList("SELECT video_asset_id FROM encoding_jobs WHERE id=?", UUID.class, jobId);
        if (targets.isEmpty()) throw new ApiException(HttpStatus.NOT_FOUND, "ENCODING_JOB_NOT_FOUND", "Job not found");
        UUID asset = targets.getFirst();
        String state = jdbc.queryForObject("SELECT status FROM video_assets WHERE id=? FOR UPDATE", String.class, asset);
        var rows = jdbc.query("""
                SELECT held, base_priority FROM encoding_jobs j
                WHERE j.id=? AND j.video_asset_id=? AND j.status=? AND j.revision=? AND j.stop_requested_at IS NULL
                  AND NOT EXISTS (SELECT FROM encoding_jobs n WHERE n.video_asset_id=? AND n.attempt>j.attempt)
                FOR UPDATE
                """, (row, index) -> new Snapshot(row.getBoolean(1), row.getInt(2)),
                jobId, asset, state, command.revision(), asset);
        if (rows.isEmpty()) throw stale();
        Snapshot current = rows.getFirst();
        long revision = command.revision() + 1;
        if ("PROCESSING".equals(state) && command.action() == Action.CANCEL) {
            requireOne(jdbc.update("""
                    UPDATE encoding_jobs SET stop_requested_at=clock_timestamp(),revision=revision+1
                    WHERE id=? AND status='PROCESSING' AND revision=? AND stop_requested_at IS NULL
                    """, jobId, command.revision()));
            return new Result(revision, "STOPPING");
        }
        if (!"QUEUED".equals(state)) throw stale();
        switch (command.action()) {
            case HOLD, RELEASE -> {
                boolean hold = command.action() == Action.HOLD;
                if (hold == current.held()) throw stale();
                requireOne(jdbc.update("""
                        UPDATE encoding_jobs SET held=?,revision=revision+1
                        WHERE id=? AND status='QUEUED' AND revision=?
                        """, hold, jobId, command.revision()));
            }
            case PRIORITY -> {
                int priority = command.priority().ordinal();
                if (current.priority() == priority) throw stale();
                requireOne(jdbc.update("""
                        UPDATE encoding_jobs SET base_priority=?,revision=revision+1
                        WHERE id=? AND status='QUEUED' AND revision=?
                        """, priority, jobId, command.revision()));
            }
            case CANCEL -> {
                requireOne(jdbc.update("""
                        UPDATE video_assets SET status='CANCELLED',updated_at=clock_timestamp()
                        WHERE id=? AND status='QUEUED'
                        """, asset));
                requireOne(jdbc.update("""
                        UPDATE encoding_jobs j SET status='CANCELLED',finished_at=clock_timestamp(),
                            reconciled_at=clock_timestamp(),held=false,eligible_since=NULL,
                            eligible_ms=j.eligible_ms+CASE WHEN j.held THEN 0 ELSE
                                greatest(0,encoding_elapsed(c,clock_timestamp())-j.eligible_since) END
                        FROM encoding_queue_control c
                        WHERE c.singleton AND j.id=? AND j.status='QUEUED' AND j.revision=?
                        """, jobId, command.revision()));
            }
        }
        // A reordering can invalidate a different job's nomination. Rearm only if its rank really changed.
        if (ticket != null && !Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS(SELECT FROM encoding_waiting WHERE id=? AND rank=1)", Boolean.class, ticket))) {
            jdbc.update("UPDATE encoding_jobs SET published_at=NULL WHERE id=? AND status='QUEUED'", ticket);
            jdbc.update("""
                    UPDATE encoding_queue_control SET dispatch_job_id=NULL, dispatch_at=NULL,
                        dispatch_generation=dispatch_generation+1 WHERE singleton
                    """);
        }
        if (command.action() == Action.CANCEL) return new Result(revision, "CANCELLED");
        return new Result(revision, jobId.equals(ticket) && jobId.equals(jdbc.queryForObject(
                "SELECT dispatch_job_id FROM encoding_queue_control WHERE singleton", UUID.class))
                ? "DISPATCHED" : "WAITING");
    }

    private static void requireOne(int changed) {
        if (changed != 1) throw stale();
    }

    private static ApiException stale() {
        return new ApiException(HttpStatus.CONFLICT, "ENCODING_QUEUE_CONFLICT", "Refresh the encoding queue");
    }

    static ApiException invalid() {
        return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "Invalid queue parameters");
    }

    private record Snapshot(boolean held, int priority) {}
}
