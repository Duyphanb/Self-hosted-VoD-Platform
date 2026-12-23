package com.vodplatform.search;

import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.HomeAvailabilityResponse.Episode;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class HomeAvailabilityReader {
    private static final String ADDED = """
            SELECT t.id FROM titles t
            WHERE t.status IN (:statuses) AND t.first_playable_at IS NOT NULL
              AND EXISTS (
                  SELECT 1 FROM episodes e JOIN released_episode_assets a ON a.episode_id = e.id
                  WHERE e.title_id = t.id AND e.status IN (:statuses)
              )
            ORDER BY CASE WHEN t.first_playable_source = 'LIVE' THEN t.first_playable_at END DESC NULLS LAST,
                     t.id
            LIMIT :size
            """;

    // A group has one persisted timestamp. Rank only surviving groups, then limit titles, not labels.
    private static final String EPISODES = """
            WITH eligible AS (
                SELECT e.title_id, e.id, e.ordinal, e.display_label, e.first_playable_at, e.first_playable_group_id
                FROM episodes e
                JOIN titles t ON t.id = e.title_id
                JOIN released_episode_assets a ON a.episode_id = e.id
                WHERE t.status IN (:statuses) AND t.content_type <> 'MOVIE'
                  AND e.status IN (:statuses) AND e.first_playable_kind = 'UPDATE'
            ), newest AS (
                SELECT DISTINCT ON (title_id) title_id, first_playable_at, first_playable_group_id
                FROM eligible
                ORDER BY title_id, first_playable_at DESC, first_playable_group_id
            ), cards AS (
                SELECT * FROM newest ORDER BY first_playable_at DESC, title_id LIMIT :size
            ), labels AS (
                SELECT c.title_id, c.first_playable_at, e.id, coalesce(e.display_label, e.ordinal::text) AS label,
                       count(*) OVER (PARTITION BY c.title_id) AS total,
                       row_number() OVER (PARTITION BY c.title_id ORDER BY e.ordinal DESC, e.id) AS position
                FROM cards c JOIN eligible e USING (title_id, first_playable_group_id)
            )
            SELECT * FROM labels WHERE position <= 3 ORDER BY first_playable_at DESC, title_id, position
            """;

    private final JdbcClient jdbc;

    public HomeAvailabilityReader(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    record Card(UUID id, List<Episode> episodes, int remaining) {
    }

    List<Card> select(String tab, int size, MovieVisibility visibility) {
        var statuses = visibility.statuses().stream().map(Enum::name).toList();
        if ("added".equals(tab)) {
            return jdbc.sql(ADDED).param("statuses", statuses).param("size", size)
                    .query((row, index) -> new Card(row.getObject("id", UUID.class), List.of(), 0)).list();
        }
        return jdbc.sql(EPISODES).param("statuses", statuses).param("size", size).query(rows -> {
            var cards = new ArrayList<Card>();
            while (rows.next()) {
                if (rows.getInt("position") == 1) {
                    cards.add(new Card(rows.getObject("title_id", UUID.class), new ArrayList<>(),
                            Math.max(0, rows.getInt("total") - 3)));
                }
                cards.getLast().episodes().add(new Episode(rows.getObject("id", UUID.class), rows.getString("label")));
            }
            return cards;
        });
    }
}
