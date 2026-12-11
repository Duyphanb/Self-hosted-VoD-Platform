package com.vodplatform.search;

import com.vodplatform.catalog.persistence.ContentType;
import java.util.List;
import java.util.UUID;

public record SearchSuggestionResponse(String query, List<SearchSuggestion> items) {
    public record SearchSuggestion(UUID titleId, String displayTitle, String matchedName, ContentType contentType,
                                   String partLabel, Integer releaseYear, String franchiseName) {
    }
}
