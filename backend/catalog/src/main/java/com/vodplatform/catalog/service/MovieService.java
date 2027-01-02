package com.vodplatform.catalog.service;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;

import com.vodplatform.catalog.dto.FranchiseReference;
import com.vodplatform.catalog.dto.MovieDetail;
import com.vodplatform.catalog.dto.MovieSummary;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.exception.PublicationConflictException;
import com.vodplatform.catalog.exception.MovieSlugConflictException;
import com.vodplatform.catalog.persistence.CatalogConstraints;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.CreditAssignment;
import com.vodplatform.catalog.persistence.CreditRole;
import com.vodplatform.catalog.persistence.Franchise;
import com.vodplatform.catalog.persistence.Genre;
import com.vodplatform.catalog.persistence.Movie;
import com.vodplatform.catalog.persistence.MovieGenreAssignment;
import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.MovieSort;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.MovieAssignmentResolver.ResolvedCredit;
import java.time.Clock;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Lock franchise membership before the title. Check every submitted condition against those locked rows
 * in each attempt. Resolve credits before altering the title, since queries can auto-flush a slug conflict.
 * Insert any new people after the explicit title flush. All index changes share the catalog transaction.
 */
@Service
public class MovieService {

    /** Highest page index the API contract accepts. */
    public static final int MAX_PAGE = CatalogPaging.MAX_PAGE;

    /** Largest page size the API contract accepts. */
    public static final int MAX_PAGE_SIZE = CatalogPaging.MAX_PAGE_SIZE;

    /** Earliest release year the API contract accepts, in a movie and in the list filter. */
    public static final int MIN_RELEASE_YEAR = MovieRequestValidator.MIN_RELEASE_YEAR;

    /** Latest release year the API contract accepts, in a movie and in the list filter. */
    public static final int MAX_RELEASE_YEAR = MovieRequestValidator.MAX_RELEASE_YEAR;

    private final MovieRepository movieRepository;
    private final MovieAssignmentResolver assignmentResolver;
    private final Clock clock;
    private final CatalogWriteRetry writeRetry;
    private final VideoStatusLookup videoStatusLookup;

    MovieService(
            MovieRepository movieRepository,
            MovieAssignmentResolver assignmentResolver,
            Clock clock,
            CatalogWriteRetry writeRetry,
            VideoStatusLookup videoStatusLookup
    ) {
        this.movieRepository = movieRepository;
        this.assignmentResolver = assignmentResolver;
        this.clock = clock;
        this.writeRetry = writeRetry;
        this.videoStatusLookup = Objects.requireNonNull(videoStatusLookup, "videoStatusLookup");
    }

    /**
     * Creates a movie with its genres and credits.
     *
     * @throws CatalogValidationException  400 {@code VALIDATION_ERROR}
     * @throws MovieSlugConflictException  409 {@code TITLE_SLUG_CONFLICT}
     */
    public MovieDetail create(UpsertMovieRequest request) {
        ValidatedMovie input = MovieRequestValidator.validate(request);
        var orders = MovieRequestValidator.orders(request);
        return writeRetry.execute(index -> createMovie(input, orders, index));
    }

    /**
     * One create attempt, inside the transaction {@link CatalogWriteRetry} started.
     */
    private MovieDetail createMovie(ValidatedMovie input, Map<UUID, Long> orders, TitleSearchIndex index) {
        if (input.status() == MovieStatus.PUBLISHED) throw new PublicationConflictException();
        Map<UUID, Franchise> locked = lockMembership(null, input.franchiseId());
        checkOrders(locked, orders);
        if (movieRepository.existsBySlug(input.slug())) {
            throw new MovieSlugConflictException();
        }
        List<ResolvedCredit> credits = assignmentResolver.resolveCredits(input.people());

        var genres = assignmentResolver.resolveGenres(input.genreIds());
        locked.values().forEach(Franchise::advanceTitleOrderVersion);
        Movie candidate = new Movie(
                UUID.randomUUID(),
                input.title(),
                input.slug(),
                input.description(),
                input.releaseYear(),
                input.maturityRating(),
                input.status(),
                clock.instant(),
                input.contentType()
        );
        candidate.setExpectedEpisodeCount(input.expectedEpisodeCount());
        candidate.setPartLabel(input.partLabel());
        candidate.setFranchise(input.franchiseId(), input.franchiseOrder());
        candidate.setFranchiseRole(input.franchiseRole());
        Movie movie = flushTitle(() -> movieRepository.saveAndFlush(candidate));
        assignGenresAndCredits(movie, genres, credits);
        index.titleChanged(movie.getId());
        var availability = movie.getContentType() == ContentType.MOVIE
                ? VideoStatusLookup.Availability.singleEpisode(null) : VideoStatusLookup.Availability.EMPTY;
        return MovieMapper.toDetail(movie, null, availability, reference(movie, locked));
    }

