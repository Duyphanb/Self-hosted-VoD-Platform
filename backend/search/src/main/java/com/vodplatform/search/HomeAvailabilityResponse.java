package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import java.util.List;
import java.util.UUID;

public record HomeAvailabilityResponse(List<Item> items) {
    public record Item(MovieSummaryResponse title, List<Episode> episodes, int remainingEpisodeCount) {
    }

    public record Episode(UUID episodeId, String displayLabel) {
    }
}
