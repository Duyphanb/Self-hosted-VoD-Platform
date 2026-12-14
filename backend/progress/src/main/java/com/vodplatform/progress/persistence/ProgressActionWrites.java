
package com.vodplatform.progress.persistence;

import com.vodplatform.catalog.service.MovieVisibility;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** Called by progress under the caller's exclusive generation lock. */
@Repository
public class ProgressActionWrites {
    private static final String TITLE_EPISODES = "episode_id IN (SELECT id FROM episodes WHERE title_id = :id)";
    private final JdbcClient jdbc;

    public ProgressActionWrites(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public boolean clearCompletion(UUID userId, UUID episodeId) {
        int progress = jdbc.sql("""
                DELETE FROM playback_progress WHERE user_id = :user AND episode_id = :id AND finished
                """).param("user", userId).param("id", episodeId).update();
        int history = jdbc.sql("""
                UPDATE watch_history SET completed_at = NULL
                WHERE user_id = :user AND episode_id = :id AND completed_at IS NOT NULL
                """).param("user", userId).param("id", episodeId).update();
        return progress + history > 0;
    }

    public boolean deleteEpisode(UUID userId, UUID episodeId) {
        int progress = jdbc.sql("DELETE FROM playback_progress WHERE user_id = :user AND episode_id = :id")
                .param("user", userId).param("id", episodeId).update();
        int history = jdbc.sql("DELETE FROM watch_history WHERE user_id = :user AND episode_id = :id")
                .param("user", userId).param("id", episodeId).update();
        return progress + history > 0;
    }

    public boolean restartTitle(UUID userId, UUID titleId) {
        return deleteTitleProgress(userId, titleId) > 0;
    }

    public boolean deleteTitle(UUID userId, UUID titleId) {
        int progress = deleteTitleProgress(userId, titleId);
        int history = jdbc.sql("DELETE FROM watch_history WHERE user_id = :user AND " + TITLE_EPISODES)
                .param("user", userId).param("id", titleId).update();
        int hidden = jdbc.sql("DELETE FROM continue_watching_hidden WHERE user_id = :user AND title_id = :id")
                .param("user", userId).param("id", titleId).update();
        return progress + history + hidden > 0;
    }

    private int deleteTitleProgress(UUID userId, UUID titleId) {
        return jdbc.sql("DELETE FROM playback_progress WHERE user_id = :user AND " + TITLE_EPISODES)
                .param("user", userId).param("id", titleId).update();
    }

    public boolean deleteAll(UUID userId) {
        int progress = jdbc.sql("DELETE FROM playback_progress WHERE user_id = :user").param("user", userId).update();
        int history = jdbc.sql("DELETE FROM watch_history WHERE user_id = :user").param("user", userId).update();
        int hidden = jdbc.sql("DELETE FROM continue_watching_hidden WHERE user_id = :user")
                .param("user", userId).update();
        return progress + history + hidden > 0;
    }

    public boolean hideTitle(UUID userId, UUID titleId, Instant now) {
        List<String> statuses = MovieVisibility.PUBLISHED_ONLY.statuses().stream().map(Enum::name).toList();
        return jdbc.sql("""
                INSERT INTO continue_watching_hidden (user_id, title_id, hidden_at)
                VALUES (:user, :id, :now)
                ON CONFLICT (user_id, title_id) DO UPDATE SET hidden_at = EXCLUDED.hidden_at
                WHERE EXISTS (
                    SELECT 1 FROM playback_progress progress
                    JOIN episodes episode ON episode.id = progress.episode_id
                    WHERE progress.user_id = :user AND episode.title_id = :id AND episode.status IN (:statuses)
                      AND progress.last_played_at > continue_watching_hidden.hidden_at
                )
                """).param("user", userId).param("id", titleId).param("now", Timestamp.from(now))
                .param("statuses", statuses).update() > 0;
    }
}
