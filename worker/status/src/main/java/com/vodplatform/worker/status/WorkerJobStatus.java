package com.vodplatform.worker.status;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.StreamSelection.SourceStream;
import com.vodplatform.worker.probe.WorkerFailureCode;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import javax.sql.DataSource;
import tools.jackson.databind.json.JsonMapper;

/** Short, paired JDBC transactions for D19/D20. The caller owns delivery retries and media work. */
public final class WorkerJobStatus {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final DataSource dataSource;

    public WorkerJobStatus(DataSource dataSource) {
        this.dataSource = Objects.requireNonNull(dataSource, "dataSource");
    }

    public record Attempt(UUID jobId, UUID assetId, int number) {
        public Attempt {
            Objects.requireNonNull(jobId, "jobId");
            Objects.requireNonNull(assetId, "assetId");
            if (number < 1) throw new IllegalArgumentException("Attempt must be positive");
        }
    }

    // There is one media slot. The UUID is chosen once per delivery, before the first claim transaction.
    private record Ownership(Attempt attempt, UUID incarnation, UUID token) {}
    private volatile Ownership delivery;

    public void beginDelivery(Attempt attempt, UUID incarnation) {
        delivery = new Ownership(attempt, Objects.requireNonNull(incarnation), UUID.randomUUID());
    }

    public void endDelivery() {
        delivery = null;
    }

    public boolean nominated(Attempt attempt) throws SQLException {
        return read(connection -> {
            try (var check = prepare(connection, """
                    SELECT EXISTS(SELECT FROM encoding_queue_control WHERE dispatch_job_id=?)
                    """, attempt.jobId()); var result = check.executeQuery()) {
                return result.next() && result.getBoolean(1);
            }
        });
    }

    private Ownership owner(Attempt attempt) throws SQLException {
        var bound = delivery;
        if (bound == null || !bound.attempt().equals(attempt)) throw new SQLException("Missing delivery owner");
        return bound;
    }

    /** The conditional transaction doubles as readback after a lost COMMIT reply. */
    private Claim acquire(Attempt attempt, boolean refused) throws SQLException {
        var bound = owner(attempt);
        return transaction(connection -> {
            try (var statement = prepare(connection, "SELECT public.encoding_acquire(?,?,?,?,?,?)",
                    attempt.jobId(), attempt.assetId(), attempt.number(), bound.incarnation(), bound.token(), refused);
                    var rows = statement.executeQuery()) {
                if (!rows.next()) throw new SQLException("Missing encoding claim result");
                var outcome = ClaimOutcome.valueOf(rows.getString(1));
                var raw = outcome == ClaimOutcome.ACQUIRED ? lockPair(connection, attempt).asset().raw() : null;
                return new WorkResult<>(new Claim(outcome, raw), outcome == ClaimOutcome.ACQUIRED
                        || outcome == ClaimOutcome.STALE);
            }
        });
    }

    public enum Pulse { RUNNING, STOPPING, FENCED }

    public Pulse heartbeat(Attempt attempt) throws SQLException {
        var bound = owner(attempt);
        try (var connection = dataSource.getConnection();
                var statement = prepare(connection, "SELECT public.encoding_heartbeat(?,?,?,?,?)",
                        attempt.jobId(), attempt.assetId(), attempt.number(), bound.incarnation(), bound.token());
                var result = statement.executeQuery()) {
            if (!result.next()) throw new SQLException("Missing heartbeat response");
            return Pulse.valueOf(result.getString(1));
        }
    }

    public boolean cancelStopped(Attempt attempt) throws SQLException {
        var bound = owner(attempt);
        return transaction(connection -> {
            try (var statement = prepare(connection, "SELECT public.encoding_cancel_stopped(?,?,?,?,?)",
                    attempt.jobId(), attempt.assetId(), attempt.number(), bound.incarnation(), bound.token());
                    var result = statement.executeQuery()) {
                if (!result.next()) throw new SQLException("Missing stop response");
                return new WorkResult<>(result.getBoolean(1), result.getBoolean(1));
            }
        });
    }