    /**
     * Fully replaces a movie in any status: omitted roles survive unchanged membership. Genres and
     * credits replace the existing assignments. Restore archived titles to DRAFT before
     * explicitly confirming publication.
     *
     * @throws CatalogValidationException  400 {@code VALIDATION_ERROR}
     * @throws MovieNotFoundException      404 {@code TITLE_NOT_FOUND}
     * @throws MovieSlugConflictException  409 {@code TITLE_SLUG_CONFLICT}
     */
    public MovieDetail update(UUID movieId, UpsertMovieRequest request) {
        Objects.requireNonNull(movieId, "movieId");
        ValidatedMovie input = MovieRequestValidator.validateReplacement(request);
        var orders = MovieRequestValidator.orders(request);
        return writeRetry.execute(index -> updateMovie(movieId, input, request.expectedVersion(), orders, index));
    }

    /**
     * One update attempt, inside the transaction {@link CatalogWriteRetry} started.
     */
    private MovieDetail updateMovie(UUID movieId, ValidatedMovie input, String version,
                                    Map<UUID, Long> orders, TitleSearchIndex index) {
        UUID previousFranchise = movieRepository.findFranchiseId(movieId).orElse(null);
        var locked = lockMembership(previousFranchise, input.franchiseId());
        Movie movie = movieRepository.findForUpdateById(movieId).orElseThrow(MovieNotFoundException::new);
        CatalogVersions.require(movie.getEditVersion(), version);
        if (!Objects.equals(previousFranchise, movie.getFranchiseId())) {
            throw CatalogVersions.conflict();
        }
        checkOrders(locked, orders);
        if (input.status() == MovieStatus.PUBLISHED && movie.getStatus() != MovieStatus.PUBLISHED) {
            throw new PublicationConflictException();
        }
        if (movie.getContentType() != input.contentType() && (movie.getStatus() != MovieStatus.DRAFT
                || input.status() != MovieStatus.DRAFT || input.contentType() == ContentType.MOVIE)) {
            throw new PublicationConflictException();
        }
        if (movieRepository.existsBySlugAndIdNot(input.slug(), movieId)) {
            throw new MovieSlugConflictException();
        }
        // Resolve the credits before changing the movie: their lookup may auto-flush pending changes,
        // and a slug violation raised by that flush would escape the translation below.
        List<ResolvedCredit> credits = assignmentResolver.resolveCredits(input.people());
        var genres = assignmentResolver.resolveGenres(input.genreIds());
        SearchSources previousSources = SearchSources.of(movie);
        boolean membershipChanged = !Objects.equals(previousFranchise, input.franchiseId());
        boolean orderChanged = membershipChanged || !Objects.equals(movie.getFranchiseOrder(), input.franchiseOrder());
        boolean editChanged = membershipChanged || metadataChanged(movie, input, credits, previousSources.genres());
        if (!editChanged && !orderChanged) {
            return detail(movie, MovieVisibility.ANY_STATUS);
        }
        if (orderChanged) {
            locked.values().forEach(Franchise::advanceTitleOrderVersion);
        }
        if (editChanged) {
            movie.advanceEditVersion();
            movie.update(input.title(), input.slug(), input.description(), input.releaseYear(), input.maturityRating(),
                    input.status(), clock.instant());
            movie.setPartLabel(input.partLabel());
            movie.changeContentType(input.contentType());
            if (input.expectationSupplied() || input.contentType() == ContentType.MOVIE) {
                movie.setExpectedEpisodeCount(input.expectedEpisodeCount());
            }
        }
        movie.setFranchise(input.franchiseId(), input.franchiseOrder());
        if (input.roleSupplied()) {
            movie.setFranchiseRole(input.franchiseRole());
        }
        flushTitle(() -> {
            movieRepository.flush();
            return movie;
        });
        if (editChanged) {
            assignGenresAndCredits(movie, genres, credits);
        }
        if (!previousSources.equals(SearchSources.of(movie))) {
            index.titleChanged(movieId);
        }
        return detail(movie, MovieVisibility.ANY_STATUS);
    }

