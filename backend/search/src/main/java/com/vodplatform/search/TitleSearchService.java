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
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class TitleSearchService {
    private static final MovieVisibility VISIBILITY = MovieVisibility.PUBLISHED_ONLY;
    private static final int MAX_SUGGESTIONS = 5;

    private final TitleSearchReader reader;
    private final MovieService catalog;
    private final TransactionTemplate snapshot;

    public TitleSearchService(TitleSearchReader reader, MovieService catalog,
                              PlatformTransactionManager transactionManager) {
        this.reader = reader;
        this.catalog = catalog;
        this.snapshot = new TransactionTemplate(transactionManager);
        this.snapshot.setReadOnly(true);
        this.snapshot.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    public SearchResponse find(SearchRequest request, int page, int size) {
        SearchQuery query = SearchQuery.parse(request.q());
        String genreSlug = NameRequestValidator.genreFilterSlug(request.genre());
        // A query without a letter or digit is answered before any connection or transaction (ADR-015 D6).
        if (!query.searchable()) {
            return new SearchResponse(query.text(), false, List.of(), new PageMeta(page, size, 0, 0));
        }
        // Both the ranked page (including its count) and the catalog's batch read see the same snapshot.
        return snapshot.execute(status -> rankAndHydrate(query, genreSlug, request, page, size));
    }

    public SearchSuggestionResponse suggest(SearchSuggestionRequest request) {
        SearchQuery query = SearchQuery.parse(request.q());
        if (!query.searchable()) {
            return new SearchSuggestionResponse(query.text(), List.of());
        }
        return new SearchSuggestionResponse(query.text(), reader.suggest(query, VISIBILITY, MAX_SUGGESTIONS));
    }

    private SearchResponse rankAndHydrate(SearchQuery query, String genreSlug, SearchRequest request,
                                          int page, int size) {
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
