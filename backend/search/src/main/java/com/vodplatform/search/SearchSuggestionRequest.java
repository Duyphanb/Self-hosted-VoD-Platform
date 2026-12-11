package com.vodplatform.search;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonProperty;
import tools.jackson.databind.JsonNode;

public record SearchSuggestionRequest(String q) {
    @JsonCreator(mode = JsonCreator.Mode.PROPERTIES)
    static SearchSuggestionRequest fromJson(@JsonProperty("q") JsonNode query) {
        return new SearchSuggestionRequest(SearchRequest.readQuery(query));
    }
}
