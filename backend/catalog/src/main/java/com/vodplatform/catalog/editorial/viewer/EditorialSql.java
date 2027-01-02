package com.vodplatform.catalog.editorial.viewer;

/**
 * One statement snapshot per ADR-021 projection. All filters are fixed SQL, never request data.
 * A series can contribute a shell. A movie must have an approved current release (ADR-019).
 */
final class EditorialSql {
    private EditorialSql() {}

    // The release view checks current winner, review and payload integrity. Before autovacuum computes
    // statistics PostgreSQL may otherwise repeat the entire view for every candidate episode.
    private static final String ELIGIBLE = """
            , released AS MATERIALIZED (
                SELECT episode_id, asset_id FROM released_episode_assets
            )
            , counts AS MATERIALIZED (
                SELECT e.title_id, count(*) AS episodes, count(a.asset_id) AS playable
                FROM episodes e LEFT JOIN released a ON a.episode_id = e.id
                WHERE e.status IN (:visible) AND e.title_id IN (SELECT title_id FROM candidates)
                GROUP BY e.title_id
            ), eligible AS (
                SELECT m.*, coalesce(n.episodes, 0) AS episodes, coalesce(n.playable, 0) AS playable
                FROM candidates m LEFT JOIN counts n USING (title_id)
                WHERE m.content_type <> 'MOVIE' OR n.playable > 0
            )
            """;

    // A chip subject or Hero slot touches few titles. Pass both keys to the central release view so
    // PostgreSQL can seek directly to that episode's winner and its latest review and integrity rows.
    private static final String RELEASE_FOR_EPISODE = """
            LEFT JOIN LATERAL (
                SELECT asset_id, duration_seconds FROM released_episode_assets
                WHERE episode_id = e.id AND asset_id = (
                    SELECT asset_id FROM current_episode_assets WHERE episode_id = e.id
                )
                LIMIT 1
            ) a ON true
            """;

    private static String ranked(String scope) {
        return """
                WITH candidates AS (
                    SELECT m.collection_id, m.title_id, m.position, t.content_type
                    FROM editorial_members m
                    JOIN editorial_collections c ON c.id = m.collection_id AND c.status = 'PUBLISHED'
                    JOIN titles t ON t.id = m.title_id AND t.status IN (:visible)
                    WHERE %s
                )
                """.formatted(scope) + ELIGIBLE + """
                , ranked AS (
                    SELECT eligible.*, row_number() OVER (PARTITION BY collection_id ORDER BY position) AS rank,
                           count(*) OVER (PARTITION BY collection_id) AS visible_count
                    FROM eligible
                )
                """;
    }

    // Limit variant projection to owners in the final page (including the four cover slots on Detail).
    private static String artwork(String kind) {
        return """
                , art AS MATERIALIZED (
                    SELECT owners.title_id AS owner_id, image.*
                    FROM (SELECT DISTINCT title_id FROM picked) owners
                    CROSS JOIN LATERAL (
                        SELECT version, jsonb_agg(jsonb_build_object(
                            'id', variant, 'width', width, 'height', height, 'byteLength', byte_length,
                            'path', '/titles/' || owner_id || '/images/' || kind || '/' || version || '/' || variant
                        ) ORDER BY width) AS variants
                        FROM viewer_image_variants
                        WHERE kind = '%s' AND owner_id = owners.title_id
                        GROUP BY version
                    ) image
                )
                """.formatted(kind);
    }

    static final String DIRECTORY = ranked("true") + """
            , parents AS (
                SELECT c.id, c.name, r.visible_count
                FROM ranked r JOIN editorial_collections c ON c.id = r.collection_id
                WHERE r.rank = 1
            ), page AS (
                SELECT * FROM parents ORDER BY name COLLATE "C", id LIMIT :size OFFSET :offset
            ), picked AS (
                SELECT p.*, r.title_id, r.rank FROM page p
                JOIN ranked r ON r.collection_id = p.id AND r.rank <= 4
            )
            """ + artwork("poster") + """
            SELECT total, p.id, p.name, p.visible_count, p.rank, art.version, art.variants
            FROM (SELECT count(*) AS total FROM parents) totals
            LEFT JOIN picked p ON true LEFT JOIN art ON art.owner_id = p.title_id
            ORDER BY p.name COLLATE "C", p.id, p.rank
            """;

    // Subject visibility is independent of membership. A visible title with no chips has a normal empty page.
    static final String CHIPS = """
            WITH eligible AS (
                SELECT t.id AS title_id FROM titles t
                WHERE t.id = :id AND t.status IN (:visible)
                  AND (t.content_type <> 'MOVIE' OR EXISTS (
                      SELECT FROM episodes e
            """ + RELEASE_FOR_EPISODE + """
                      WHERE e.title_id = :id AND e.status IN (:visible) AND a.asset_id IS NOT NULL
                  ))
            ), chips AS (
                SELECT c.id, c.name
                FROM eligible JOIN editorial_members m USING (title_id)
                JOIN editorial_collections c ON c.id = m.collection_id AND c.status = 'PUBLISHED'
            ), page AS (
                SELECT * FROM chips ORDER BY name COLLATE "C", id LIMIT :size OFFSET :offset
            )
            SELECT total, p.id, p.name
            FROM eligible CROSS JOIN (SELECT count(*) AS total FROM chips) totals LEFT JOIN page p ON true
            ORDER BY p.name COLLATE "C", p.id
            """;

