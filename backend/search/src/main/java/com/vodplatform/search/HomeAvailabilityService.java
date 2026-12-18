package com.vodplatform.search;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.HomeAvailabilityReader.Card;
import com.vodplatform.search.HomeAvailabilityResponse.Item;
import java.util.ArrayList;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class HomeAvailabilityService {
    private final HomeAvailabilityReader reader;
    private final MovieService catalog;

    public HomeAvailabilityService(HomeAvailabilityReader reader, MovieService catalog) {
        this.reader = reader;
        this.catalog = catalog;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public HomeAvailabilityResponse find(String tab, int size) {
        var visibility = MovieVisibility.PUBLISHED_ONLY;
        var cards = reader.select(tab, size, visibility);
        var summaries = catalog.summaries(cards.stream().map(Card::id).toList(), visibility);
        if (summaries.size() != cards.size()) {
            throw new IllegalStateException("Available title missing from the catalog snapshot");
        }
        var items = new ArrayList<Item>(cards.size());
        for (int i = 0; i < cards.size(); i++) {
            var card = cards.get(i);
            items.add(new Item(MovieSummaryResponse.of(summaries.get(i)), card.episodes(), card.remaining()));
        }
        return new HomeAvailabilityResponse(items);
    }
}