    /** Only the non-overlapping startup recovery, before replacing the ledger holder, may reconcile an old owner. */
    public boolean recoverOwner(Attempt attempt) throws SQLException {
        return read(connection -> {
            try (var statement = prepare(connection, """
                    SELECT worker_incarnation, claim_id, stop_requested_at IS NOT NULL FROM encoding_jobs
                    WHERE id=? AND video_asset_id=? AND attempt=? AND status='PROCESSING'
                    """, attempt.jobId(), attempt.assetId(), attempt.number()); var row = statement.executeQuery()) {
                if (!row.next()) throw new SQLException("Missing interrupted job");
                var owner = row.getObject(1, UUID.class);
                var token = row.getObject(2, UUID.class);
                if (token == null || owner == null) throw new SQLException("Inconsistent interrupted job");
                delivery = new Ownership(attempt, owner, token);
                return row.getBoolean(3);
            }
        });
    }

    private void bindFinish(Connection connection, Attempt attempt) throws SQLException {
        if (delivery == null) return;
        var bound = owner(attempt);
        try (var bind = prepare(connection, """
                SELECT set_config('vod.encoding_claim',?,true),set_config('vod.encoding_worker',?,true)
                """, bound.token().toString(), bound.incarnation().toString())) {
            bind.execute();
        }
    }

    public record RawObject(String bucket, String objectKey) {}

    public enum ClaimOutcome { ACQUIRED, RETRY, STALE, INVALID, UNRESOLVED }

    /** The pre-claim inspection exposes only a queued pair to the worker for its bounded stat. */
    public record Claim(ClaimOutcome outcome, RawObject raw) {}

    public record HlsObject(String bucket, String masterKey) {
        public HlsObject {
            if (bucket == null || bucket.isBlank() || bucket.length() > 100
                    || masterKey == null || masterKey.isBlank() || masterKey.length() > 512) {
                throw new IllegalArgumentException("Invalid HLS object location");
            }
        }
    }

    public sealed interface Completion permits Ready, Failed {
        List<SourceStream> streams();
    }

    public record Derivative(String id, int width, int height, int length, String sha256) {}
    public record Manifest(UUID version, int segment, long anchor, long pts, long requestedUs, long actualUs,
                           List<Derivative> variants) {}

    public record Ready(HlsObject hls, MediaMetadata metadata, List<SourceStream> streams, Manifest frame,
                        String chapterCandidates) implements Completion {
        public Ready(HlsObject hls, MediaMetadata metadata, List<SourceStream> streams, Manifest frame) {
            this(hls, metadata, streams, frame, null);
        }

        public Ready(HlsObject hls, MediaMetadata metadata, List<SourceStream> streams) {
            this(hls, metadata, streams, null);
        }

        public Ready(HlsObject hls, MediaMetadata metadata) {
            this(hls, metadata, null);
        }

        public Ready {
            Objects.requireNonNull(hls, "hls");
            Objects.requireNonNull(metadata, "metadata");
        }
    }

    public record Failed(WorkerFailureCode code, List<SourceStream> streams) implements Completion {
        public Failed(WorkerFailureCode code) {
            this(code, null);
        }

        public Failed {
            Objects.requireNonNull(code, "code");
        }
    }

    public enum FinishOutcome { COMPLETED, RETRY, LOST, UNRESOLVED }

    /** The current asset reference must be checked before deleting any lost finish's attempt prefix. */
    public record Finish(FinishOutcome outcome, HlsObject referencedHls) {}

    public static final class CommitOutcomeUnknownException extends SQLException {
        private CommitOutcomeUnknownException() {
            super("Worker status commit outcome requires readback");
        }
    }

    /** Find the latest paired PROCESSING attempts before the one worker starts consumption. */
    public List<Attempt> processingAttempts() throws SQLException {
        return read(connection -> {
            var attempts = new ArrayList<Attempt>();
            try (var statement = connection.prepareStatement("""
                    SELECT asset.id AS asset_id, asset.status AS asset_status, job.id AS job_id, job.attempt,
                           EXISTS (
                               SELECT FROM encoding_jobs newer WHERE newer.video_asset_id = asset.id
                               AND newer.attempt > job.attempt
                           ) AS superseded
                    FROM video_assets asset
                    LEFT JOIN encoding_jobs job ON job.video_asset_id = asset.id AND job.status = 'PROCESSING'
                    WHERE asset.status = 'PROCESSING' OR job.id IS NOT NULL
                    ORDER BY asset.id, job.attempt
                    """); var rows = statement.executeQuery()) {
                while (rows.next()) {
                    UUID jobId = rows.getObject("job_id", UUID.class);
                    if (jobId == null || !"PROCESSING".equals(rows.getString("asset_status"))
                            || rows.getBoolean("superseded")) {
                        throw new SQLException("Worker startup found an inconsistent processing pair");
                    }
                    attempts.add(new Attempt(jobId, rows.getObject("asset_id", UUID.class), rows.getInt("attempt")));
                }
            }
            return List.copyOf(attempts);
        });
    }

