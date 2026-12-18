package com.vodplatform.search;

import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.RecommendationResponse.Kind;
import com.vodplatform.search.RecommendationResponse.Reason;
import com.vodplatform.search.RecommendationResponse.Seed;
import com.vodplatform.search.SimilarTitlesResponse.Reasons;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class RecommendationReader {
    // Apply visibility before choosing either signal. A seed need not itself be playable.
    private static final String SELECT = """
            WITH rated AS (
                SELECT r.title_id, 'RATED' AS reason
                FROM ratings r JOIN titles t ON t.id = r.title_id
                WHERE r.user_id = :viewer AND r.rating >= 8.0 AND t.status IN (:statuses)
                ORDER BY r.updated_at DESC, r.title_id
                LIMIT 1
            ),
            watched AS (
                SELECT e.title_id, 'WATCHED' AS reason
                FROM watch_history h
                JOIN episodes e ON e.id = h.episode_id
                JOIN titles t ON t.id = e.title_id
                WHERE NOT EXISTS (SELECT 1 FROM rated)
                  AND h.user_id = :viewer AND h.completed_at IS NOT NULL
                  AND e.status IN (:statuses) AND t.status IN (:statuses)
                  AND NOT EXISTS (
                      SELECT 1 FROM ratings r
                      WHERE r.user_id = :viewer AND r.title_id = t.id AND r.rating <= 6.0
                  )
                GROUP BY e.title_id
                ORDER BY max(h.completed_at) DESC, e.title_id
                LIMIT 1
            ),
            subject AS (
                SELECT t.id, t.title, signal.reason, f.id AS franchise_id, t.franchise_order
                FROM (SELECT * FROM rated UNION ALL SELECT * FROM watched) signal
                JOIN titles t ON t.id = signal.title_id
                LEFT JOIN franchises f ON f.id = t.franchise_id AND f.status IN (:statuses)
            ),
            excluded AS (
                SELECT title_id FROM ratings WHERE user_id = :viewer
                UNION ALL
                SELECT title_id FROM library_entries WHERE user_id = :viewer AND status = 'DROPPED'
                UNION ALL
                SELECT e.title_id FROM playback_progress p JOIN episodes e ON e.id = p.episode_id
                WHERE p.user_id = :viewer
            ),
            playable AS (
                %s
                AND NOT EXISTS (SELECT 1 FROM excluded x WHERE x.title_id = t.id)
            ),
            next_part AS (
                SELECT p.id
                FROM subject s
                JOIN playable p ON p.visible_franchise = s.franchise_id
                WHERE (p.franchise_order, p.id) > (s.franchise_order, s.id)
                  AND coalesce(p.franchise_role, 'MAIN') = 'MAIN'
                  AND EXISTS (
                      SELECT 1 FROM watch_history h
                      WHERE h.user_id = :viewer AND h.completed_at IS NOT NULL
                        AND h.episode_id = (
                            SELECT e.id FROM episodes e
                            WHERE e.title_id = s.id AND e.status IN (:statuses)
                            ORDER BY e.ordinal DESC LIMIT 1
                        )
                  )
                ORDER BY p.franchise_order, p.id
                LIMIT 1
            ),
            %s,
            items AS (
                SELECT id, 0 AS position, NULL AS genres, NULL AS people FROM next_part
                UNION ALL
                SELECT id, row_number() OVER (ORDER BY %s), genres, people FROM ranked WHERE part_rank = 1
            )
            SELECT s.id AS seed, s.title, s.reason, i.*
            FROM subject s CROSS JOIN items i
            ORDER BY i.position
            LIMIT 12
            """.formatted(SimilarTitlesSql.PLAYABLE, SimilarTitlesSql.RANKING, SimilarTitlesSql.ORDER);

    private final JdbcClient jdbc;

    public RecommendationReader(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    record Candidate(UUID id, Kind kind, Reasons reasons) {
    }

    record Selection(Seed seed, List<Candidate> candidates) {
    }

    Selection select(UUID viewer, MovieVisibility visibility) {
        return jdbc.sql(SELECT)
                .param("viewer", viewer)
                .param("statuses", visibility.statuses().stream().map(Enum::name).toList())
                .query(rows -> {
                    if (!rows.next()) {
                        return new Selection(null, List.of());
                    }
                    var seed = new Seed(rows.getObject("seed", UUID.class), rows.getString("title"),
                            Reason.valueOf(rows.getString("reason")));
                    var candidates = new ArrayList<Candidate>();
                    do {
                        var kind = rows.getInt("position") == 0 ? Kind.NEXT_PART : Kind.SIMILAR;
                        candidates.add(new Candidate(rows.getObject("id", UUID.class), kind,
                                SimilarTitlesReader.reasons(rows)));
                    } while (rows.next());
                    return new Selection(seed, candidates);
                });
    }
}
