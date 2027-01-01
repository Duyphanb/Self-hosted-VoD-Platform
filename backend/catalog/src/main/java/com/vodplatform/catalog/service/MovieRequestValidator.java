package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.MovieCreditInput;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.FranchiseRole;
import com.vodplatform.catalog.service.ValidatedMovie.CreditInput;
import com.vodplatform.catalog.text.SlugNormalizer;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import com.vodplatform.shared.validation.UnicodeText;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.UnaryOperator;
import org.springframework.http.HttpStatus;

/**
 * Validates an {@link UpsertMovieRequest} against the API contract limits and text rules, without
 * database access. All problems are collected and reported together as one
 * {@link CatalogValidationException}.
 *
 * <p>Lengths are the contract's {@code maxLength}, counted in Unicode code points on the value as
 * received, before trimming. Text is normalized with {@link TextNormalizer}; the slug is checked as
 * given and never rewritten. Rules that need the database (unknown {@code personId}, duplicate
 * (person, role) pairs after resolution) are checked when credits are resolved.
 */
final class MovieRequestValidator {

    static final int TITLE_MAX_LENGTH = 255;
    static final int DESCRIPTION_MAX_LENGTH = 5000;
    static final int MIN_RELEASE_YEAR = 1888;
    static final int MAX_RELEASE_YEAR = 2100;
    static final int MAX_GENRES = 10;
    static final int MAX_PEOPLE = 50;
    static final int PERSON_NAME_MAX_LENGTH = 255;

    static final String NOT_NULL = TextFields.NOT_NULL;
    static final String SLUG_PATTERN = "must match \"^[a-z0-9]+(-[a-z0-9]+)*$\"";
    static final String RELEASE_YEAR_RANGE = "must be between " + MIN_RELEASE_YEAR + " and " + MAX_RELEASE_YEAR;
    static final String DUPLICATE_GENRE = "must not repeat a genre ID";
    static final String PERSON_ID_OR_NAME = "must have a personId or a name";

    private MovieRequestValidator() {
    }

    /**
     * Validates a create request; an omitted content type means {@code MOVIE}.
     *
     * @throws CatalogValidationException if any value breaks a contract rule
     */
    static ValidatedMovie validate(UpsertMovieRequest request) {
        return validate(request, false);
    }

    /**
     * Validates a full replacement, which must name its content type. A client that names it also states the
     * franchise membership (ADR-013 S3), so a page built before S3, which sends neither, is rejected instead of
     * clearing the membership or turning a title into a {@code MOVIE}.
     *
     * @throws CatalogValidationException if any value breaks a contract rule
     */
    static ValidatedMovie validateReplacement(UpsertMovieRequest request) {
        return validate(request, true);
    }

