package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.RecommendationReader.Candidate;
import com.vodplatform.search.RecommendationResponse.Item;
import com.vodplatform.search.RecommendationResponse.Kind;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class RecommendationService {
    private final RecommendationReader reader;
    private final MovieService catalog;

    public RecommendationService(RecommendationReader reader, MovieService catalog) {
        this.reader = reader;
        this.catalog = catalog;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public RecommendationResponse find(UUID viewer) {
        var visibility = MovieVisibility.PUBLISHED_ONLY;
        var selection = reader.select(viewer, visibility);
        var candidates = selection.candidates();
        if (candidates.isEmpty() || (candidates.size() < 3 && candidates.getFirst().kind() != Kind.NEXT_PART)) {
            return new RecommendationResponse(null, List.of());
        }
        var ids = candidates.stream().map(Candidate::id).toList();
        var summaries = catalog.summaries(ids, visibility);
        if (summaries.size() != candidates.size()) {
            throw new IllegalStateException("Recommended title missing from the catalog snapshot");
        }
        var items = new ArrayList<Item>(candidates.size());
        for (int i = 0; i < candidates.size(); i++) {
            var candidate = candidates.get(i);
            items.add(new Item(candidate.kind(), MovieSummaryResponse.of(summaries.get(i)), candidate.reasons()));
        }
        return new RecommendationResponse(selection.seed(), items);
    }
}
