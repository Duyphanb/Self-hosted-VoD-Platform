package com.vodplatform.search;

import com.vodplatform.catalog.service.CatalogPaging;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class SearchController {
    private final TitleSearchService search;

    public SearchController(TitleSearchService search) {
        this.search = search;
    }

    @PostMapping("/api/v1/search/suggestions")
    public SearchSuggestionResponse suggest(@RequestBody SearchSuggestionRequest request) {
        return search.suggest(request);
    }

    @PostMapping("/api/v1/search")
    public SearchResponse search(
            @Valid @RequestBody SearchRequest request,
            @RequestParam(name = "page", defaultValue = "0")
            @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(name = "size", defaultValue = "" + CatalogPaging.DEFAULT_PAGE_SIZE)
            @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size
    ) {
        return search.find(request, page, size);
    }
}
