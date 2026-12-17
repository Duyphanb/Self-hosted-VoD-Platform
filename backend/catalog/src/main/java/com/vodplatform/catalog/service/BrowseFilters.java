package com.vodplatform.catalog.service;

import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.shared.error.ApiFieldError;
import java.math.BigDecimal;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/** ADR-013 D15. Keep raw occurrences until validation, without Spring's comma splitting. */
record BrowseFilters(
        String slug, Set<UUID> genres, boolean matchAny, UUID requiredGenre, Set<String> types,
        Integer from, Integer to, String progress, Set<String> statuses, BigDecimal min, BigDecimal max,
        boolean unrated, String sort
) {
    private static final Set<String> VIEWER_ORDERS = Set.of("added", "release-desc", "release-asc",
            "rating-desc", "rating-asc");
    private static final Set<String> STATUSES = Set.of("PLANNING", "WATCHING", "COMPLETED", "PAUSED",
            "DROPPED", "REWATCHING", "NONE");
    private static final Set<String> PROGRESS = Set.of("NOT_STARTED", "IN_PROGRESS", "COMPLETED_AVAILABLE");

    static BrowseFilters parse(Map<String, List<String>> params, String genre, Integer year, String sort) {
        return parse(params, genre, year, sort, false);
    }

    static BrowseFilters parse(Map<String, List<String>> params, String genre, Integer year, String sort,
                               boolean search) {
        boolean legacy = search ? sort.equals("relevance") : sort.equals("latest") || sort.equals("title");
        if ((!legacy && !VIEWER_ORDERS.contains(sort)) || params.getOrDefault("sort", List.of()).size() > 1) {
            throw invalid("sort");
        }
        if (genre != null) {
            for (String field : List.of("genreId", "genreMode", "requiredGenreId")) {
                if (params.containsKey(field)) {
                    throw invalid("genre", field);
                }
            }
        }
        if (params.containsKey("type") && search && params.containsKey("types")) {
            throw invalid("type", "types");
        }
        String typeField = search && params.containsKey("types") ? "types" : "type";
        var types = many(params, typeField, 5, value -> ContentType.valueOf(value).name());
        var genres = many(params, "genreId", 20, BrowseFilters::uuid);
        var mode = one(params, "genreMode", value -> choice(value, Set.of("AND", "OR")));
        if (mode != null && genres.isEmpty()) {
            throw invalid("genreMode", "genreId");
        }
        var required = one(params, "requiredGenreId", BrowseFilters::uuid);
        var from = one(params, "yearFrom", BrowseFilters::year);
        var to = one(params, "yearTo", BrowseFilters::year);
        // Spring also binds year[] to year. Keep the raw key check for an explicitly empty year.
        if ((year != null || params.containsKey("year")) && (from != null || to != null)) {
            throw invalid("year", from != null ? "yearFrom" : "yearTo");
        }
        if (from != null && to != null && from > to) {
            throw invalid("yearFrom", "yearTo");
        }
        var progress = one(params, "progress", value -> choice(value, PROGRESS));
        var statuses = many(params, "libraryStatus", 6, value -> choice(value, STATUSES));
        if (statuses.contains("NONE") && statuses.size() > 1) {
            throw invalid("libraryStatus");
        }
        var min = one(params, "ratingMin", BrowseFilters::rating);
        var max = one(params, "ratingMax", BrowseFilters::rating);
        var unrated = one(params, "unrated", value -> choice(value, Set.of("true", "false")));
        if ("true".equals(unrated) && (min != null || max != null)) {
            throw invalid("unrated", min != null ? "ratingMin" : "ratingMax");
        }
        if (min != null && max != null && min.compareTo(max) > 0) {
            throw invalid("ratingMin", "ratingMax");
        }
        return new BrowseFilters(NameRequestValidator.genreFilterSlug(genre), genres, "OR".equals(mode),
                required, types, year == null ? from : year, year == null ? to : year, progress, statuses,
                min, max, "true".equals(unrated), sort);
    }

    boolean usesRating() {
        return min != null || max != null || unrated || sort.startsWith("rating-");
    }

    private static <T> T one(Map<String, List<String>> params, String key, Function<String, T> parse) {
        return many(params, key, 1, parse).stream().findFirst().orElse(null);
    }

    private static <T> Set<T> many(Map<String, List<String>> params, String key, int limit, Function<String, T> parse) {
        var values = params.getOrDefault(key, List.of());
        if (values.size() > limit) {
            throw invalid(key);
        }
        try {
            return values.stream().map(parse).collect(Collectors.toUnmodifiableSet());
        } catch (IllegalArgumentException badValue) {
            throw invalid(key);
        }
    }

    private static String choice(String value, Set<String> options) {
        if (!options.contains(value)) {
            throw new IllegalArgumentException();
        }
        return value;
    }

    private static UUID uuid(String value) {
        UUID id = UUID.fromString(value);
        if (!id.toString().equalsIgnoreCase(value)) {
            throw new IllegalArgumentException();
        }
        return id;
    }

    private static Integer year(String value) {
        if (!value.matches("[0-9]+")) {
            throw new IllegalArgumentException();
        }
        int year = Integer.parseInt(value);
        if (year < MovieService.MIN_RELEASE_YEAR || year > MovieService.MAX_RELEASE_YEAR) {
            throw new IllegalArgumentException();
        }
        return year;
    }

    private static BigDecimal rating(String value) {
        if (!value.matches("[0-9]+([.][0-9]0*)?")) {
            throw new IllegalArgumentException();
        }
        var rating = new BigDecimal(value);
        if (rating.compareTo(BigDecimal.ONE) < 0 || rating.compareTo(BigDecimal.TEN) > 0) {
            throw new IllegalArgumentException();
        }
        return rating;
    }

    private static CatalogValidationException invalid(String... fields) {
        return new CatalogValidationException(Arrays.stream(fields)
                .map(field -> new ApiFieldError(field, "is not an allowed value")).toList());
    }
}
