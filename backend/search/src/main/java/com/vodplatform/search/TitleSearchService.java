package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.catalog.service.NameRequestValidator;
import com.vodplatform.search.SearchResponse.SearchHit;
import com.vodplatform.search.TitleSearchReader.Selection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class TitleSearchService {
    private static final MovieVisibility VISIBILITY = MovieVisibility.PUBLISHED_ONLY;

    private final TitleSearchReader reader;
    private final MovieService catalog;

    public TitleSearchService(TitleSearchReader reader, MovieService catalog) {
        this.reader = reader;
        this.catalog = catalog;
    }

    // Both the ranked page (including its count) and the catalog's batch read see the same snapshot.
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public SearchResponse find(SearchRequest request, int page, int size) {
        SearchQuery query = SearchQuery.parse(request.q());
        String genreSlug = NameRequestValidator.genreFilterSlug(request.genre());
        if (!query.searchable()) {
            return new SearchResponse(query.text(), false, List.of(), new PageMeta(page, size, 0, 0));
        }
        var ranked = reader.find(query, genreSlug, request.year(), request.type(), VISIBILITY, page, size);
        boolean approximate = false;
        if (ranked.total() == 0 && query.allowsTypoFallback()) {
            ranked = reader.findApproximate(query, genreSlug, request.year(), request.type(), VISIBILITY, page, size);
            approximate = ranked.total() > 0;
        }
        List<UUID> ids = ranked.items().stream().map(Selection::titleId).toList();
        Map<UUID, MovieSummaryResponse> summaries = catalog.summaries(ids, VISIBILITY).stream()
                .collect(Collectors.toMap(summary -> summary.id(), MovieSummaryResponse::of));
        List<SearchHit> hits = ranked.items().stream()
                .map(hit -> new SearchHit(Objects.requireNonNull(summaries.get(hit.titleId()),
                        "Ranked title missing from the catalog snapshot"), hit.matchedName()))
                .toList();
        int pages = Math.toIntExact((ranked.total() + size - 1) / size);
        return new SearchResponse(query.text(), approximate, hits, new PageMeta(page, size, ranked.total(), pages));
    }
}
