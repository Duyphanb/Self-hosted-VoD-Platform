package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import java.util.List;

public record SimilarTitlesResponse(List<Item> items) {
    public record Item(MovieSummaryResponse title, Reasons reasons) {
    }

    public record Reasons(List<String> genres, List<String> people) {
    }
}
