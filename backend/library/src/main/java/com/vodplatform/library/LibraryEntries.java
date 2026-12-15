
package com.vodplatform.library;

import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.catalog.service.TitleLibraryState;
import com.vodplatform.progress.service.AcceptedProgressSave;
import com.vodplatform.progress.service.ProgressGenerations;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class LibraryEntries implements AcceptedProgressSave, TitleLibraryState {
    private final JdbcClient jdbc;
    private final MovieService titles;
    private final ProgressGenerations generations;
    private final Clock clock;

    public LibraryEntries(JdbcClient jdbc, MovieService titles, ProgressGenerations generations, Clock clock) {
        this.jdbc = jdbc;
        this.titles = titles;
        this.generations = generations;
        this.clock = clock;
    }

    public record Entry(UUID titleId, LibraryStatus status, Instant addedAt, Instant statusUpdatedAt) {
    }

    @Transactional
    public Entry put(UUID user, UUID title, LibraryStatus status) {
        titles.requireVisible(title, MovieVisibility.PUBLISHED_ONLY);
        if (status == LibraryStatus.PLANNING) generations.lockForAction(user);
        int changed = forEntry("""
                INSERT INTO library_entries (user_id, title_id, status, created_at, updated_at)
                VALUES (:user, :title, :status, :now, :now)
                ON CONFLICT (user_id, title_id) DO UPDATE SET status = EXCLUDED.status, updated_at = EXCLUDED.updated_at
                WHERE library_entries.status <> EXCLUDED.status
                """, user, title).param("status", status.name()).param("now", Timestamp.from(clock.instant())).update();
        if (status == LibraryStatus.PLANNING && changed > 0) generations.advance(user);
        // The upsert locks the entry through the response read, even when the status was unchanged.
        return forEntry("""
                SELECT title_id, status, created_at, updated_at FROM library_entries
                WHERE user_id = :user AND title_id = :title
                """, user, title).query((row, index) -> new Entry(row.getObject("title_id", UUID.class),
                LibraryStatus.valueOf(row.getString("status")), row.getTimestamp("created_at").toInstant(),
                row.getTimestamp("updated_at").toInstant())).single();
    }

    @Transactional
    public void delete(UUID user, UUID title) {
        titles.requireVisible(title, MovieVisibility.PUBLISHED_ONLY);
        forEntry("DELETE FROM library_entries WHERE user_id = :user AND title_id = :title", user, title).update();
    }

    @Override
    public State find(UUID user, UUID title) {
        return forEntry("""
                SELECT (SELECT status FROM library_entries WHERE user_id = :user AND title_id = :title) AS status,
                       (SELECT rating FROM ratings WHERE user_id = :user AND title_id = :title) AS rating
                """, user, title).query((row, index) -> new State(row.getString("status"),
                row.getBigDecimal("rating"))).single();
    }

    @Override
    public void afterSave(UUID user, UUID title, Instant savedAt) {
        forEntry("""
                UPDATE library_entries SET status = 'WATCHING', updated_at = :now
                WHERE user_id = :user AND title_id = :title AND status = 'PLANNING'
                """, user, title).param("now", Timestamp.from(savedAt)).update();
    }

    private JdbcClient.StatementSpec forEntry(String sql, UUID user, UUID title) {
        return jdbc.sql(sql).param("user", user).param("title", title);
    }
}