    private static void checkOrders(Map<UUID, Franchise> locked, Map<UUID, Long> orders) {
        if (!locked.keySet().equals(orders.keySet())) {
            throw MovieRequestValidator.invalidOrders("expectedFranchiseOrders", "expected all affected franchises");
        }
        for (var franchise : locked.values()) {
            if (franchise.getTitleOrderVersion() != orders.get(franchise.getId())) {
                throw FranchiseService.orderConflict();
            }
        }
    }

    private static boolean metadataChanged(Movie movie, ValidatedMovie input, List<ResolvedCredit> credits,
                                           Set<UUID> genres) {
        if (!movie.getTitle().equals(input.title()) || !movie.getSlug().equals(input.slug())
                || !movie.getDescription().equals(input.description())
                || !Objects.equals(movie.getReleaseYear(), input.releaseYear())
                || movie.getMaturityRating() != input.maturityRating() || movie.getStatus() != input.status()
                || !Objects.equals(movie.getPartLabel(), input.partLabel())
                || movie.getContentType() != input.contentType()
                || input.roleSupplied() && movie.getFranchiseRole() != input.franchiseRole()
                || input.expectationSupplied() && !Objects.equals(movie.getExpectedEpisodeCount(),
                        input.expectedEpisodeCount())
                || !genres.equals(Set.copyOf(input.genreIds())) || movie.getCredits().size() != credits.size()) {
            return true;
        }
        for (int position = 0; position < credits.size(); position++) {
            var current = movie.getCredits().get(position);
            var next = credits.get(position);
            if (next.person() == null || !current.getPerson().getId().equals(next.person().getId())
                    || current.getRole() != next.role()) {
                return true;
            }
        }
        return false;
    }

    private record SearchSources(String title, String description, Integer year, String partLabel,
                                 Set<UUID> genres, Set<IndexedCredit> credits) {
        static SearchSources of(Movie movie) {
            return new SearchSources(movie.getTitle(), movie.getDescription(), movie.getReleaseYear(),
                    movie.getPartLabel(),
                    movie.getGenres().stream().map(Genre::getId).collect(Collectors.toSet()),
                    movie.getCredits().stream().map(credit -> new IndexedCredit(credit.getPerson().getId(),
                            credit.getRole())).collect(Collectors.toSet()));
        }
    }

    private record IndexedCredit(UUID personId, CreditRole role) {
    }

    private void assignGenresAndCredits(Movie movie, List<Genre> genres, List<ResolvedCredit> credits) {
        List<CreditAssignment> assignments = assignmentResolver.assignCredits(credits);
        movie.replaceGenres(genres);
        movie.replaceCredits(assignments);
        movieRepository.flush();
    }

    /**
     * The catalog visibility check (ADR-009, {@code SECURITY.md#title-and-episode-visibility}): returns the
     * movie when the visibility includes its status. A missing movie and a movie the caller may
     * not see raise the same {@link MovieNotFoundException}, so the response never reveals that a
     * {@code DRAFT} or {@code ARCHIVED} movie exists. Other modules reuse this check with
     * {@link MovieVisibility#PUBLISHED_ONLY} instead of testing the status themselves.
     *
     * @throws MovieNotFoundException 404 {@code TITLE_NOT_FOUND}
     */
    @Transactional(readOnly = true)
    public MovieDetail getMovie(UUID movieId, MovieVisibility visibility) {
        return detail(findVisible(movieId, visibility), visibility);
    }

