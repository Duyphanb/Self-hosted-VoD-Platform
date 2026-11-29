package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.MaturityRating;
import com.vodplatform.catalog.persistence.MovieStatus;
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
 * @param genres        genre names ordered by genre slug
 * @param averageRating null until ratings are implemented
 * @param videoStatus   READY if a READY asset exists, otherwise the newest asset's status by
 *                      {@code (created_at, id)}; null when the movie has no video asset
 * @param people        credits in display order ({@code sort_order})
 * @param userRating    the caller's rating; null until ratings are implemented
 * @param inWatchlist   whether the movie is on the caller's watchlist; false until the watchlist
 *                      is implemented
 */
public record MovieDetailResponse(
        UUID id,
        String title,
        String slug,
        String description,
        Integer releaseYear,
        String posterUrl,
        List<String> genres,
        Double averageRating,
        MovieStatus status,
        ContentType contentType,
        String partLabel,
        int episodeCount,
        int playableEpisodeCount,
        String availability,
        @JsonInclude(JsonInclude.Include.NON_NULL) EpisodeSummary episode,
        MaturityRating maturityRating,
        List<CreditedPerson> people,
        Integer userRating,
        boolean inWatchlist,
        @JsonInclude(JsonInclude.Include.NON_NULL) FranchiseReference franchise
) {

    public MovieDetailResponse {
        genres = List.copyOf(genres);
        people = List.copyOf(people);
    }

    /**
     * The response for a catalog detail, with the fields owned by modules that do not exist yet
     * set to null, or false for {@code inWatchlist}.
     */
    public static MovieDetailResponse of(MovieDetail detail) {
        Objects.requireNonNull(detail, "detail");
        return of(detail, detail.episode());
    }

    /** The viewer response: the film episode carries the caller's progress and no admin-only status. */
    public static MovieDetailResponse of(MovieDetail detail, EpisodeSummary.Progress progress) {
        Objects.requireNonNull(detail, "detail");
        var stored = detail.episode();
        var episode = stored == null ? null : new EpisodeSummary(stored.id(), stored.titleId(), stored.ordinal(),
                stored.displayLabel(), stored.name(), stored.videoStatus(), progress);
        return of(detail, episode);
    }

    private static MovieDetailResponse of(MovieDetail detail, EpisodeSummary episode) {
        var availability = detail.availability();
        return new MovieDetailResponse(
                detail.id(),
                detail.title(),
                detail.slug(),
                detail.description(),
                detail.releaseYear(),
                null,
                detail.genres(),
                null,
                detail.status(),
                detail.contentType(),
                detail.partLabel(),
                availability.episodes(),
                availability.playableEpisodes(),
                availability.label(),
                episode,
                detail.maturityRating(),
                detail.people(),
                null,
                false,
                detail.franchise()
        );
    }
}
