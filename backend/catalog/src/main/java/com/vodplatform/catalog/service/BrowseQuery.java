package com.vodplatform.catalog.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** One row per eligible title. Only join personal relations needed by this request. */
public record BrowseQuery(String from, String order, Map<String, Object> params) {
    static final List<String> VISIBLE = MovieVisibility.PUBLISHED_ONLY.statuses().stream().map(Enum::name).toList();

    // ProgressNormalizer.normalize: clamping a positive position changes started to false
    // only for a zero duration. Completion is stored, never inferred from the position.
    private static final String PLAYABLE = """
            JOIN (
                SELECT e.title_id,
                       bool_or(p.finished OR (p.current_seconds > 0 AND a.duration_seconds IS DISTINCT FROM 0))
                           IS TRUE AS started,
                       bool_and(p.finished IS TRUE) AS complete
                FROM episodes e
                JOIN released_episode_assets a ON a.episode_id = e.id
                LEFT JOIN effective_playback_progress p ON p.episode_id = e.id AND p.user_id = :viewer
                WHERE e.status IN (:visible)
                GROUP BY e.title_id
            ) run ON run.title_id = t.id
            """;

    /** D9 uses the same eligibility as Browse, but ranks best names before applying this order. */
    public static BrowseQuery forSearch(UUID viewer, Map<String, List<String>> params, String genre, Integer year) {
        String sort = params.getOrDefault("sort", List.of("relevance")).getFirst();
        var filters = BrowseFilters.parse(params, genre, year, sort, true);
        var query = of(viewer, filters);
        String rating = sort.startsWith("rating-") ? "r.rating" : "NULL::numeric";
        String projection = """
                SELECT t.id, t.title, t.content_type, t.part_label, t.release_year, t.franchise_id,
                       t.franchise_order, t.first_playable_source, t.first_playable_at, %s AS rating
                """.formatted(rating);
        return new BrowseQuery(" FROM (" + projection + query.from() + ") titles ", query.order(), query.params());
    }

    static BrowseQuery of(UUID viewer, BrowseFilters filters) {
        var args = new HashMap<String, Object>();
        args.put("visible", VISIBLE);
        if (filters.progress() != null || !filters.statuses().isEmpty() || filters.usesRating()) {
            args.put("viewer", viewer);
        }
        var where = new ArrayList<String>();
        where.add("t.status IN (:visible)");
        var from = new StringBuilder(" FROM titles t ");
        if (!filters.types().isEmpty()) {
            where.add("t.content_type IN (:types)");
            args.put("types", filters.types());
        }
        if (filters.from() != null) {
            where.add("t.release_year >= :fromYear");
            args.put("fromYear", filters.from());
        }
        if (filters.to() != null) {
            where.add("t.release_year <= :toYear");
            args.put("toYear", filters.to());
        }
        genres(filters, where, args);
        if (filters.progress() != null) {
            from.append(PLAYABLE);
            where.add(switch (filters.progress()) {
                case "NOT_STARTED" -> "NOT run.started";
                case "IN_PROGRESS" -> "run.started AND NOT run.complete";
                case "COMPLETED_AVAILABLE" -> "run.complete";
                default -> throw new IllegalArgumentException();
            });
        }
        if (!filters.statuses().isEmpty()) {
            from.append(" LEFT JOIN library_entries l ON l.title_id = t.id AND l.user_id = :viewer ");
            if (filters.statuses().contains("NONE")) {
                where.add("l.title_id IS NULL");
            } else {
                where.add("l.status IN (:statuses)");
                args.put("statuses", filters.statuses());
            }
        }
        if (filters.usesRating()) {
            from.append(" LEFT JOIN ratings r ON r.title_id = t.id AND r.user_id = :viewer ");
            if (filters.unrated()) {
                where.add("r.rating IS NULL");
            }
            if (filters.min() != null) {
                where.add("r.rating >= :minRating");
                args.put("minRating", filters.min());
            }
            if (filters.max() != null) {
                where.add("r.rating <= :maxRating");
                args.put("maxRating", filters.max());
            }
        }
        return new BrowseQuery(from + " WHERE " + String.join(" AND ", where), order(filters.sort()), args);
    }

    private static void genres(BrowseFilters filters, List<String> where, Map<String, Object> args) {
        if (filters.slug() != null) {
            where.add("""
                    EXISTS (SELECT 1 FROM title_genres tg JOIN genres g ON g.id = tg.genre_id
                            WHERE tg.title_id = t.id AND g.slug = :slug)
                    """);
            args.put("slug", filters.slug());
        }
        if (filters.requiredGenre() != null) {
            where.add("EXISTS (SELECT 1 FROM title_genres WHERE title_id = t.id AND genre_id = :required)");
            args.put("required", filters.requiredGenre());
        }
        if (!filters.genres().isEmpty()) {
            String matches = " FROM title_genres WHERE title_id = t.id AND genre_id IN (:genres)";
            args.put("genres", filters.genres());
            if (filters.matchAny()) {
                where.add("EXISTS (SELECT 1" + matches + ")");
            } else {
                where.add("(SELECT count(*)" + matches + ") = :genreCount");
                args.put("genreCount", filters.genres().size());
            }
        }
    }

    private static String order(String sort) {
        return switch (sort) {
            case "relevance" -> ""; // Search supplies its own tier and similarity keys.
            case "latest" -> "t.created_at DESC, t.id DESC";
            case "title" -> "lower(t.title), t.id";
            case "added" -> """
                    CASE t.first_playable_source WHEN 'LIVE' THEN 0 WHEN 'LEGACY' THEN 1 ELSE 2 END,
                    CASE WHEN t.first_playable_source = 'LIVE' THEN t.first_playable_at END DESC, t.id
                    """;
            case "release-desc" -> "t.release_year DESC NULLS LAST, t.id";
            case "release-asc" -> "t.release_year ASC NULLS LAST, t.id";
            case "rating-desc" -> "rating DESC NULLS LAST, t.id";
            case "rating-asc" -> "rating ASC NULLS LAST, t.id";
            default -> throw new IllegalArgumentException();
        };
    }
}
