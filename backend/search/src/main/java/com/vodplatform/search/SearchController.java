package com.vodplatform.search;

import com.vodplatform.catalog.service.CatalogPaging;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Pattern;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class SearchController {
    private final TitleSearchService search;
    private final SimilarTitlesService similarTitles;
    private final RecommendationService recommendations;

    public SearchController(TitleSearchService search, SimilarTitlesService similarTitles,
            RecommendationService recommendations) {
        this.search = search;
        this.similarTitles = similarTitles;
        this.recommendations = recommendations;
    }

    @GetMapping("/api/v1/me/recommendations")
    public ResponseEntity<RecommendationResponse> recommendations(Authentication authentication) {
        var viewer = UUID.fromString(authentication.getName());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(recommendations.find(viewer));
    }

    @GetMapping("/api/v1/titles/{titleId}/similar")
    public SimilarTitlesResponse similar(
            @PathVariable UUID titleId,
            @RequestParam(name = "size", required = false)
            @Pattern(regexp = "0*([1-9]|1[0-9]|20)", message = "Size must be between 1 and 20") String size
    ) {
        // Spring's defaultValue would also accept an explicitly empty size.
        return similarTitles.find(titleId, size == null ? 12 : Integer.parseInt(size));
    }

    @PostMapping("/api/v1/search/suggestions")
    public SearchSuggestionResponse suggest(@RequestBody SearchSuggestionRequest request) {
        return search.suggest(request);
    }

    @PostMapping("/api/v1/search")
    public ResponseEntity<SearchResponse> search(
            Authentication authentication,
            @Valid @RequestBody SearchRequest request,
            @RequestParam(name = "page", defaultValue = "0")
            @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(name = "size", defaultValue = "" + CatalogPaging.DEFAULT_PAGE_SIZE)
            @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size
    ) {
        var viewer = UUID.fromString(authentication.getName());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(search.find(viewer, request, page, size));
    }
}
