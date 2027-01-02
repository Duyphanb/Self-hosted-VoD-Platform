package com.vodplatform.encoding.admin;

import com.vodplatform.catalog.dto.PageMeta;
import java.util.List;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AssetHistory {
    private static final String SCOPE = """
            FROM video_assets a
            JOIN episodes e ON e.id = a.episode_id
            JOIN titles t ON t.id = e.title_id
            """;

    // Apply filters to the page only. In particular, a FAILED-only list must still see a newer READY sibling.
    private static final String ROWS = """
            SELECT a.id, a.episode_id, a.title_id, a.title, a.episode_label, a.status, a.created_at, a.updated_at,
                   a.duration_seconds, a.width, a.height, a.codec, a.failure_reason,
                   a.timeline_id IS NOT NULL AS has_timeline, a.retired_at IS NOT NULL AS retired,
                   j.attempt, j.queued_at, j.started_at, j.finished_at, c.asset_id = a.id AS is_current,
                   a.id = (SELECT v.id FROM video_assets v WHERE v.episode_id = a.episode_id
                           ORDER BY v.created_at DESC, v.id DESC LIMIT 1) AS newest
            FROM (
                SELECT a.id, a.episode_id, e.title_id, t.title, coalesce(e.display_label, e.ordinal::text) AS episode_label,
                       a.timeline_id, a.retired_at, a.status, a.created_at, a.updated_at,
                       a.duration_seconds, a.width, a.height, a.codec, a.failure_reason
            """ + SCOPE + """
                %s ORDER BY a.created_at DESC, a.id DESC LIMIT :size OFFSET :offset
            ) a
            LEFT JOIN current_episode_assets c ON c.episode_id = a.episode_id
            LEFT JOIN LATERAL (
                SELECT attempt, queued_at, started_at, finished_at FROM encoding_jobs
                WHERE video_asset_id = a.id ORDER BY attempt DESC LIMIT 1
            ) j ON true
            ORDER BY a.created_at DESC, a.id DESC
            """;

    private final NamedParameterJdbcTemplate jdbc;

    public AssetHistory(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    static String conditions(AssetFilters filters, MapSqlParameterSource parameters) {
        String where = "WHERE true";
        if (filters.titleId() != null) {
            where += " AND e.title_id = :title";
            parameters.addValue("title", filters.titleId());
        }
        if (filters.episodeId() != null) {
            where += " AND a.episode_id = :episode";
            parameters.addValue("episode", filters.episodeId());
        }
        if (filters.status() != null) {
            where += " AND a.status = :status";
            parameters.addValue("status", filters.status().name());
        }
        return where;
    }

    public record Result(List<VideoAssetAdmin> items, PageMeta page) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Result list(AssetFilters filters) {
        var parameters = new MapSqlParameterSource()
                .addValue("size", filters.size())
                .addValue("offset", filters.page() * filters.size());
        String where = conditions(filters, parameters);
        long total = jdbc.queryForObject("SELECT count(*) " + SCOPE + where, parameters, Long.class);
        var items = jdbc.query(ROWS.formatted(where), parameters, (row, index) -> VideoAssetAdmin.read(row));
        int pages = Math.toIntExact(Math.ceilDiv(total, filters.size()));
        return new Result(items, new PageMeta(filters.page(), filters.size(), total, pages));
    }
}