    private static ValidatedMovie validate(UpsertMovieRequest request, boolean replacement) {
        Objects.requireNonNull(request, "request");
        List<ApiFieldError> errors = new ArrayList<>();

        String title = text(errors, "title", request.title(), TITLE_MAX_LENGTH, TextNormalizer::normalizeSingleLine);
        String slug = slug(errors, request.slug());
        String description = text(
                errors, "description", request.description(), DESCRIPTION_MAX_LENGTH, TextNormalizer::normalizeMultiLine);
        Integer releaseYear = request.releaseYear();
        if (releaseYear != null && (releaseYear < MIN_RELEASE_YEAR || releaseYear > MAX_RELEASE_YEAR)) {
            errors.add(new ApiFieldError("releaseYear", RELEASE_YEAR_RANGE));
        }
        if (request.status() == null) {
            errors.add(new ApiFieldError("status", NOT_NULL));
        }
        if (replacement && request.contentType() == null) {
            errors.add(new ApiFieldError("contentType", NOT_NULL));
        }
        if ((request.franchiseId() == null) != (request.franchiseOrder() == null)) {
            errors.add(new ApiFieldError("franchiseOrder", "franchiseId and franchiseOrder must be provided together"));
        }
        if (request.franchiseOrder() != null && request.franchiseOrder() < 1) {
            errors.add(new ApiFieldError("franchiseOrder", "must be positive"));
        }
        var type = Objects.requireNonNullElse(request.contentType(), ContentType.MOVIE);
        var count = request.expectedEpisodeCount();
        Integer expected = null;
        if (count != null && !count.isNull()) {
            if (!count.isNumber()) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST",
                        "Request body is missing or malformed");
            }
            if (type == ContentType.MOVIE || !count.isIntegralNumber() || !count.canConvertToInt()
                    || count.intValue() < 1) {
                errors.add(new ApiFieldError("expectedEpisodeCount", "requires a positive integer for a series"));
            } else {
                expected = count.intValue();
            }
        }
        FranchiseRole role = null;
        if (request.franchiseRole() != null && !request.franchiseRole().isNull()) {
            // JsonNode preserves PUT presence but bypasses the shared strict String binder.
            if (!request.franchiseRole().isString()) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST",
                        "Request body is missing or malformed");
            }
            if (request.franchiseId() == null) {
                errors.add(new ApiFieldError("franchiseRole", "requires franchise membership"));
            } else {
                try {
                    role = FranchiseRole.valueOf(request.franchiseRole().asString());
                } catch (IllegalArgumentException invalid) {
                    errors.add(new ApiFieldError("franchiseRole", "must be a valid franchise role"));
                }
            }
        }
        String partLabel = request.partLabel() == null ? null : text(errors, "partLabel", request.partLabel(),
                100, TextNormalizer::normalizeSingleLine);
        if (request.obsoleteGenres() != null) {
            errors.add(new ApiFieldError("genres", "use genreIds instead"));
        }
        List<UUID> genres = genreIds(errors, request.genreIds());
        List<CreditInput> people = people(errors, request.people());

        if (!errors.isEmpty()) {
            throw new CatalogValidationException(errors);
        }
        if (replacement) {
            CatalogVersions.parse(request.expectedVersion(), "expectedVersion");
        } else if (request.expectedVersion() != null) {
            throw invalidOrders("expectedVersion", "not allowed on create");
        }
        return new ValidatedMovie(
                title, slug, description, releaseYear, request.maturityRating(), request.status(), genres, people,
                partLabel, type,
                request.franchiseId(), request.franchiseOrder(), request.franchiseRole() != null, role,
                count != null, expected);
    }

    private static String slug(List<ApiFieldError> errors, String slug) {
        if (slug == null) {
            errors.add(new ApiFieldError("slug", NOT_NULL));
        } else if (length(slug) > SlugNormalizer.MOVIE_SLUG_MAX_LENGTH) {
            errors.add(new ApiFieldError("slug", size(1, SlugNormalizer.MOVIE_SLUG_MAX_LENGTH)));
        } else if (!SlugNormalizer.isSlug(slug)) {
            errors.add(new ApiFieldError("slug", SLUG_PATTERN));
        } else {
            return slug;
        }
        return null;
    }

    private static List<UUID> genreIds(List<ApiFieldError> errors, List<String> ids) {
        if (ids == null || ids.isEmpty() || ids.size() > MAX_GENRES) {
            errors.add(new ApiFieldError("genreIds", ids == null ? NOT_NULL : size(1, MAX_GENRES)));
            return List.of();
        }
        var parsed = new ArrayList<UUID>();
        for (int index = 0; index < ids.size(); index++) {
            String field = "genreIds[" + index + "]";
            try {
                var id = com.vodplatform.shared.web.CanonicalUuid.parse(Objects.toString(ids.get(index), ""));
                if (parsed.contains(id)) {
                    errors.add(new ApiFieldError(field, DUPLICATE_GENRE));
                }
                parsed.add(id);
            } catch (IllegalArgumentException invalid) {
                errors.add(new ApiFieldError(field, "must be a UUID"));
            }
        }
        return parsed;
    }

    static java.util.Map<UUID, Long> orders(UpsertMovieRequest request) {
        var orders = new java.util.HashMap<UUID, Long>();
        if (request.expectedFranchiseOrders() != null) {
            for (var order : request.expectedFranchiseOrders()) {
                if (order == null || order.franchiseId() == null || orders.containsKey(order.franchiseId())
                        || orders.size() == 2) {
                    throw invalidOrders("expectedFranchiseOrders", "expected distinct franchise IDs");
                }
                orders.put(order.franchiseId(), CatalogVersions.parse(order.expectedVersion(),
                        "expectedFranchiseOrders[" + orders.size() + "].expectedVersion"));
            }
        }
        if (request.franchiseId() != null && !orders.containsKey(request.franchiseId())) {
            throw invalidOrders("expectedFranchiseOrders", "missing destination franchise");
        }
        return java.util.Map.copyOf(orders);
    }

    static CatalogValidationException invalidOrders(String field, String message) {
        return new CatalogValidationException(List.of(new ApiFieldError(field, message)));
    }

    private static List<CreditInput> people(List<ApiFieldError> errors, List<MovieCreditInput> credits) {
        if (credits == null) {
            // Required even when empty, so that credits are never cleared by omission.
            errors.add(new ApiFieldError("people", NOT_NULL));
            return List.of();
        }
        if (credits.size() > MAX_PEOPLE) {
            errors.add(new ApiFieldError("people", size(0, MAX_PEOPLE)));
            return List.of();
        }
        List<CreditInput> people = new ArrayList<>(credits.size());
        for (int index = 0; index < credits.size(); index++) {
            String field = "people[" + index + "]";
            MovieCreditInput credit = credits.get(index);
            if (credit == null) {
                errors.add(new ApiFieldError(field, NOT_NULL));
                continue;
            }
            if (credit.role() == null) {
                errors.add(new ApiFieldError(field + ".role", NOT_NULL));
            }
            if (credit.personId() != null) {
                // A supplied name is not used for resolution, but must still be well-formed Unicode.
                if (credit.name() != null && UnicodeText.containsUnpairedSurrogate(credit.name())) {
                    errors.add(new ApiFieldError(field + ".name", UnicodeText.UNPAIRED_SURROGATE));
                }
                people.add(new CreditInput(index, credit.personId(), null, credit.role()));
            } else if (credit.name() == null) {
                errors.add(new ApiFieldError(field, PERSON_ID_OR_NAME));
            } else {
                String name = text(
                        errors, field + ".name", credit.name(), PERSON_NAME_MAX_LENGTH, TextNormalizer::normalizeName);
                people.add(new CreditInput(index, null, name, credit.role()));
            }
        }
        return people;
    }

    private static String text(
            List<ApiFieldError> errors,
            String field,
            String value,
            int maxLength,
            UnaryOperator<String> normalizer
    ) {
        return TextFields.required(errors, field, value, maxLength, normalizer);
    }

    static String size(int min, int max) {
        return TextFields.size(min, max);
    }

    private static int length(String value) {
        return TextFields.length(value);
    }
}
