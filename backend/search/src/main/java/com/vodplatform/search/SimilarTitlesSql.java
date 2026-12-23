package com.vodplatform.search;

/** Shared D12 selection. Each caller supplies a single visible subject and a playable candidate pool. */
final class SimilarTitlesSql {
    private SimilarTitlesSql() {
    }

    // For equal intersections, Jaccard decreases strictly with the candidate's genre count:
    // the subject count and intersection are constant. This avoids division and rounding.
    static final String ORDER = """
            shared_genres DESC, genre_count, shared_people DESC, created_at DESC, id
            """;

    // ADR-015 D11: all genre and credit assignments are local until ME-1 adds provenance.
    // Keep spaces around the array slice colon so Spring does not bind ":2" as a named parameter.
    static final String PLAYABLE = """
            SELECT t.id, t.created_at, f.id AS visible_franchise, t.franchise_order, t.franchise_role
            FROM titles t
            LEFT JOIN franchises f ON f.id = t.franchise_id AND f.status IN (:statuses)
            WHERE t.status IN (:statuses)
              AND EXISTS (
                  SELECT 1 FROM episodes e JOIN released_episode_assets a ON a.episode_id = e.id
                  WHERE e.title_id = t.id AND e.status IN (:statuses)
              )
            """;

    static final String RANKING = """
            genre_matches AS (
                SELECT t.id, t.created_at, t.visible_franchise AS franchise_id, count(*) AS genre_count,
                       count(shared.id) AS shared_genres,
                       (array_agg(shared.name ORDER BY shared.slug)
                           FILTER (WHERE shared.id IS NOT NULL))[1 : 2] AS genres
                FROM subject s
                JOIN playable t ON t.id <> s.id
                JOIN title_genres link ON link.title_id = t.id
                LEFT JOIN title_genres own ON own.title_id = s.id AND own.genre_id = link.genre_id
                LEFT JOIN genres shared ON shared.id = own.genre_id
                WHERE (s.franchise_id IS NULL OR t.visible_franchise IS DISTINCT FROM s.franchise_id)
                GROUP BY t.id, t.created_at, t.visible_franchise
                HAVING count(shared.id) > 0
            ),
            shared_credits AS (
                SELECT DISTINCT credit.title_id, credit.person_id
                FROM title_credits credit
                JOIN title_credits own ON own.person_id = credit.person_id
                JOIN subject s ON s.id = own.title_id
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
            """.formatted(ORDER);
}
