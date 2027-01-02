package com.vodplatform.common.support;

import java.sql.Timestamp;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

public final class EpisodeFixtures {
    private EpisodeFixtures() {
    }

    /**
     * The title's ordinal-1 episode. An ID that is not a title (an episode ID, or the random ID of a
     * missing-resource case) is returned unchanged.
     */
    public static UUID episode(JdbcTemplate jdbc, UUID title) {
        return jdbc.query("select id from episodes where title_id = ? and ordinal = 1",
                (row, index) -> row.getObject(1, UUID.class), title).stream().findFirst().orElse(title);
    }

    public static UUID addFilmEpisode(JdbcTemplate jdbc, UUID title) {
        UUID episode = UUID.randomUUID();
        insertEpisode(jdbc, episode, title, 1, "1", "PUBLISHED", null);
        return episode;
    }

    public static void insertEpisode(JdbcTemplate jdbc, UUID id, UUID title, int ordinal, String displayLabel,
            String status, Timestamp at) {
        jdbc.update("""
                insert into episodes (id, title_id, ordinal, display_label, status, created_at, updated_at)
                values (?, ?, ?, ?, ?, coalesce(?, now()), coalesce(?, now()))
                """, id, title, ordinal, displayLabel, status, at, at);
    }

    public static void removeTitle(JdbcTemplate jdbc, UUID title) {
        jdbc.queryForList("select id from episodes where title_id=?", UUID.class, title)
                .forEach(episode -> DatabaseFixtures.removeAssets(jdbc, episode));
        for (String table : List.of("playback_progress", "watch_history")) {
            jdbc.update("delete from " + table + " where episode_id in (select id from episodes where title_id=?)",
                    title);
        }
        jdbc.update("""
                delete from subtitle_rights_roots where episode_id in (select id from episodes where title_id=?)
                """, title);
        // Remove both sides of the episode/active-asset foreign keys in the same statement.
        jdbc.update("""
                with removed as (
                    delete from video_assets where episode_id in (select id from episodes where title_id=?)
                )
                delete from episodes where title_id=?
                """, title, title);
        jdbc.update("delete from titles where id=?", title);
    }
}
