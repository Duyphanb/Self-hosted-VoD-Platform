package com.vodplatform.catalog.web;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.vodplatform.catalog.dto.ImageDescriptor;
import com.vodplatform.catalog.service.ImageCatalog;
import com.vodplatform.catalog.dto.GenreResponse;
import com.vodplatform.catalog.dto.MovieDetail;
import com.vodplatform.catalog.dto.FranchiseReference;
import com.vodplatform.catalog.dto.MovieDetailResponse.AdminFranchise;
import com.vodplatform.catalog.service.CatalogVersions;
import com.vodplatform.catalog.dto.MovieDetailResponse;
import com.vodplatform.catalog.dto.MoviePageResponse;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.exception.EpisodeNotFoundException;
import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.persistence.FranchiseRole;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.BrowseService;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.catalog.service.EpisodeProgressLookup;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.catalog.service.TitleLibraryState;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Title endpoints (ADR-013 D11): the viewer list and detail under {@code /api/v1/titles} and the admin
 * detail and writes under {@code /api/v1/admin/titles}.
 *
 * <p>Viewer routes apply published visibility for every role. Browse evaluates personal filters
 * and rating orders for the authenticated viewer only (ADR-013 D15).
 *
 * <p>The admin detail, create, update and archive require {@code ROLE_ADMIN} and manage titles in every
 * status. The {@code /api/v1/admin/**} URL rule authorizes them first, before the path variable and body
 * are bound, so any other caller gets 403 even for an invalid body or a missing title;
 * {@code @PreAuthorize} is the second layer. {@link MovieService} validates the body and reports every
 * problem as 400 {@code VALIDATION_ERROR}, a slug used by another title as 409
 * {@code TITLE_SLUG_CONFLICT}, and a missing title as 404 {@code TITLE_NOT_FOUND}. Archive is a soft
 * delete and idempotent.
 */
@RestController
public class MovieController {
    private final MovieService movieService;
    private final EpisodeProgressLookup progress;
    private final TitleLibraryState library;
    private final BrowseService browse;
    private final ImageCatalog images;

    public MovieController(MovieService movieService, EpisodeProgressLookup progress,
                           TitleLibraryState library, BrowseService browse, ImageCatalog images) {
        this.images = images;
        this.movieService = movieService;
        this.progress = progress;
        this.library = library;
        this.browse = browse;
    }

    @GetMapping("/api/v1/titles")
    public ResponseEntity<MoviePageResponse> list(
            Authentication authentication, @RequestParam MultiValueMap<String, String> params,
            @RequestParam(name = "page", defaultValue = "0")
            @Min(value = 0, message = CatalogParameters.PAGE_RANGE)
            @Max(value = CatalogPaging.MAX_PAGE, message = CatalogParameters.PAGE_RANGE) int page,
            @RequestParam(name = "size", defaultValue = "" + CatalogPaging.DEFAULT_PAGE_SIZE)
            @Min(value = 1, message = CatalogParameters.SIZE_RANGE)
            @Max(value = CatalogPaging.MAX_PAGE_SIZE, message = CatalogParameters.SIZE_RANGE) int size,
            @RequestParam(name = "genre", required = false) String genre,
            @RequestParam(name = "year", required = false)
            @Min(value = MovieService.MIN_RELEASE_YEAR, message = CatalogParameters.YEAR_RANGE)
            @Max(value = MovieService.MAX_RELEASE_YEAR, message = CatalogParameters.YEAR_RANGE) Integer year,
            @RequestParam(name = "sort", defaultValue = "latest") String sort
    ) {
        var viewer = UUID.fromString(authentication.getName());
        var result = browse.list(viewer, params, genre, year, sort, page, size);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(MoviePageResponse.of(result));
    }

    @GetMapping("/api/v1/titles/genre-options")
    public List<GenreResponse> genreOptions() {
        return browse.genreOptions();
    }

    @GetMapping("/api/v1/titles/{titleId}")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public ResponseEntity<ViewerTitleDetail> get(@PathVariable UUID titleId, Authentication authentication) {
        var title = movieService.getMovie(titleId, MovieVisibility.PUBLISHED_ONLY);
        var episode = title.episode();
        UUID viewer = UUID.fromString(authentication.getName());
        try {
            var saved = episode == null ? null : progress.find(viewer, episode.id());
            var detail = MovieDetailResponse.of(title, saved, library.find(viewer, titleId));
            var art = images.project(java.util.List.of(titleId), "poster", "backdrop");
            return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                    .body(new ViewerTitleDetail(detail, progress.completedPlayable(viewer, titleId),
                            art.get(new ImageCatalog.Slot(titleId, "poster")),
                            art.get(new ImageCatalog.Slot(titleId, "backdrop"))));
        } catch (EpisodeNotFoundException hiddenMeanwhile) {
            // The title was hidden after it was read: answer as the title endpoint does.
            throw new MovieNotFoundException();
        }
    }

    @GetMapping("/api/v1/admin/titles/{titleId}")
    @PreAuthorize("hasRole('ADMIN')")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public AdminTitleDetail adminGet(@PathVariable UUID titleId, Authentication authentication) {
        return adminDetail(movieService.getMovie(titleId, MovieVisibility.ANY_STATUS), authentication);
    }

    public record ViewerTitleDetail(@JsonUnwrapped MovieDetailResponse<String, FranchiseReference> detail,
                                    int completedPlayableEpisodeCount,
                                    ImageDescriptor posterImage, ImageDescriptor backdropImage) {
    }

    public record AdminTitleDetail(@JsonUnwrapped MovieDetailResponse<GenreResponse, AdminFranchise> detail,
                                   String version, FranchiseRole franchiseRole,
                                   ImageDescriptor posterImage, ImageDescriptor backdropImage) {
    }

    private AdminTitleDetail adminDetail(MovieDetail detail, Authentication authentication) {
        var response = detail.status() == MovieStatus.PUBLISHED
                ? MovieDetailResponse.forAdmin(detail,
                        library.find(UUID.fromString(authentication.getName()), detail.id()))
                : MovieDetailResponse.of(detail);
        var art = images.adminArtwork(detail.id());
        return new AdminTitleDetail(response, Long.toString(detail.editVersion()), detail.franchiseRole(),
                art.get(new ImageCatalog.Slot(detail.id(), "poster")),
                art.get(new ImageCatalog.Slot(detail.id(), "backdrop")));
    }

    @PostMapping("/api/v1/admin/titles")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<AdminTitleDetail> create(@RequestBody UpsertMovieRequest request) {
        var detail = movieService.create(request);
        var response = new AdminTitleDetail(MovieDetailResponse.of(detail), Long.toString(detail.editVersion()),
                detail.franchiseRole(), null, null);
        return ResponseEntity.status(HttpStatus.CREATED).body(response);
    }

    /**
     * Full replacement of a movie in any status; {@code DRAFT} or {@code PUBLISHED} restores an
     * archived movie.
     */
    @PutMapping("/api/v1/admin/titles/{titleId}")
    @PreAuthorize("hasRole('ADMIN')")
    public AdminTitleDetail update(@PathVariable UUID titleId, @RequestBody UpsertMovieRequest request,
                                   Authentication authentication) {
        return adminDetail(movieService.update(titleId, request), authentication);
    }

    /**
     * Archives a movie in any status (soft delete); archiving an archived movie also returns 204.
     */
    @DeleteMapping("/api/v1/admin/titles/{titleId}")
    @PreAuthorize("hasRole('ADMIN')")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void archive(@PathVariable UUID titleId, jakarta.servlet.http.HttpServletRequest request) {
        movieService.archive(titleId, CatalogVersions.query(request, "expectedVersion", true));
    }
}
