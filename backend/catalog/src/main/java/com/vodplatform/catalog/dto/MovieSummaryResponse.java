package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.MovieStatus;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * A movie list item as the API returns it ({@code MovieSummary} in the API contract): the catalog
 * fields of a {@link MovieSummary} plus the fields owned by other modules.
 *
 * @param posterUrl     always null: legacy field (ERD {@code poster_object_key})
 * @param genres        genre names ordered by genre slug
 * @param videoStatus   READY if a READY asset exists, otherwise the newest asset's status by
 *                      {@code (created_at, id)}; null when the movie has no video asset
 */
public record MovieSummaryResponse(
        UUID id,
        String title,
        String slug,
        String description,
        Integer releaseYear,
        String posterUrl,
        @com.fasterxml.jackson.annotation.JsonUnwrapped MovieSummary.Artwork artwork,
        List<String> genres,
        MovieStatus status,
        ContentType contentType,
        String partLabel,
        int episodeCount,
        int playableEpisodeCount,
        String availability,
        @JsonInclude(JsonInclude.Include.NON_NULL) FranchiseReference franchise
) {

    public MovieSummaryResponse {
        genres = List.copyOf(genres);
    }

    /**
     * The response for a catalog summary, with the fields owned by modules that do not exist yet
     * set to null.
     */
    public static MovieSummaryResponse of(MovieSummary summary) {
        Objects.requireNonNull(summary, "summary");
        return new MovieSummaryResponse(
                summary.id(),
                summary.title(),
                summary.slug(),
                summary.description(),
                summary.releaseYear(),
                null,
                summary.artwork(),
                summary.genres(),
                summary.status(),
                summary.contentType(),
                summary.partLabel(),
                summary.availability().episodes(),
                summary.availability().playableEpisodes(),
                summary.availability().label(),
                summary.franchise()
        );
    }
}
