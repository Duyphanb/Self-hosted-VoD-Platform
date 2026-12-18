package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.search.SimilarTitlesResponse.Reasons;
import java.util.List;
import java.util.UUID;

public record RecommendationResponse(Seed seed, List<Item> items) {
    public record Seed(UUID titleId, String displayTitle, Reason reason) {
    }

    public enum Reason { RATED, WATCHED }

    public record Item(Kind kind, MovieSummaryResponse title, Reasons reasons) {
    }

    public enum Kind { NEXT_PART, SIMILAR }
}
