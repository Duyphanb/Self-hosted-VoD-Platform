package com.vodplatform.library;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class PersonalRatings {
    private static final MovieVisibility VISIBLE = MovieVisibility.PUBLISHED_ONLY;
    private static final String VISIBLE_RATINGS = """
            FROM ratings r JOIN titles t ON t.id = r.title_id
            WHERE r.user_id = :user AND t.status = 'PUBLISHED'
            """;
    private final JdbcClient jdbc;
    private final MovieService titles;
    private final Clock clock;

    public PersonalRatings(JdbcClient jdbc, MovieService titles, Clock clock) {
        this.jdbc = jdbc;
        this.titles = titles;
        this.clock = clock;
    }

    public record Score(UUID titleId, BigDecimal rating, Instant ratedAt) {}
    public record RatedTitle(MovieSummaryResponse title, BigDecimal rating, Instant ratedAt) {}
    public record RatingsPage(List<RatedTitle> items, PageMeta page) {}

    @Transactional
    public Score put(UUID user, UUID title, BigDecimal value) {
        if (value == null || value.compareTo(BigDecimal.ONE) < 0 || value.compareTo(BigDecimal.TEN) > 0
                || value.stripTrailingZeros().scale() > 1) {
            throw LibraryStatus.invalid("rating");
        }
        titles.requireVisible(title, VISIBLE);
        jdbc.sql("""
                INSERT INTO ratings (id, user_id, title_id, rating, created_at, updated_at)
                VALUES (:id, :user, :title, :rating, :now, :now)
                ON CONFLICT (user_id, title_id) DO UPDATE
                SET rating = EXCLUDED.rating, updated_at = EXCLUDED.updated_at
                WHERE ratings.rating <> EXCLUDED.rating
                """).param("id", UUID.randomUUID()).param("user", user).param("title", title)
                .param("rating", value.setScale(1)).param("now", Timestamp.from(clock.instant())).update();
        return jdbc.sql("""
                SELECT title_id, rating, updated_at AS rated_at FROM ratings
                WHERE user_id = :user AND title_id = :title
                """)
                .param("user", user).param("title", title).query(PersonalRatings::score).single();
    }

    private static Score score(java.sql.ResultSet row, int index) throws java.sql.SQLException {
        return new Score(row.getObject("title_id", UUID.class), row.getBigDecimal("rating"),
                row.getTimestamp("rated_at").toInstant());
    }

    @Transactional
    public void delete(UUID user, UUID title) {
        titles.requireVisible(title, VISIBLE);
        jdbc.sql("DELETE FROM ratings WHERE user_id = :user AND title_id = :title")
                .param("user", user).param("title", title).update();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public RatingsPage list(UUID user, String sort, int page, int size) {
        String order = switch (sort) {
            case "recent" -> "r.updated_at DESC, r.title_id DESC";
            case "rating_asc" -> "r.rating ASC, r.title_id ASC";
            case "rating_desc" -> "r.rating DESC, r.title_id DESC";
            default -> throw LibraryStatus.invalid("sort");
        };
        long total = jdbc.sql("SELECT count(*) " + VISIBLE_RATINGS).param("user", user).query(Long.class).single();
        var rows = jdbc.sql("SELECT r.title_id, r.rating, r.updated_at AS rated_at " + VISIBLE_RATINGS
                + " ORDER BY " + order + " LIMIT :size OFFSET :offset")
                .param("user", user).param("size", size).param("offset", page * size)
                .query(PersonalRatings::score).list();
        var summaries = titles.summaries(rows.stream().map(Score::titleId).toList(), VISIBLE).stream()
                .collect(Collectors.toMap(title -> title.id(), MovieSummaryResponse::of));
        var items = rows.stream().map(row -> new RatedTitle(summaries.get(row.titleId()), row.rating(),
                row.ratedAt())).toList();
        return new RatingsPage(items, new PageMeta(page, size, total, Math.toIntExact(Math.ceilDiv(total, size))));
    }
}
