
package com.vodplatform.library;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class LibraryPages {
    private static final MovieVisibility VISIBILITY = MovieVisibility.PUBLISHED_ONLY;
    private static final String ELIGIBLE_TITLES = """
            WITH history_by_title AS (
                SELECT episode.title_id, max(history.last_watched_at) AS last_watched_at
                FROM watch_history history
                JOIN episodes episode ON episode.id = history.episode_id
                WHERE history.user_id = :user AND episode.status IN (:statuses)
                GROUP BY episode.title_id
            ), eligible AS (
                SELECT title.id, title.title, entry.status, entry.created_at, entry.updated_at, history.last_watched_at,
                       greatest(entry.updated_at, history.last_watched_at) AS activity_at
                FROM titles title
                LEFT JOIN library_entries entry ON entry.title_id = title.id AND entry.user_id = :user
                LEFT JOIN history_by_title history ON history.title_id = title.id
                WHERE title.status IN (:statuses)
                  AND (entry.status IS NOT NULL OR history.title_id IS NOT NULL)
                  AND (:view <> 'TRACKED' OR entry.status IS NOT NULL)
                  AND (:view <> 'UNTRACKED' OR entry.status IS NULL)
                  AND (CAST(:status AS varchar) IS NULL OR entry.status = :status)
            )
            """;
    private static final String COUNTS_AND_RATING = """
            SELECT page.*, watched.episode_count AS watched_episode_count
            FROM title_page page
            CROSS JOIN LATERAL (
                SELECT count(*) AS episode_count
                FROM episodes episode
                JOIN released_episode_assets asset ON asset.episode_id = episode.id
                JOIN playback_progress progress ON progress.episode_id = episode.id AND progress.user_id = :user
                WHERE episode.title_id = page.id AND episode.status IN (:statuses) AND progress.finished
            ) watched
            ORDER BY
            """;

    private final JdbcClient jdbc;
    private final MovieService titles;

    public LibraryPages(JdbcClient jdbc, MovieService titles) {
        this.jdbc = jdbc;
        this.titles = titles;
    }

    public enum LibraryView {
        ALL, TRACKED, UNTRACKED
    }

    public enum LibrarySort {
        RECENT, TITLE, RATING_DESC
    }

    public record LibraryPage(List<LibraryItem> items, PageMeta page) {
    }

    public record LibraryItem(MovieSummaryResponse title, LibraryStatus status, Instant addedAt,
                              Instant statusUpdatedAt, Instant lastWatchedAt, Instant activityAt,
                              int watchedEpisodeCount, BigDecimal userRating) {
    }

    private record TitleRow(UUID titleId, LibraryStatus status, Instant addedAt, Instant statusUpdatedAt,
                            Instant lastWatchedAt, Instant activityAt, int watchedEpisodeCount, BigDecimal userRating) {
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public LibraryPage list(UUID user, LibraryView view, LibraryStatus status, LibrarySort sort, int page, int size) {
        String order = switch (sort) {
            case TITLE -> "lower(title) ASC, id ASC";
            case RECENT -> "activity_at DESC, id DESC";
            case RATING_DESC -> "user_rating DESC NULLS LAST, id DESC";
        };
        long total = query(ELIGIBLE_TITLES + "SELECT count(*) FROM eligible", user, view, status)
                .query(Long.class).single();
        String sql = ELIGIBLE_TITLES + """
                , rated AS (
                    SELECT eligible.*, rating.rating AS user_rating
                    FROM eligible LEFT JOIN ratings rating ON rating.title_id = eligible.id AND rating.user_id = :user
                ), title_page AS (SELECT * FROM rated ORDER BY
                """ + order
                + " LIMIT :size OFFSET :offset) " + COUNTS_AND_RATING + " " + order;
        var rows = query(sql, user, view, status).param("size", size).param("offset", page * size)
                .query(LibraryPages::row).list();
        var summaries = titles.summaries(rows.stream().map(TitleRow::titleId).toList(), VISIBILITY).stream()
                .collect(Collectors.toMap(title -> title.id(), MovieSummaryResponse::of));
        var items = rows.stream().map(row -> new LibraryItem(summaries.get(row.titleId()), row.status(), row.addedAt(),
                row.statusUpdatedAt(), row.lastWatchedAt(), row.activityAt(), row.watchedEpisodeCount(),
                row.userRating())).toList();
        return new LibraryPage(items, new PageMeta(page, size, total, Math.toIntExact(Math.ceilDiv(total, size))));
    }

    private JdbcClient.StatementSpec query(String sql, UUID user, LibraryView view, LibraryStatus status) {
        // ADR-022 D10: an explicit status takes precedence over every view, including UNTRACKED.
        LibraryView effectiveView = status == null ? view : LibraryView.TRACKED;
        return jdbc.sql(sql).param("user", user).param("view", effectiveView.name())
                .param("status", status == null ? null : status.name())
                .param("statuses", VISIBILITY.statuses().stream().map(Enum::name).toList());
    }

    private static TitleRow row(ResultSet row, int index) throws SQLException {
        String status = row.getString("status");
        return new TitleRow(row.getObject("id", UUID.class), status == null ? null : LibraryStatus.valueOf(status),
                instant(row, "created_at"), instant(row, "updated_at"), instant(row, "last_watched_at"),
                instant(row, "activity_at"), row.getInt("watched_episode_count"),
                row.getBigDecimal("user_rating"));
    }

    private static Instant instant(ResultSet row, String name) throws SQLException {
        Timestamp timestamp = row.getTimestamp(name);
        return timestamp == null ? null : timestamp.toInstant();
    }
}