    public Claim inspect(Attempt attempt) throws SQLException {
        return read(connection -> {
            Pair pair = lockPair(connection, attempt);
            Claim observed = classifyClaim(pair);
            if (observed.outcome() != ClaimOutcome.RETRY) return observed;
            return new Claim(ClaimOutcome.RETRY, pair.asset().raw());
        });
    }

    /** Retrying an ambiguous commit rechecks both statuses and the latest attempt before writing again. */
    public ClaimOutcome failQueued(Attempt attempt) throws SQLException {
        return acquire(attempt, true).outcome();
    }

    public Claim claim(Attempt attempt) throws SQLException {
        return acquire(attempt, false);
    }

    /** Acquire is idempotent only for the owner of this delivery. */
    public Claim readClaimAfterUnknownCommit(Attempt attempt) throws SQLException {
        return acquire(attempt, false);
    }

    public UUID reserveFrame(Attempt attempt, UUID reservation) throws SQLException {
        return transaction(connection -> {
            try (var statement = prepare(connection, "SELECT frame_api.reserve_frame(?, ?, ?, ?)",
                    attempt.assetId(), attempt.jobId(), attempt.number(), reservation);
                    var rows = statement.executeQuery()) {
                if (!rows.next()) throw new SQLException("Missing frame reservation");
                UUID version = rows.getObject(1, UUID.class);
                return new WorkResult<>(version, version != null);
            }
        });
    }

    public List<UUID> abandonedFrames(Attempt attempt) throws SQLException {
        return read(connection -> {
            try (var statement = prepare(connection, "SELECT * FROM frame_api.abandoned_frames(?, ?, ?)",
                    attempt.assetId(), attempt.jobId(), attempt.number());
                    var rows = statement.executeQuery()) {
                var versions = new ArrayList<UUID>();
                while (rows.next()) versions.add(rows.getObject(1, UUID.class));
                return List.copyOf(versions);
            }
        });
    }

    public boolean discardable(Attempt attempt, UUID version) throws SQLException {
        return read(connection -> {
            try (var statement = prepare(connection, "SELECT frame_api.frame_discardable(?, ?)", attempt.jobId(), version);
                    var rows = statement.executeQuery()) {
                return rows.next() && rows.getBoolean(1);
            }
        });
    }

    public Finish finish(Attempt attempt, Completion completion) throws SQLException {
        Objects.requireNonNull(completion, "completion");
        String streams = completion.streams() == null ? null : JSON.writeValueAsString(completion.streams());
        return transaction(connection -> {
            Pair pair = lockPair(connection, attempt, completion instanceof Ready);
            Finish observed = classifyFinish(pair, completion);
            if (observed.outcome() != FinishOutcome.RETRY) return new WorkResult<>(observed, false);

            bindFinish(connection, attempt);
            if (completion instanceof Ready ready) {
                return finishReady(connection, attempt, ready, streams);
            }
            String error = ((Failed) completion).code().name();
            // The FAILED transition still receives the P09 report through the state guard.
            try (var report = prepare(connection, "SELECT pg_catalog.set_config('vod.failed_source_streams', ?, true)",
                    streams == null ? "" : streams)) {
                report.execute();
            }
            requireOne(update(connection, """
                    UPDATE video_assets SET status = 'FAILED', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND status = 'PROCESSING'
                    """, error, attempt.assetId()));
            requireOne(update(connection, """
                    UPDATE encoding_jobs SET status = 'FAILED', error_message = ?, finished_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND video_asset_id = ? AND attempt = ? AND status = 'PROCESSING'
                    """, error, attempt.jobId(), attempt.assetId(), attempt.number()));
            return new WorkResult<>(new Finish(FinishOutcome.COMPLETED, pair.asset().hls()), true);
        });
    }