    // Match TitleSummary: a hidden franchise cannot leak a reference or hide its parts. Only consult
    // newest upload status for a non-playable card, never for members outside the bounded projection.
    private static final String CARDS = artwork("poster") + """
            SELECT c.id, c.name, c.description AS collection_description, p.visible_count, p.rank,
                   t.id AS title_id, t.title, t.slug, t.description, t.release_year, t.status, t.content_type,
                   t.part_label, f.id AS franchise_id, f.name AS franchise_name, t.franchise_order,
                   p.episodes, p.playable, art.version, art.variants,
                   ARRAY(SELECT g.name FROM title_genres tg JOIN genres g ON g.id = tg.genre_id
                         WHERE tg.title_id = t.id ORDER BY g.slug) AS genres,
                   CASE WHEN p.playable = 0 THEN EXISTS (
                       SELECT FROM episodes e WHERE e.title_id = t.id AND e.status IN (:visible)
                         AND (SELECT v.status FROM video_assets v WHERE v.episode_id = e.id
                              ORDER BY v.created_at DESC, v.id DESC LIMIT 1) IN ('UPLOADED', 'QUEUED', 'PROCESSING')
                   ) ELSE false END AS processing
            FROM picked p
            JOIN editorial_collections c ON c.id = p.collection_id
            JOIN titles t ON t.id = p.title_id
            LEFT JOIN franchises f ON f.id = t.franchise_id AND f.status IN (:visible)
            LEFT JOIN art ON art.owner_id = p.title_id
            """;

    static final String DETAIL = ranked("m.collection_id = :id") + """
            , picked AS (
                SELECT * FROM ranked WHERE rank <= 4 OR (rank > :offset AND rank <= :offset + :size)
            )
            """ + CARDS + " ORDER BY p.rank";

    static final String PINS = ranked("m.collection_id IN (SELECT collection_id FROM editorial_pins)") + """
            , picked AS (
                SELECT r.*, pin.position AS pin FROM ranked r JOIN editorial_pins pin USING (collection_id)
                WHERE r.visible_count >= 4 AND r.rank <= 12
            )
            """ + CARDS + " ORDER BY p.pin, p.rank";

    // Compute the physical successor before filtering, then expose only a playable target. A successor
    // missing from the visible set is a blocker, not a finale or permission to skip to a later episode.
    static final String HERO = """
            WITH physical AS (
                SELECT h.position, e.*
                FROM editorial_hero h
                JOIN titles t ON t.id = h.title_id AND t.status IN (:visible)
                CROSS JOIN LATERAL (
                    SELECT title_id, id, ordinal, status, lead(id) OVER (ORDER BY ordinal) AS successor
                    FROM episodes WHERE title_id = h.title_id
                ) e
            ), visible AS (
                SELECT e.*, a.asset_id IS NOT NULL AS playable, a.duration_seconds, p.current_seconds,
                       p.finished IS TRUE AS finished, p.last_played_at
                FROM physical e
            """ + RELEASE_FOR_EPISODE + """
                LEFT JOIN effective_playback_progress p ON p.episode_id = e.id AND p.user_id = :viewer
                WHERE e.status IN (:visible)
            ), anchors AS (
                SELECT DISTINCT ON (title_id) * FROM visible WHERE last_played_at IS NOT NULL
                ORDER BY title_id, last_played_at DESC, id DESC
            ), starts AS (
                SELECT DISTINCT ON (title_id) title_id, id, bool_and(finished) OVER (PARTITION BY title_id) AS complete
                FROM visible WHERE playable ORDER BY title_id, ordinal
            ), choices AS (
                SELECT s.title_id, CASE
                    WHEN a.playable IS NOT TRUE THEN s.id
                    WHEN a.finished AND n.playable AND NOT n.finished THEN n.id
                    WHEN a.finished AND s.complete AND (a.successor IS NULL OR n.playable) THEN s.id
                    ELSE a.id END AS episode_id
                FROM starts s LEFT JOIN anchors a USING (title_id)
                LEFT JOIN visible n ON n.id = a.successor
            ), picked AS (
                SELECT c.title_id, v.position, c.episode_id,
                       CASE WHEN v.finished THEN 'REPLAY'
                            WHEN v.current_seconds > 0
                             AND (v.duration_seconds IS NULL OR v.current_seconds < v.duration_seconds)
                            THEN 'RESUME' ELSE 'WATCH' END AS action
                FROM choices c JOIN visible v ON v.id = c.episode_id AND v.playable
            )
            """ + artwork("backdrop") + """
            SELECT p.title_id, t.title, p.episode_id, p.action, art.version, art.variants
            FROM picked p JOIN titles t ON t.id = p.title_id
            LEFT JOIN art ON art.owner_id = p.title_id
            ORDER BY p.position
            """;
}