    private MovieDetail detail(Movie movie, MovieVisibility visibility) {
        var franchise = reference(movie, franchises(List.of(movie), visibility));
        if (movie.getContentType() == ContentType.MOVIE) {
            String videoStatus = visibility == MovieVisibility.PUBLISHED_ONLY
                    ? videoStatusLookup.viewerVideoStatus(movie.getId()) : videoStatusLookup.videoStatus(movie.getId());
            return MovieMapper.toDetail(movie, videoStatus,
                    VideoStatusLookup.Availability.singleEpisode(videoStatus), franchise);
        }
        var availability = videoStatusLookup.titleAvailability(List.of(movie.getId()), visibility.statuses());
        return MovieMapper.toDetail(movie, null,
                availability.getOrDefault(movie.getId(), VideoStatusLookup.Availability.EMPTY), franchise);
    }

    /** Checks catalog visibility without mapping detail or looking up video status. */
    @Transactional(readOnly = true)
    public void requireVisible(UUID movieId, MovieVisibility visibility) {
        findVisible(movieId, visibility);
    }

    private Movie findVisible(UUID movieId, MovieVisibility visibility) {
        Objects.requireNonNull(movieId, "movieId");
        Objects.requireNonNull(visibility, "visibility");
        return movieRepository.findById(movieId)
                .filter(found -> visibility.includes(found.getStatus()))
                .orElseThrow(MovieNotFoundException::new);
    }

    /**
     * Batch summaries in the caller's id order. Missing or newly hidden movies are omitted;
     * visibility is checked again by the batch query. Genres and video statuses use the same
     * fixed-cost mapping as the catalog's paged lists.
     */
    @Transactional(readOnly = true)
    public List<MovieSummary> summaries(List<UUID> movieIds, MovieVisibility visibility) {
        Objects.requireNonNull(movieIds, "movieIds");
        Objects.requireNonNull(visibility, "visibility");
        if (movieIds.isEmpty()) {
            return List.of();
        }
        // Fetch visible franchises with the titles so batch cost stays constant even for mixed shelves.
        Map<UUID, Movie> visible = new HashMap<>();
        Map<UUID, Franchise> franchises = new HashMap<>();
        for (var row : movieRepository.findSummaryRows(movieIds, visibility.statuses())) {
            visible.put(row.getMovie().getId(), row.getMovie());
            Franchise franchise = row.getFranchise();
            if (franchise != null) {
                franchises.put(franchise.getId(), franchise);
            }
        }
        List<Movie> ordered = movieIds.stream().map(visible::get).filter(Objects::nonNull).toList();
        return toSummaries(new PageImpl<>(ordered), visibility, franchises).getContent();
    }

    /**
     * User-facing list: {@code PUBLISHED} movies only, for every role.
     *
     * @param genre       genre name or slug to filter by, as received, or null for every genre. It
     *                    is normalized with the slug rule and matched against the genre slug; an
     *                    unknown genre yields an empty page.
     * @param releaseYear release year to filter by, or null for every year
     * @param page        zero-based page index, at most {@value #MAX_PAGE}
     * @param size        page size, from 1 to {@value #MAX_PAGE_SIZE}
     * @throws CatalogValidationException 400 {@code VALIDATION_ERROR} if the genre is empty, longer
     *                                    than the contract allows or has an empty slug
     * @throws IllegalArgumentException   if the page or size is outside the contract range; the API
     *                                    layer validates them first
     */
    @Transactional(readOnly = true)
    public Page<MovieSummary> listPublished(String genre, Integer releaseYear, int page, int size, MovieSort sort) {
        String genreSlug = NameRequestValidator.genreFilterSlug(genre);
        return toSummaries(movieRepository.findPublished(genreSlug, releaseYear, pageRequest(page, size, sort)),
                MovieVisibility.PUBLISHED_ONLY);
    }

    /**
     * Admin list in any status.
     *
     * @param status the status to list, or null for every status
     * @param page   zero-based page index, at most {@value #MAX_PAGE}
     * @param size   page size, from 1 to {@value #MAX_PAGE_SIZE}
     * @throws IllegalArgumentException if the page or size is outside the contract range; the API
     *                                  layer validates them first
     */
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Page<MovieSummary> listForAdmin(MovieStatus status, int page, int size, MovieSort sort) {
        Pageable pageable = pageRequest(page, size, sort);
        Page<Movie> movies = status == null
                ? movieRepository.findAll(pageable)
                : movieRepository.findByStatus(status, pageable);
        return toSummaries(movies, MovieVisibility.ANY_STATUS);
    }