    private static WorkResult<Finish> finishReady(Connection connection, Attempt attempt, Ready ready, String streams)
            throws SQLException {
        MediaMetadata media = ready.metadata();
        // The historical S5 rehearsal has no chapter column. Runtime always supplies a bounded
        // outcome, including UNAVAILABLE. Never retry a rejected V38 write without its binding.
        var values = new java.util.ArrayList<Object>();
        java.util.Collections.addAll(values, ready.hls().bucket(), ready.hls().masterKey(), media.durationSeconds(),
                media.width(), media.height(), media.codec(), media.bitrate(), streams);
        boolean chapters = ready.chapterCandidates() != null;
        if (chapters) values.add(ready.chapterCandidates());
        values.add(attempt.assetId());
        requireOne(update(connection, """
                UPDATE video_assets SET status = 'READY', hls_bucket = ?, hls_master_object_key = ?,
                    duration_seconds = ?, width = ?, height = ?, codec = ?, bitrate = ?, source_streams = ?::jsonb,
                    %s failure_reason = NULL, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND status = 'PROCESSING'
                """.formatted(chapters ? "chapter_candidates = ?::jsonb," : ""), values.toArray()));
        requireOne(update(connection, """
                UPDATE encoding_jobs SET status = 'READY', finished_at = CURRENT_TIMESTAMP, error_message = NULL
                WHERE id = ? AND video_asset_id = ? AND attempt = ? AND status = 'PROCESSING'
                """, attempt.jobId(), attempt.assetId(), attempt.number()));
        if (ready.frame() != null) publishFrame(connection, attempt, ready.frame());
        return new WorkResult<>(new Finish(FinishOutcome.COMPLETED, ready.hls()), true);
    }

    private static void publishFrame(Connection connection, Attempt attempt, Manifest frame) throws SQLException {
        var savepoint = connection.setSavepoint();
        try (var statement = prepare(connection, "SELECT frame_api.publish_frame(?, ?, ?, ?, ?::jsonb)",
                attempt.assetId(), attempt.jobId(), attempt.number(), frame.version(),
                JSON.writeValueAsString(frame))) {
            statement.execute();
        } catch (SQLException failure) {
            String state = failure.getSQLState();
            // Bad data, missing grants/functions, local rejection or a statement/lock timeout
            // affect only the optional statement. Let transaction, connection and deadlock failures
            // reach the existing retry/readback path. A failed rollback must also abort the pair.
            if (state == null || !(state.startsWith("22") || state.startsWith("23")
                    || state.startsWith("42") || "P0001".equals(state)
                    || "57014".equals(state) || "55P03".equals(state))) throw failure;
            connection.rollback(savepoint);
        }
        connection.releaseSavepoint(savepoint);
    }

    public Finish readFinishAfterUnknownCommit(Attempt attempt, Completion completion) throws SQLException {
        Objects.requireNonNull(completion, "completion");
        return read(connection -> classifyFinish(lockPair(connection, attempt), completion));
    }

    private static Claim classifyClaim(Pair pair) {
        if (pair.job() == null) {
            return new Claim(ClaimOutcome.INVALID, null);
        }
        if (pair.job().superseded() || pair.terminal()) return new Claim(ClaimOutcome.STALE, null);
        if (pair.both("QUEUED")) return new Claim(ClaimOutcome.RETRY, null);
        return new Claim(ClaimOutcome.UNRESOLVED, null);
    }

    private static Finish classifyFinish(Pair pair, Completion completion) {
        HlsObject referenced = pair.asset() == null ? null : pair.asset().hls();
        if (pair.job() == null) return new Finish(FinishOutcome.UNRESOLVED, referenced);
        if (pair.both("READY") && referenced == null) return new Finish(FinishOutcome.UNRESOLVED, null);
        if (pair.job().superseded()) return new Finish(FinishOutcome.LOST, referenced);
        if (pair.both("PROCESSING")) return new Finish(FinishOutcome.RETRY, referenced);
        boolean completed = switch (completion) {
            case Ready ready -> pair.both("READY") && ready.hls().equals(referenced);
            case Failed failed -> pair.both("FAILED") && failed.code().name().equals(pair.asset().failure())
                    && failed.code().name().equals(pair.job().error());
        };
        if (completed) return new Finish(FinishOutcome.COMPLETED, referenced);
        return new Finish(pair.terminal() ? FinishOutcome.LOST : FinishOutcome.UNRESOLVED, referenced);
    }

    private static Pair lockPair(Connection connection, Attempt attempt) throws SQLException {
        return lockPair(connection, attempt, false);
    }

