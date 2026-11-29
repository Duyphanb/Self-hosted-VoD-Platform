package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import java.util.List;

public record SearchResponse(String query, boolean approximate, List<SearchHit> items, PageMeta page) {
    public record SearchHit(MovieSummaryResponse title, String matchedName) {
    }
}
