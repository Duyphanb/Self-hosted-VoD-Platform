package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.MaturityRating;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.TitleLibraryState.State;
import java.math.BigDecimal;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * A movie detail as the API returns it ({@code MovieDetail} in the API contract): the catalog
 * fields of a {@link MovieDetail} plus the fields owned by other modules. {@code playbackProgress}
 * is omitted, as the contract specifies when the caller has no saved progress, which is always
 * the case until playback progress is implemented.
 *
 * @param posterUrl     always null: posters are deferred (ERD {@code poster_object_key})
 * @param genres        genre references for admin or names for viewers, ordered by slug
 * @param videoStatus   READY if a READY asset exists, otherwise the newest asset's status by
 *                      {@code (created_at, id)}; null when the movie has no video asset
 * @param people        credits in display order ({@code sort_order})
 * @param userRating    the caller's rating; null without a rating
 * @param libraryStatus the caller's tracking status, or null without an entry
 */
public record MovieDetailResponse<G, F>(
        UUID id,
        String title,
        String slug,
        String description,
        Integer releaseYear,
        String posterUrl,
        List<G> genres,
        MovieStatus status,
        ContentType contentType,
        String partLabel,
        int episodeCount,
        int playableEpisodeCount,
        String availability,
        @JsonInclude(JsonInclude.Include.NON_NULL) EpisodeSummary episode,
        Integer expectedEpisodeCount,
        MaturityRating maturityRating,
        List<CreditedPerson> people,
        BigDecimal userRating,
        String libraryStatus,
        @JsonInclude(JsonInclude.Include.NON_NULL) F franchise
) {

    public MovieDetailResponse {
        genres = List.copyOf(genres);
        people = List.copyOf(people);
    }

    /** New or hidden titles have no visible tracking state. */
    public static MovieDetailResponse<GenreResponse, AdminFranchise> of(MovieDetail detail) {
        return forAdmin(detail, new State(null, null));
    }

    /** Keep the administrative episode status and leave playback progress null. */
    public record AdminFranchise(UUID id, String name, int order, String orderVersion) {
    }

    public static MovieDetailResponse<GenreResponse, AdminFranchise> forAdmin(MovieDetail detail, State state) {
        Objects.requireNonNull(detail, "detail");
        var member = detail.franchise();
        var reference = member == null ? null : new AdminFranchise(
                member.id(), member.name(), member.order(), member.orderVersion());
        return of(detail, detail.episode(), state, detail.genreAssignments(), reference);
    }

    /** The viewer response: the film episode carries the caller's progress and no admin-only status. */
    public static MovieDetailResponse<String, FranchiseReference> of(
            MovieDetail detail, EpisodeSummary.Progress progress, State state) {
        Objects.requireNonNull(detail, "detail");
        var stored = detail.episode();
        var episode = stored == null ? null : new EpisodeSummary(stored.id(), stored.titleId(), stored.ordinal(),
                stored.displayLabel(), stored.name(), stored.videoStatus(), progress);
        return of(detail, episode, state, detail.genres(), detail.franchise());
    }

    private static <G, F> MovieDetailResponse<G, F> of(MovieDetail detail, EpisodeSummary episode, State state,
                                                        List<G> genres, F franchise) {
        var availability = detail.availability();
        return new MovieDetailResponse<>(
                detail.id(),
                detail.title(),
                detail.slug(),
                detail.description(),
                detail.releaseYear(),
                null,
                genres,
                detail.status(),
                detail.contentType(),
                detail.partLabel(),
                availability.episodes(),
                availability.playableEpisodes(),
                availability.label(),
                episode,
                detail.expectedEpisodeCount(),
                detail.maturityRating(),
                detail.people(),
                state.rating(),
                state.status(),
                franchise
        );
    }
}