    private static Pair lockPair(Connection connection, Attempt attempt, boolean completingReady) throws SQLException {
        // FOR UPDATE fences new job FK inserts. Encoding has no dependency on title or episode locks.
        String operation = completingReady ? "/* READY completion */ " : "";
        Asset asset;
        try (var statement = prepare(connection, operation + """
                SELECT status, raw_bucket, raw_object_key, hls_bucket, hls_master_object_key, failure_reason
                FROM video_assets WHERE id = ? FOR UPDATE
                """, attempt.assetId()); var rows = statement.executeQuery()) {
            if (!rows.next()) return new Pair(null, null);
            String bucket = rows.getString("hls_bucket");
            String master = rows.getString("hls_master_object_key");
            HlsObject hls = bucket == null || bucket.isBlank() || master == null || master.isBlank()
                    ? null : new HlsObject(bucket, master);
            asset = new Asset(rows.getString("status"),
                    new RawObject(rows.getString("raw_bucket"), rows.getString("raw_object_key")),
                    hls, rows.getString("failure_reason"));
        }
        try (var statement = prepare(connection, """
                SELECT job.status, job.error_message, EXISTS (
                    SELECT FROM encoding_jobs newer WHERE newer.video_asset_id = job.video_asset_id
                    AND newer.attempt > job.attempt
                ) AS superseded
                FROM encoding_jobs job WHERE job.id = ? AND job.video_asset_id = ? AND job.attempt = ?
                FOR UPDATE OF job
                """, attempt.jobId(), attempt.assetId(), attempt.number()); var rows = statement.executeQuery()) {
            Job job = rows.next()
                    ? new Job(rows.getString("status"), rows.getString("error_message"), rows.getBoolean("superseded"))
                    : null;
            return new Pair(asset, job);
        }
    }

    private <T> T read(SqlWork<T> work) throws SQLException {
        return transaction(connection -> new WorkResult<>(work.execute(connection), false));
    }

    private <T> T transaction(SqlWork<WorkResult<T>> work) throws SQLException {
        boolean commitAttempted = false;
        boolean committed = false;
        try (Connection connection = dataSource.getConnection()) {
            connection.setAutoCommit(false);
            WorkResult<T> result;
            try {
                result = work.execute(connection);
            } catch (SQLException | RuntimeException failure) {
                try {
                    connection.rollback();
                } catch (SQLException ignored) {
                    // Closing the connection also ends an open PostgreSQL transaction.
                }
                throw failure;
            }
            if (result.wrotePair()) {
                commitAttempted = true;
                connection.commit();
                committed = true;
            } else {
                // A lost response to a read-only observation must never be treated as our own claim.
                connection.rollback();
            }
            return result.value();
        } catch (SQLException failure) {
            // A close error after COMMIT is never proof of rollback, regardless of its SQLSTATE.
            if (committed || (commitAttempted && !"40P01".equals(failure.getSQLState()))) {
                throw new CommitOutcomeUnknownException();
            }
            throw new SQLException("Worker status transaction failed", failure.getSQLState());
        }
    }

    private static PreparedStatement prepare(Connection connection, String sql, Object... arguments)
            throws SQLException {
        PreparedStatement statement = connection.prepareStatement(sql);
        try {
            for (int i = 0; i < arguments.length; i++) statement.setObject(i + 1, arguments[i]);
            return statement;
        } catch (SQLException failure) {
            try {
                statement.close();
            } catch (SQLException ignored) {
                // Keep the bind failure.
            }
            throw failure;
        }
    }

    private static int update(Connection connection, String sql, Object... arguments) throws SQLException {
        try (var statement = prepare(connection, sql, arguments)) {
            return statement.executeUpdate();
        }
    }

    private static void requireOne(int changed) throws SQLException {
        if (changed != 1) throw new SQLException("Worker status update did not affect one row");
    }

    @FunctionalInterface
    private interface SqlWork<T> {
        T execute(Connection connection) throws SQLException;
    }

    private record WorkResult<T>(T value, boolean wrotePair) {}

    private record Asset(String status, RawObject raw, HlsObject hls, String failure) {}
    private record Job(String status, String error, boolean superseded) {}

    private record Pair(Asset asset, Job job) {
        boolean both(String status) {
            return job != null && status.equals(asset.status()) && status.equals(job.status());
        }

        boolean terminal() {
            return (both("READY") && asset.hls() != null) || both("FAILED") || both("CANCELLED");
        }
    }
}
