package com.vodplatform.catalog.dto;

import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.VideoStatusLookup.Availability;
import java.util.List;
import java.util.UUID;

/**
 * Catalog fields of a movie list item ({@code MovieSummary} in the API contract). Fields owned by
 * other modules, such as the poster URL and average rating, are added by the API
 * layer ({@link MovieSummaryResponse}).
 *
 * @param genres genre names ordered by genre slug
 * @param availability Visible episode counts and title availability
 */
public record MovieSummary(
        UUID id,
        String title,
        String slug,
        String description,
        Integer releaseYear,
        List<String> genres,
        MovieStatus status,
        ContentType contentType,
        String partLabel,
        Availability availability,
        FranchiseReference franchise,
        Artwork artwork,
        long editVersion
) {
    /** A projected poster may be null in either scope. Omit the wrapper only for unprojected artwork. */
    public record Artwork(ImageDescriptor posterImage) {}

    public MovieSummary(UUID id, String title, String slug, String description, Integer releaseYear,
                        List<String> genres, MovieStatus status, ContentType contentType, String partLabel,
                        Availability availability) {
        this(id, title, slug, description, releaseYear, genres, status, contentType, partLabel,
                availability, null, new Artwork(availability.poster()), 0);
    }

    public MovieSummary {
        genres = List.copyOf(genres);
    }

}
