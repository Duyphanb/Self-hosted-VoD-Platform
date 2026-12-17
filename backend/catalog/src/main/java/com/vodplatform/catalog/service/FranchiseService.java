package com.vodplatform.catalog.service;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.persistence.CatalogConstraints;
import com.vodplatform.catalog.persistence.Franchise;
import com.vodplatform.catalog.persistence.FranchiseRepository;
import com.vodplatform.catalog.persistence.FranchiseRole;
import com.vodplatform.catalog.persistence.Movie;
import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.text.SlugNormalizer;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class FranchiseService {
    private final FranchiseRepository franchises;
    private final MovieRepository titles;
    private final MovieService movies;
    private final CatalogWriteRetry writes;
    private final JdbcClient jdbc;
    private final Clock clock;

    FranchiseService(FranchiseRepository franchises, MovieRepository titles, MovieService movies,
                     CatalogWriteRetry writes, JdbcClient jdbc, Clock clock) {
        this.franchises = franchises;
        this.titles = titles;
        this.movies = movies;
        this.writes = writes;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public FranchiseData create(Upsert request) {
        var input = validate(request);
        return writes.execute(index -> {
            var franchise = new Franchise(input.name(), input.slug(), input.description(), input.status(),
                    clock.instant());
            var saved = flushSlug(() -> franchises.saveAndFlush(franchise));
            index.franchiseChanged(saved.getId());
            return FranchiseData.of(saved);
        });
    }

    public FranchiseData update(UUID id, Upsert request) {
        var input = validate(request);
        return writes.execute(index -> {
            Franchise franchise = lock(id);
            boolean renamed = !franchise.getName().equals(input.name());
            franchise.update(input.name(), input.slug(), input.description(), input.status(), clock.instant());
            flushSlug(() -> {
                franchises.flush();
                return franchise;
            });
            if (renamed) {
                index.franchiseChanged(id);
            }
            return FranchiseData.of(franchise);
        });
    }

    @Transactional
    public void archive(UUID id) {
        lock(id).archive(clock.instant());
    }

    @Transactional(readOnly = true)
    public FranchisePage list(int page, int size) {
        var result = franchises.findAll(CatalogPaging.pageRequest(page, size, Sort.by("name", "id")));
        return new FranchisePage(result.map(FranchiseData::of).getContent(), PageMeta.of(result));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FranchiseDetail get(UUID id, int page, int size, MovieVisibility visibility) {
        return get(id, page, size, visibility, "viewing");
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FranchiseDetail get(UUID id, int page, int size, MovieVisibility visibility, String order) {
        // PostgreSQL ASC places missing years last.
        Sort sort = switch (order) {
            case "viewing" -> Sort.by("franchiseOrder", "id");
            case "release" -> Sort.by("releaseYear", "franchiseOrder", "id");
            default -> throw new CatalogValidationException(List.of(
                    new ApiFieldError("order", "must be viewing or release")));
        };
        var franchise = franchises.findById(id).filter(item -> visibility.includes(item.getStatus()))
                .orElseThrow(FranchiseService::notFound);
        var selected = titles.findFranchiseTitles(id, visibility.statuses(),
                CatalogPaging.pageRequest(page, size, sort));
        var summaries = movies.toSummaries(selected, visibility);
        var roles = selected.stream().collect(Collectors.toMap(Movie::getId, Movie::effectiveFranchiseRole));
        var parts = summaries.map(summary -> new FranchisePartSummary(
                MovieSummaryResponse.of(summary), roles.get(summary.id())));
        return new FranchiseDetail(FranchiseData.of(franchise), parts.getContent(), PageMeta.of(parts));
    }

    @Transactional
    public void reorder(UUID id, List<UUID> order) {
        lock(id);
        var members = titles.lockFranchiseTitles(id);
        var byId = CatalogOrder.index(members, Movie::getId, order, FranchiseService::orderConflict);
        jdbc.sql("SET CONSTRAINTS ux_titles_franchise_order DEFERRED").update();
        for (int position = 0; position < order.size(); position++) {
            byId.get(order.get(position)).setFranchise(id, position + 1);
        }
        titles.flush();
    }

    private Franchise lock(UUID id) {
        return franchises.findForUpdateById(id).orElseThrow(FranchiseService::notFound);
    }

    static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "FRANCHISE_NOT_FOUND", "Franchise not found.");
    }

    static ApiException orderConflict() {
        return new ApiException(HttpStatus.CONFLICT, "FRANCHISE_ORDER_CONFLICT",
                "The franchise order conflicts with its current membership or an occupied position.");
    }

    private static Franchise flushSlug(Supplier<Franchise> write) {
        try {
            return write.get();
        } catch (DataIntegrityViolationException exception) {
            if (isViolationOf(exception, CatalogConstraints.FRANCHISES_SLUG)) {
                throw new ApiException(HttpStatus.CONFLICT, "FRANCHISE_SLUG_CONFLICT",
                        "A franchise already uses this slug.");
            }
            throw exception;
        }
    }

    private static Upsert validate(Upsert input) {
        List<ApiFieldError> errors = new ArrayList<>();
        String name = TextFields.required(errors, "name", input.name(), 255, TextNormalizer::normalizeSingleLine);
        String description = input.description() == null
                ? null
                : TextFields.required(errors, "description", input.description(), 5000,
                        TextNormalizer::normalizeMultiLine);
        String slug = input.slug();
        if (slug == null || slug.length() > SlugNormalizer.MOVIE_SLUG_MAX_LENGTH || !SlugNormalizer.isSlug(slug)) {
            errors.add(new ApiFieldError("slug", "must be a valid slug of at most 255 characters"));
        }
        if (input.status() == null) {
            errors.add(new ApiFieldError("status", TextFields.NOT_NULL));
        }
        if (!errors.isEmpty()) {
            throw new CatalogValidationException(errors);
        }
        return new Upsert(name, slug, description, input.status());
    }

    public record Upsert(String name, String slug, String description, MovieStatus status) {
    }

    public record FranchiseData(UUID id, String name, String slug, String description, MovieStatus status,
                                Instant createdAt, Instant updatedAt) {
        static FranchiseData of(Franchise franchise) {
            return new FranchiseData(franchise.getId(), franchise.getName(), franchise.getSlug(),
                    franchise.getDescription(), franchise.getStatus(), franchise.getCreatedAt(),
                    franchise.getUpdatedAt());
        }
    }

    public record FranchisePage(List<FranchiseData> items, PageMeta page) {
    }

    public record FranchisePartSummary(@JsonUnwrapped MovieSummaryResponse title, FranchiseRole franchiseRole) {
    }

    public record FranchiseDetail(FranchiseData franchise, List<FranchisePartSummary> items, PageMeta page) {
    }
}
