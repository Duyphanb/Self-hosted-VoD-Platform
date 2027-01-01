package com.vodplatform.catalog.service;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.dto.MovieSummary;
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
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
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

    public AdminFranchiseData create(Upsert request) {
        var input = validate(request);
        return writes.execute(index -> {
            var franchise = new Franchise(input.name(), input.slug(), input.description(), input.status(),
                    clock.instant());
            var saved = flushSlug(() -> franchises.saveAndFlush(franchise));
            index.franchiseChanged(saved.getId());
            return AdminFranchiseData.of(saved);
        });
    }

    public AdminFranchiseData update(UUID id, Upsert request) {
        var input = validate(request);
        CatalogVersions.parse(input.expectedVersion(), "expectedVersion");
        return writes.execute(index -> {
            Franchise franchise = lock(id);
            CatalogVersions.require(franchise.getEditVersion(), input.expectedVersion());
            boolean renamed = !franchise.getName().equals(input.name());
            if (!renamed && franchise.getSlug().equals(input.slug())
                    && Objects.equals(franchise.getDescription(), input.description())
                    && franchise.getStatus() == input.status()) {
                return AdminFranchiseData.of(franchise);
            }
            franchise.update(input.name(), input.slug(), input.description(), input.status(), clock.instant());
            flushSlug(() -> {
                franchises.flush();
                return franchise;
            });
            if (renamed) {
                index.franchiseChanged(id);
            }
            return AdminFranchiseData.of(franchise);
        });
    }

    @Transactional
    public void archive(UUID id, String expectedVersion) {
        Franchise franchise = lock(id);
        CatalogVersions.require(franchise.getEditVersion(), expectedVersion);
        franchise.archive(clock.instant());
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FranchisePage list(int page, int size) {
        var result = franchises.findAll(CatalogPaging.pageRequest(page, size, Sort.by("name", "id")));
        return new FranchisePage(result.map(AdminFranchiseData::of).getContent(), PageMeta.of(result));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public AdminFranchiseDetail getAdmin(UUID id, int page, int size, String expectedOrderVersion) {
        Franchise franchise = franchises.findById(id).orElseThrow(FranchiseService::notFound);
        String orderVersion = Long.toString(franchise.getTitleOrderVersion());
        if (expectedOrderVersion != null && !orderVersion.equals(expectedOrderVersion)) {
            throw orderConflict();
        }
        var parts = parts(id, page, size, MovieVisibility.ANY_STATUS, Sort.by("franchiseOrder", "id"));
        var items = parts.summaries().map(summary -> new AdminFranchisePartSummary(
                MovieSummaryResponse.of(summary), parts.roles().get(summary.id()),
                Long.toString(summary.editVersion())));
        return new AdminFranchiseDetail(AdminFranchiseData.of(franchise), items.getContent(),
                PageMeta.of(items), orderVersion);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FranchiseDetail get(UUID id, int page, int size, String order) {
        // PostgreSQL ASC places missing years last.
        Sort sort = switch (order) {
            case "viewing" -> Sort.by("franchiseOrder", "id");
            case "release" -> Sort.by("releaseYear", "franchiseOrder", "id");
            default -> throw new CatalogValidationException(List.of(
                    new ApiFieldError("order", "must be viewing or release")));
        };
        var visibility = MovieVisibility.PUBLISHED_ONLY;
        var franchise = franchises.findById(id).filter(item -> visibility.includes(item.getStatus()))
                .orElseThrow(FranchiseService::notFound);
        var parts = parts(id, page, size, visibility, sort);
        var items = parts.summaries().map(summary -> new FranchisePartSummary(
                MovieSummaryResponse.of(summary), parts.roles().get(summary.id())));
        return new FranchiseDetail(FranchiseData.of(franchise), items.getContent(), PageMeta.of(items));
    }

    private Parts parts(UUID id, int page, int size, MovieVisibility visibility, Sort sort) {
        var selected = titles.findFranchiseTitles(id, visibility.statuses(),
                CatalogPaging.pageRequest(page, size, sort));
        var summaries = movies.toSummaries(selected, visibility);
        var roles = selected.stream().collect(Collectors.toMap(Movie::getId, Movie::effectiveFranchiseRole));
        return new Parts(summaries, roles);
    }

    private record Parts(Page<MovieSummary> summaries, Map<UUID, FranchiseRole> roles) {
    }

    @Transactional
    public void reorder(UUID id, List<UUID> order, String expectedVersion) {
        long expected = CatalogVersions.parse(expectedVersion, "expectedVersion");
        Franchise franchise = lock(id);
        if (franchise.getTitleOrderVersion() != expected) {
            throw orderConflict();
        }
        var members = titles.lockFranchiseTitles(id);
        var byId = CatalogOrder.index(members, Movie::getId, order, FranchiseService::orderConflict);
        if (CatalogOrder.unchanged(byId, order, Movie::getFranchiseOrder)) {
            return;
        }
        jdbc.sql("SET CONSTRAINTS ux_titles_franchise_order DEFERRED").update();
        for (int position = 0; position < order.size(); position++) {
            byId.get(order.get(position)).setFranchise(id, position + 1);
        }
        franchise.advanceTitleOrderVersion();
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
        return new Upsert(name, slug, description, input.status(), input.expectedVersion());
    }

    public record Upsert(String name, String slug, String description, MovieStatus status, String expectedVersion) {
    }

    public record FranchiseData(UUID id, String name, String slug, String description, MovieStatus status,
                                Instant createdAt, Instant updatedAt) {
        static FranchiseData of(Franchise franchise) {
            return new FranchiseData(franchise.getId(), franchise.getName(), franchise.getSlug(),
                    franchise.getDescription(), franchise.getStatus(), franchise.getCreatedAt(),
                    franchise.getUpdatedAt());
        }
    }

    public record AdminFranchiseData(@JsonUnwrapped FranchiseData data, String version) {
        static AdminFranchiseData of(Franchise franchise) {
            return new AdminFranchiseData(FranchiseData.of(franchise), Long.toString(franchise.getEditVersion()));
        }
    }

    public record FranchisePage(List<AdminFranchiseData> items, PageMeta page) {
    }

    public record AdminFranchisePartSummary(@JsonUnwrapped MovieSummaryResponse title,
                                            FranchiseRole franchiseRole, String version) {
    }

    public record AdminFranchiseDetail(AdminFranchiseData franchise, List<AdminFranchisePartSummary> items,
                                      PageMeta page, String orderVersion) {
    }

    public record FranchisePartSummary(@JsonUnwrapped MovieSummaryResponse title, FranchiseRole franchiseRole) {
    }

    public record FranchiseDetail(FranchiseData franchise, List<FranchisePartSummary> items, PageMeta page) {
    }
}
