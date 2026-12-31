package com.vodplatform.encoding.admin;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.encoding.admin.QueueControls.Priority;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class EncodingQueue {
    private static final String SCOPE = """
            FROM video_assets a
            JOIN episodes e ON e.id=a.episode_id
            JOIN titles t ON t.id=e.title_id
            LEFT JOIN LATERAL (
                SELECT * FROM encoding_jobs WHERE video_asset_id=a.id ORDER BY attempt DESC LIMIT 1
            ) j ON true
            LEFT JOIN encoding_waiting w ON w.id=j.id
            LEFT JOIN current_episode_assets c ON c.episode_id=e.id
            """;

    private static final String COLUMNS = """
            SELECT a.id,a.episode_id,a.status,a.duration_seconds,a.width,a.height,a.codec,a.failure_reason,
                   a.created_at,a.updated_at,t.id AS title_id,t.title,t.part_label,e.ordinal,
                   coalesce(e.display_label,e.ordinal::text) AS episode_label,
                   (CASE WHEN t.content_type='MOVIE' THEN t.status ELSE e.status END)<>'DRAFT' AS draft_required,
                   c.asset_id=a.id AS is_current,
                   a.id=(SELECT id FROM video_assets WHERE episode_id=e.id
                         ORDER BY created_at DESC,id DESC LIMIT 1) AS newest,
                   j.id AS job_id,j.attempt,j.queued_at,j.started_at,j.finished_at,j.revision,
                   j.base_priority,j.held,j.stop_requested_at,j.heartbeat_at,
                   coalesce(w.eligible_seconds,j.eligible_ms/1000) AS eligible_seconds,w.rank,w.effective_priority,
                   j.status='PROCESSING' AND (j.heartbeat_at IS NULL OR
                       j.heartbeat_at < now()-:stale*interval '1 second') AS stale
            """;

    public record Item(@JsonUnwrapped VideoAssetAdmin asset, String partLabel, int ordinal, UUID jobId,
                       Integer attempt, Long revision, boolean newest, boolean current, boolean draftRequired,
                       Priority priority, Priority effectivePriority, boolean held, Long eligibleSeconds, Long rank,
                       Instant stopRequestedAt, Instant heartbeatAt, String phase, List<String> reasons) {}

    public record Result(List<Item> items, PageMeta page, boolean paused, boolean diskPaused, boolean backupBlocked,
                         long revision, Map<String, Long> counts, boolean writerUnknown) {}

    private record Gate(boolean paused, boolean diskPaused, boolean backupBlocked, long revision,
                        UUID dispatch, boolean unknown) {}

    private final NamedParameterJdbcTemplate jdbc;
    private final int stale;

    public EncodingQueue(NamedParameterJdbcTemplate jdbc, @Value("${ENCODING_STALE_SECONDS:45}") int stale) {
        if (stale <= 0) throw new IllegalArgumentException("Heartbeat age must be positive");
        this.jdbc = jdbc;
        this.stale = stale;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Result list(AssetFilters filters, String view) {
        boolean next = "NEXT".equals(view);
        if (!next && !"HISTORY".equals(view)) throw QueueControls.invalid();
        var params = new MapSqlParameterSource().addValue("stale", stale)
                .addValue("size", filters.size()).addValue("offset", filters.page() * filters.size());
        var gate = jdbc.queryForObject("""
                SELECT paused,disk_paused,backup_blocked,revision,dispatch_job_id,
                       EXISTS(SELECT FROM encoding_jobs WHERE status='PROCESSING'
                           AND (heartbeat_at IS NULL OR heartbeat_at<now()-:stale*interval '1 second')) AS unknown
                FROM encoding_queue_control WHERE singleton
                """, params, (row, index) -> new Gate(row.getBoolean(1), row.getBoolean(2), row.getBoolean(3),
                row.getLong(4), row.getObject(5, UUID.class), row.getBoolean(6)));
        String where = AssetHistory.conditions(filters, params);
        if (next) where += " AND w.id IS NOT NULL";
        var counts = new LinkedHashMap<String, Long>();
        jdbc.query("SELECT a.status, count(*) " + SCOPE + where + " GROUP BY a.status", params, row -> {
            counts.put(row.getString(1), row.getLong(2));
        });
        long total = counts.values().stream().mapToLong(Long::longValue).sum();
        String order = next ? "w.rank ASC NULLS LAST, j.queued_at, j.id" : "a.created_at DESC, a.id DESC";
        var items = jdbc.query(COLUMNS + SCOPE + where + " ORDER BY " + order + " LIMIT :size OFFSET :offset",
                params, (row, index) -> item(row, gate));
        var page = new PageMeta(filters.page(), filters.size(), total,
                Math.toIntExact(Math.ceilDiv(total, filters.size())));
        return new Result(items, page, gate.paused(), gate.diskPaused(), gate.backupBlocked(), gate.revision(),
                counts, gate.unknown());
    }

    private static Item item(ResultSet row, Gate gate) throws SQLException {
        var asset = VideoAssetAdmin.read(row);
        UUID job = row.getObject("job_id", UUID.class);
        var stop = VideoAssetAdmin.time(row, "stop_requested_at");
        String phase = switch (asset.status()) {
            case QUEUED -> job != null && job.equals(gate.dispatch()) ? "DISPATCHED" : "WAITING";
            case PROCESSING -> row.getBoolean("stale") ? "RECONCILING" : stop == null ? "RUNNING" : "STOPPING";
            default -> asset.status().name();
        };
        var reasons = new ArrayList<String>();
        if (asset.status().name().equals("QUEUED")) {
            if (row.getBoolean("held")) reasons.add("HELD");
            if (gate.paused()) reasons.add("QUEUE_PAUSED");
            if (gate.diskPaused()) reasons.add("DISK_PAUSED");
            if (gate.backupBlocked()) reasons.add("BACKUP_BLOCKED");
            if (gate.unknown()) reasons.add("WRITER_UNKNOWN");
        }
        if (asset.retryEligible() && row.getBoolean("draft_required")) reasons.add("DRAFT_REQUIRED");
        return new Item(asset, row.getString("part_label"), row.getInt("ordinal"), job,
                asset.latestAttempt(), row.getObject("revision", Long.class), row.getBoolean("newest"),
                row.getBoolean("is_current"), row.getBoolean("draft_required"), priority(row, "base_priority"),
                priority(row, "effective_priority"), row.getBoolean("held"),
                row.getObject("eligible_seconds", Long.class),
                row.getObject("rank", Long.class), stop, VideoAssetAdmin.time(row, "heartbeat_at"), phase, reasons);
    }

    private static Priority priority(ResultSet row, String key) throws SQLException {
        int value = row.getInt(key);
        return row.wasNull() ? null : Priority.values()[value];
    }
}
