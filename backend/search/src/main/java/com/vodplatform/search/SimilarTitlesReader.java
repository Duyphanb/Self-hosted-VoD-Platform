package com.vodplatform.search;

import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.SimilarTitlesResponse.Reasons;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class SimilarTitlesReader {
    // For equal intersections, Jaccard decreases strictly with the candidate's genre count:
    // the subject count and intersection are constant. This avoids division and rounding.
    private static final String ORDER = """
            shared_genres DESC, genre_count, shared_people DESC, created_at DESC, id
            """;

    // ADR-015 D11: all genre and credit assignments are local until ME-1 adds provenance.
    // Keep spaces around the array slice colon so Spring does not bind ":2" as a named parameter.
    private static final String SELECT = """
            WITH subject AS (
                SELECT t.id, f.id AS franchise_id
                FROM titles t
                LEFT JOIN franchises f ON f.id = t.franchise_id AND f.status IN (:statuses)
                WHERE t.id = :subject AND t.status IN (:statuses)
            ),
            genre_matches AS (
                SELECT t.id, t.created_at, f.id AS franchise_id, count(*) AS genre_count,
                       count(shared.id) AS shared_genres,
                       (array_agg(shared.name ORDER BY shared.slug)
                           FILTER (WHERE shared.id IS NOT NULL))[1 : 2] AS genres
                FROM subject s
                JOIN titles t ON t.id <> s.id AND t.status IN (:statuses)
                LEFT JOIN franchises f ON f.id = t.franchise_id AND f.status IN (:statuses)
                JOIN title_genres link ON link.title_id = t.id
                LEFT JOIN title_genres own ON own.title_id = s.id AND own.genre_id = link.genre_id
                LEFT JOIN genres shared ON shared.id = own.genre_id
                WHERE (s.franchise_id IS NULL OR f.id IS DISTINCT FROM s.franchise_id)
                  AND EXISTS (
                      SELECT 1 FROM episodes e JOIN current_episode_assets a ON a.episode_id = e.id
                      WHERE e.title_id = t.id AND e.status IN (:statuses)
                  )
                GROUP BY t.id, f.id
                HAVING count(shared.id) > 0
            ),
            shared_credits AS (
                SELECT DISTINCT credit.title_id, credit.person_id
                FROM title_credits credit
                JOIN title_credits own ON own.person_id = credit.person_id AND own.title_id = :subject
                JOIN genre_matches candidate ON candidate.id = credit.title_id
                WHERE credit.credit_role IN ('ACTOR', 'DIRECTOR') AND own.credit_role IN ('ACTOR', 'DIRECTOR')
            ),
            matches AS (
                SELECT candidate.*, coalesce(credits.shared_people, 0) AS shared_people, credits.people
                FROM genre_matches candidate
                LEFT JOIN (
                    SELECT title_id, count(*) AS shared_people,
                           (array_agg(DISTINCT person.name ORDER BY person.name))[1 : 2] AS people
                    FROM shared_credits JOIN people person ON person.id = shared_credits.person_id
                    GROUP BY title_id
                ) credits ON credits.title_id = candidate.id
            ),
            ranked AS (
                SELECT matches.*, row_number() OVER (
                    PARTITION BY franchise_id, CASE WHEN franchise_id IS NULL THEN id END
                    ORDER BY %s
                ) AS part_rank
                FROM matches
            )
            SELECT ranked.id, ranked.genres, ranked.people
            FROM subject LEFT JOIN ranked ON ranked.part_rank = 1
            ORDER BY %s
            LIMIT :size
            """.formatted(ORDER, ORDER);

    private final JdbcClient jdbc;

    public SimilarTitlesReader(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    record Match(UUID id, Reasons reasons) {
    }

    List<Match> find(UUID subject, int size, MovieVisibility visibility) {
        return jdbc.sql(SELECT)
                .param("subject", subject)
                .param("statuses", visibility.statuses().stream().map(Enum::name).toList())
                .param("size", size)
                .query(SimilarTitlesReader::matches);
    }

    private static List<Match> matches(ResultSet rows) throws SQLException {
        // The outer join emits one null candidate for a visible subject with no matches.
        if (!rows.next()) {
            throw new MovieNotFoundException();
        }
        List<Match> matches = new ArrayList<>();
        do {
            UUID id = rows.getObject("id", UUID.class);
            if (id != null) {
                matches.add(new Match(id, new Reasons(names(rows, "genres"), names(rows, "people"))));
            }
        } while (rows.next());
        return matches;
    }

    private static List<String> names(ResultSet row, String column) throws SQLException {
        var array = row.getArray(column);
        return array == null ? List.of() : List.of((String[]) array.getArray());
    }
}