    /**
     * The one mapping path of movie lists: reads genres and video statuses for the whole page,
     * then maps each movie, so the number of statements does not grow with the page size. Every
     * list of {@link MovieSummary} goes through it. An empty page reads nothing more.
     */
    Page<MovieSummary> toSummaries(Page<Movie> movies, MovieVisibility visibility) {
        return toSummaries(movies, visibility, franchises(movies.getContent(), visibility));
    }

    private Page<MovieSummary> toSummaries(Page<Movie> movies, MovieVisibility visibility,
                                            Map<UUID, Franchise> franchises) {
        List<UUID> movieIds = movies.map(Movie::getId).getContent();
        Map<UUID, List<Genre>> genresByMovie = movies.isEmpty()
                ? Map.of()
                : movieRepository.findGenreAssignments(movieIds).stream()
                        .collect(Collectors.groupingBy(
                                MovieGenreAssignment::movieId,
                                Collectors.mapping(MovieGenreAssignment::genre, Collectors.toList())
                        ));
        var availability = movies.isEmpty() ? Map.<UUID, VideoStatusLookup.Availability>of()
                : videoStatusLookup.titleAvailability(movieIds, visibility.statuses());
        return movies.map(movie -> {
            var counts = availability.getOrDefault(movie.getId(), VideoStatusLookup.Availability.EMPTY);
            return MovieMapper.toSummary(movie, genresByMovie.getOrDefault(movie.getId(), List.of()),
                    counts, reference(movie, franchises), new MovieSummary.Artwork(counts.poster()));
        });
    }

    /**
     * Archives a movie in any status (soft delete). Idempotent: archiving an archived movie
     * succeeds and changes nothing.
     *
     * @throws MovieNotFoundException 404 {@code TITLE_NOT_FOUND}
     */
    @Transactional
    public void archive(UUID movieId, String expectedVersion) {
        Objects.requireNonNull(movieId, "movieId");
        Movie movie = movieRepository.findForUpdateById(movieId).orElseThrow(MovieNotFoundException::new);
        CatalogVersions.require(movie.getEditVersion(), expectedVersion);
        if (movie.getStatus() != MovieStatus.ARCHIVED) {
            movie.archive(clock.instant());
            movie.advanceEditVersion();
        }
    }

    private Map<UUID, Franchise> lockMembership(UUID previous, UUID requested) {
        return Stream.of(previous, requested).filter(Objects::nonNull).distinct().sorted()
                .map(id -> movieRepository.lockFranchise(id).orElseThrow(FranchiseService::notFound))
                .collect(Collectors.toMap(Franchise::getId, franchise -> franchise));
    }

    private Map<UUID, Franchise> franchises(List<Movie> movies, MovieVisibility visibility) {
        List<UUID> ids = movies.stream().map(Movie::getFranchiseId).filter(Objects::nonNull).distinct().toList();
        if (ids.isEmpty()) {
            return Map.of();
        }
        return movieRepository.findVisibleFranchises(ids, visibility.statuses()).stream()
                .collect(Collectors.toMap(Franchise::getId, franchise -> franchise));
    }

    private static FranchiseReference reference(Movie movie, Map<UUID, Franchise> franchises) {
        if (movie.getFranchiseId() == null) {
            return null;
        }
        Franchise franchise = franchises.get(movie.getFranchiseId());
        return franchise == null ? null
                : new FranchiseReference(franchise.getId(), franchise.getName(), movie.getFranchiseOrder(),
                        Long.toString(franchise.getTitleOrderVersion()));
    }

    private static Pageable pageRequest(int page, int size, MovieSort sort) {
        Objects.requireNonNull(sort, "sort");
        return CatalogPaging.pageRequest(page, size, sort.sort());
    }

    /**
     * Flushes the title and translates its known unique constraints into their API conflicts.
     */
    private static Movie flushTitle(Supplier<Movie> write) {
        try {
            return write.get();
        } catch (DataIntegrityViolationException exception) {
            if (isViolationOf(exception, CatalogConstraints.TITLES_SLUG)) {
                throw new MovieSlugConflictException();
            }
            if (isViolationOf(exception, CatalogConstraints.TITLES_FRANCHISE_ORDER)) {
                throw FranchiseService.orderConflict();
            }
            throw exception;
        }
    }
}
