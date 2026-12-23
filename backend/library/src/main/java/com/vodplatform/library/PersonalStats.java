package com.vodplatform.library;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class PersonalStats {
    private static final String COMPLETIONS = """
            FROM watch_history h
            JOIN episodes e ON e.id = h.episode_id AND e.status = 'PUBLISHED'
            JOIN titles t ON t.id = e.title_id AND t.status = 'PUBLISHED'
            """;
    private static final String FINISHED = " WHERE h.user_id = :user AND h.completed_at IS NOT NULL ";
    private final JdbcClient jdbc;

    public PersonalStats(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public record Genre(UUID id, String name, long titleCount) {}
    public record DurationEstimate(long estimatedSeconds, long unknownEpisodeCount) {}
    public record Range(BigDecimal min, BigDecimal max, long count) {}
    public record Ratings(long ratedTitleCount, BigDecimal meanRating, List<Range> distribution) {}
    public record Snapshot(Map<LibraryStatus, Long> statusCounts, long allAvailableWatchedTitleCount,
                           long completedEpisodeCount, List<Genre> topGenres,
                           DurationEstimate completedEpisodeDuration, Ratings ratings) {}

    private record Completed(long count, DurationEstimate duration) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Snapshot read(UUID user) {
        var counts = new EnumMap<LibraryStatus, Long>(LibraryStatus.class);
        for (LibraryStatus status : LibraryStatus.values()) {
            counts.put(status, 0L);
        }
        jdbc.sql("""
                SELECT l.status, count(*) FROM library_entries l JOIN titles t ON t.id = l.title_id
                WHERE l.user_id = :user AND t.status = 'PUBLISHED' GROUP BY l.status
                """).param("user", user).query((row, index) ->
                Map.entry(LibraryStatus.valueOf(row.getString(1)), row.getLong(2))).list()
                .forEach(entry -> counts.put(entry.getKey(), entry.getValue()));
        long watched = jdbc.sql("""
                SELECT count(*) FROM (
                    SELECT e.title_id FROM episodes e
                    JOIN titles t ON t.id = e.title_id AND t.status = 'PUBLISHED'
                    JOIN released_episode_assets a ON a.episode_id = e.id
                    LEFT JOIN playback_progress p ON p.episode_id = e.id AND p.user_id = :user
                    WHERE e.status = 'PUBLISHED'
                    GROUP BY e.title_id HAVING bool_and(p.finished IS TRUE)
                ) watched
                """).param("user", user).query(Long.class).single();
        var completed = jdbc.sql("""
                SELECT count(*), coalesce(sum(a.duration_seconds), 0), count(*) - count(a.duration_seconds)
                """ + COMPLETIONS + " LEFT JOIN released_episode_assets a ON a.episode_id = e.id " + FINISHED)
                .param("user", user).query((row, index) ->
                        new Completed(row.getLong(1), new DurationEstimate(row.getLong(2), row.getLong(3)))).single();
        var genres = jdbc.sql("SELECT g.id, g.name, count(DISTINCT t.id) AS title_count " + COMPLETIONS
                + " JOIN title_genres tg ON tg.title_id = t.id JOIN genres g ON g.id = tg.genre_id " + FINISHED
                + " GROUP BY g.id, g.name ORDER BY title_count DESC, g.name, g.id LIMIT 5")
                .param("user", user).query(Genre.class).list();
        return new Snapshot(counts, watched, completed.count(), genres, completed.duration(), ratings(user));
    }

    private Ratings ratings(UUID user) {
        var ranges = jdbc.sql("""
                SELECT floor(r.rating)::int AS lower_bound, count(*) AS total, sum(r.rating) AS score
                FROM ratings r JOIN titles t ON t.id = r.title_id
                WHERE r.user_id = :user AND t.status = 'PUBLISHED'
                GROUP BY floor(r.rating)
                """).param("user", user).query(Bucket.class).list();
        long[] counts = new long[11];
        long total = 0;
        BigDecimal sum = BigDecimal.ZERO;
        for (Bucket bucket : ranges) {
            counts[bucket.lowerBound()] = bucket.total();
            total += bucket.total();
            sum = sum.add(bucket.score());
        }
        var distribution = new ArrayList<Range>();
        for (int lower = 1; lower <= 10; lower++) {
            BigDecimal min = BigDecimal.valueOf(lower).setScale(1);
            BigDecimal max = lower == 10 ? min : min.add(BigDecimal.valueOf(9, 1));
            distribution.add(new Range(min, max, counts[lower]));
        }
        BigDecimal mean = total == 0 ? null : sum.divide(BigDecimal.valueOf(total), 1, RoundingMode.HALF_UP);
        return new Ratings(total, mean, distribution);
    }

    private record Bucket(int lowerBound, long total, BigDecimal score) {}
}
