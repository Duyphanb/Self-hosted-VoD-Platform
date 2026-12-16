package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.SimilarTitlesReader.Match;
import com.vodplatform.search.SimilarTitlesResponse.Item;
import java.util.ArrayList;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class SimilarTitlesService {
    private final SimilarTitlesReader reader;
    private final MovieService catalog;

    public SimilarTitlesService(SimilarTitlesReader reader, MovieService catalog) {
        this.reader = reader;
        this.catalog = catalog;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public SimilarTitlesResponse find(UUID titleId, int size) {
        var visibility = MovieVisibility.PUBLISHED_ONLY;
        var matches = reader.find(titleId, size, visibility);
        var ids = matches.stream().map(Match::id).toList();
        // The batch preserves input order and cannot lose a visible title within this snapshot.
        var summaries = catalog.summaries(ids, visibility);
        if (summaries.size() != matches.size()) {
            throw new IllegalStateException("Similar title missing from the catalog snapshot");
        }
        var items = new ArrayList<Item>(matches.size());
        for (int i = 0; i < matches.size(); i++) {
            items.add(new Item(MovieSummaryResponse.of(summaries.get(i)), matches.get(i).reasons()));
        }
        return new SimilarTitlesResponse(items);
    }
}
