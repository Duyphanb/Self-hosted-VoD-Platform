
package com.vodplatform.progress.service;

import com.vodplatform.catalog.dto.EpisodeSummary;
import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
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
public class WatchHistoryPages {
    private static final MovieVisibility VISIBILITY = MovieVisibility.PUBLISHED_ONLY;
    private static final String VISIBLE_HISTORY = """
            FROM watch_history history
            JOIN episodes episode ON episode.id = history.episode_id
            JOIN titles title ON title.id = episode.title_id
            WHERE history.user_id = :user AND episode.status IN (:statuses) AND title.status IN (:statuses)
            """;

    private final JdbcClient jdbc;
    private final MovieService titles;
    private final ViewerEpisodes episodes;

    public WatchHistoryPages(JdbcClient jdbc, MovieService titles, ViewerEpisodes episodes) {
        this.jdbc = jdbc;
        this.titles = titles;
        this.episodes = episodes;
    }

    public record HistoryPage(List<HistoryItem> items, PageMeta page) {
    }

    public record HistoryItem(MovieSummaryResponse title, EpisodeSummary episode, Instant startedAt,
                              Instant lastWatchedAt, Instant completedAt) {
    }

    private record HistoryRow(UUID titleId, UUID episodeId, Instant startedAt, Instant lastWatchedAt,
                              Instant completedAt) {
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public HistoryPage list(UUID user, int page, int size) {
        long total = query("SELECT count(*) " + VISIBLE_HISTORY, user).query(Long.class).single();
        var rows = query("""
                SELECT episode.title_id, history.episode_id, history.started_at, history.last_watched_at,
                       history.completed_at
                """ + VISIBLE_HISTORY + """
                ORDER BY history.last_watched_at DESC, history.episode_id DESC
                LIMIT :size OFFSET :offset
                """, user).param("size", size).param("offset", page * size).query(WatchHistoryPages::row).list();
        var summaries = titles.summaries(rows.stream().map(HistoryRow::titleId).distinct().toList(), VISIBILITY)
                .stream().collect(Collectors.toMap(summary -> summary.id(), MovieSummaryResponse::of));
        var episodeSummaries = episodes.summaries(rows.stream().map(HistoryRow::episodeId).toList(), user);
        var items = rows.stream().map(row -> new HistoryItem(summaries.get(row.titleId()),
                episodeSummaries.get(row.episodeId()), row.startedAt(), row.lastWatchedAt(), row.completedAt()))
                .toList();
        return new HistoryPage(items, new PageMeta(page, size, total, Math.toIntExact(Math.ceilDiv(total, size))));
    }

    private JdbcClient.StatementSpec query(String sql, UUID user) {
        return jdbc.sql(sql).param("user", user).param("statuses",
                VISIBILITY.statuses().stream().map(Enum::name).toList());
    }

    private static HistoryRow row(ResultSet row, int index) throws SQLException {
        Timestamp completed = row.getTimestamp("completed_at");
        return new HistoryRow(row.getObject("title_id", UUID.class), row.getObject("episode_id", UUID.class),
                row.getTimestamp("started_at").toInstant(), row.getTimestamp("last_watched_at").toInstant(),
                completed == null ? null : completed.toInstant());
    }
}
