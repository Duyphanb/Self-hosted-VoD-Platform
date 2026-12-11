package com.vodplatform.search;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.service.MovieService;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import tools.jackson.databind.JsonNode;

public record SearchRequest(
        String q,
        String genre,
        @Min(MovieService.MIN_RELEASE_YEAR) @Max(MovieService.MAX_RELEASE_YEAR) Integer year,
        ContentType type
) {
    @JsonCreator(mode = JsonCreator.Mode.PROPERTIES)
    static SearchRequest fromJson(@JsonProperty("q") JsonNode query, @JsonProperty("genre") String genre,
                                  @JsonProperty("year") Integer year, @JsonProperty("type") ContentType type) {
        return new SearchRequest(readQuery(query), genre, year, type);
    }

    static String readQuery(JsonNode query) {
        if (query == null || query.isNull()) {
            return null;
        }
        if (!query.isTextual()) {
            throw new IllegalArgumentException("q must be a JSON string");
        }
        return query.asString();
    }
}
