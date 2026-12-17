package com.vodplatform.search;

import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.service.BrowseQuery;
import com.vodplatform.catalog.service.MovieVisibility;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class TitleSearchReader {
    static final float TYPO_THRESHOLD = 0.42f;
    private static final String ELIGIBLE = """
            WITH eligible AS %s (
                SELECT titles.id, titles.title, titles.content_type, titles.part_label, titles.release_year,
                       franchises.id AS franchise_id, franchises.name AS franchise_name,
                       coalesce(franchises.name, titles.title) AS group_name,
                       CASE WHEN franchises.id IS NOT NULL THEN titles.franchise_order END AS franchise_order%s
                %s
                LEFT JOIN franchises ON franchises.id = titles.franchise_id AND franchises.status IN (:visible)
                %s
            ),
            """;
    private static final String BEST_NAME = """
            best AS (
                SELECT DISTINCT ON (title_id) title_id, tier, score,
                       CASE WHEN source IN ('ALIAS', 'FRANCHISE_NAME') THEN name END AS matched_name
                FROM candidates
                ORDER BY title_id, tier, score DESC, (source = 'DISPLAY_TITLE') DESC, exact_key, alias_id
            ),
            """;
    private static final String SCORE_ORDER = """
            tier, score DESC, group_name COLLATE "vi-x-icu", franchise_order NULLS FIRST,
            title COLLATE "vi-x-icu", id
            """;
    private static final String PAGE = """
            page AS (
                SELECT t.* FROM matches t
                ORDER BY %s
                LIMIT :size OFFSET :offset
            ),
            totals AS (SELECT count(*) AS total FROM matches)
            SELECT totals.total, t.id AS title_id, t.matched_name
            FROM totals LEFT JOIN page t ON true
            ORDER BY %s
            """;

    private static final String NAME_CANDIDATES = """
                SELECT names.title_id, names.source, names.alias_id, names.exact_key, names.name,
                       CASE names.source WHEN 'DISPLAY_TITLE' THEN 1 ELSE 2 END AS tier,
                       1.0::double precision AS score
                FROM title_search_names names JOIN eligible ON eligible.id = names.title_id
                WHERE names.exact_key = :exact
                UNION ALL
                SELECT names.title_id, names.source, names.alias_id, names.exact_key, names.name,
                       CASE names.source WHEN 'DISPLAY_TITLE' THEN 3 ELSE 4 END,
                       1.0::double precision
                FROM title_search_names names JOIN eligible ON eligible.id = names.title_id
                WHERE names.folded_key = :folded OR names.compact_key = :compact
                UNION ALL
                SELECT names.title_id, names.source, names.alias_id, names.exact_key, names.name, 5,
                       char_length(:compact)::double precision / char_length(names.compact_key)
                FROM title_search_names names JOIN eligible ON eligible.id = names.title_id
                WHERE names.folded_key LIKE :foldedPrefix ESCAPE '!' OR names.compact_key LIKE :compactPrefix ESCAPE '!'
                UNION ALL
                SELECT names.title_id, names.source, names.alias_id, names.exact_key, names.name, 6,
                       char_length(:compact)::double precision / char_length(names.compact_key)
                FROM title_search_names names JOIN eligible ON eligible.id = names.title_id
                WHERE :substring AND names.folded_key LIKE :infix ESCAPE '!'
                UNION ALL
                SELECT eligible.id, names.source, NULL, names.exact_key, names.name, 7,
                       CASE WHEN names.exact_key = :exact OR names.folded_key = :folded OR names.compact_key = :compact
                            THEN 1.0::double precision
                            ELSE char_length(:compact)::double precision / nullif(char_length(names.compact_key), 0)
                       END
                FROM title_search_names names JOIN eligible ON eligible.franchise_id = names.franchise_id
                WHERE names.exact_key = :exact OR names.folded_key = :folded OR names.compact_key = :compact
                   OR names.folded_key LIKE :foldedPrefix ESCAPE '!' OR names.compact_key LIKE :compactPrefix ESCAPE '!'
                   OR (:substring AND names.folded_key LIKE :infix ESCAPE '!')
            """;

    private static final String STRICT = "candidates AS (\n" + NAME_CANDIDATES + """
                UNION ALL
                SELECT documents.title_id, NULL, NULL, NULL, NULL, 8,
                       ts_rank(documents.document, plainto_tsquery('pg_catalog.simple', :folded), 0)
                FROM title_search_documents documents JOIN eligible ON eligible.id = documents.title_id
                WHERE documents.document @@ plainto_tsquery('pg_catalog.simple', :folded)
            ),
            """;

    private static final String SUGGESTIONS = ELIGIBLE.formatted("NOT MATERIALIZED", "", "FROM titles",
            "WHERE titles.status IN (:visible)") + "candidates AS (\n" + NAME_CANDIDATES + "),\n"
            + BEST_NAME + """
            matches AS (
                SELECT best.*, eligible.id, eligible.title, eligible.group_name, eligible.franchise_order,
                       eligible.content_type, eligible.part_label, eligible.release_year, eligible.franchise_name
                FROM best JOIN eligible ON eligible.id = best.title_id
            )
            SELECT title_id, title, matched_name, content_type, part_label, release_year, franchise_name
            FROM matches
            ORDER BY %s
            LIMIT :size
            """.formatted(SCORE_ORDER);

    private static final String APPROXIMATE = """
            candidates AS (
                SELECT names.title_id, names.source, names.alias_id, names.exact_key, names.name, 9 AS tier,
                       public.similarity(names.folded_key, :folded) AS score
                FROM title_search_names names JOIN eligible ON eligible.id = names.title_id
                WHERE public.similarity(names.folded_key, :folded) >= :threshold
            ),
            """;

    static String statement(BrowseQuery filters, boolean approximate) {
        // Only relevance decides which eligible names make the fallback cut, even for a personal display order.
        String cap = approximate ? " ORDER BY " + SCORE_ORDER + " LIMIT 20" : "";
        String order = filters.order().isEmpty() ? SCORE_ORDER : filters.order();
        // Avoid repeating the caller joins (especially the playable aggregate) in each strict tier.
        String strategy = filters.params().containsKey("viewer") ? "MATERIALIZED" : "NOT MATERIALIZED";
        String eligible = ELIGIBLE.formatted(strategy,
                ", titles.first_playable_source, titles.first_playable_at, titles.rating", filters.from(), "");
        return eligible + (approximate ? APPROXIMATE : STRICT) + BEST_NAME + """
                matches AS (
                    SELECT eligible.id, best.tier, best.score, best.matched_name, eligible.title,
                           eligible.group_name, eligible.franchise_order, eligible.release_year,
                           eligible.first_playable_source, eligible.first_playable_at, eligible.rating
                    FROM best JOIN eligible ON eligible.id = best.title_id
                    %s
                ),
                """.formatted(cap) + PAGE.formatted(order, order);
    }

    private final NamedParameterJdbcTemplate jdbc;

    public TitleSearchReader(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    RankedPage find(SearchQuery query, BrowseQuery filters, int page, int size) {
        return select(statement(filters, false), parameters(query, page, size).addValues(filters.params()));
    }

    RankedPage findApproximate(SearchQuery query, BrowseQuery filters, int page, int size) {
        return select(statement(filters, true), parameters(query, page, size).addValues(filters.params())
                .addValue("threshold", TYPO_THRESHOLD));
    }

    List<SearchSuggestionResponse.SearchSuggestion> suggest(SearchQuery query, MovieVisibility visibility, int size) {
        return jdbc.query(SUGGESTIONS, parameters(query, 0, size)
                        .addValue("visible", visibility.statuses().stream().map(Enum::name).toList()),
                (row, index) -> new SearchSuggestionResponse.SearchSuggestion(
                        row.getObject("title_id", UUID.class), row.getString("title"), row.getString("matched_name"),
                        ContentType.valueOf(row.getString("content_type")), row.getString("part_label"),
                        row.getObject("release_year", Integer.class), row.getString("franchise_name")));
    }

    private RankedPage select(String statement, MapSqlParameterSource parameters) {
        return jdbc.query(statement, parameters, rows -> {
            List<Selection> items = new ArrayList<>();
            rows.next(); // The count aggregate also supplies a row when the page is empty.
            long total = rows.getLong("total");
            do {
                UUID id = rows.getObject("title_id", UUID.class);
                if (id != null) {
                    items.add(new Selection(id, rows.getString("matched_name")));
                }
            } while (rows.next());
            return new RankedPage(items, total);
        });
    }

    static MapSqlParameterSource parameters(SearchQuery query, int page, int size) {
        SearchText keys = query.keys();
        return new MapSqlParameterSource()
                .addValue("exact", keys.exactKey())
                .addValue("folded", keys.foldedKey())
                .addValue("compact", keys.compactKey())
                .addValue("foldedPrefix", keys.foldedKey() + "%")
                .addValue("compactPrefix", keys.compactKey() + "%")
                .addValue("substring", query.allowsSubstring())
                .addValue("infix", "%" + keys.foldedKey() + "%")
                .addValue("size", size)
                .addValue("offset", (long) page * size);
    }

    record Selection(UUID titleId, String matchedName) {
    }

    record RankedPage(List<Selection> items, long total) {
    }
}
