package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.GenreResponse;
import com.vodplatform.catalog.dto.MovieSummary;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class BrowseService {
    private final JdbcClient jdbc;
    private final MovieService movies;

    public BrowseService(JdbcClient jdbc, MovieService movies) {
        this.jdbc = jdbc;
        this.movies = movies;
    }

    public Page<MovieSummary> list(UUID viewer, Map<String, List<String>> params, String genre, Integer year,
                                   String sort, int page, int size) {
        var paging = CatalogPaging.pageRequest(page, size, Sort.unsorted());
        var query = BrowseQuery.of(viewer, BrowseFilters.parse(params, genre, year, sort));
        long total = jdbc.sql("SELECT count(*)" + query.from()).params(query.params()).query(Long.class).single();
        var ids = jdbc.sql("SELECT t.id" + query.from() + " ORDER BY " + query.order() + " LIMIT :size OFFSET :offset")
                .params(query.params()).param("size", size).param("offset", paging.getOffset())
                .query(UUID.class).list();
        return new PageImpl<>(movies.summaries(ids, MovieVisibility.PUBLISHED_ONLY), paging, total);
    }

    public List<GenreResponse> genreOptions() {
        return jdbc.sql("""
                SELECT g.id, g.name, g.slug FROM genres g
                WHERE EXISTS (SELECT 1 FROM title_genres tg JOIN titles t ON t.id = tg.title_id
                              WHERE tg.genre_id = g.id AND t.status IN (:visible))
                ORDER BY lower(g.name), g.id
                """).param("visible", BrowseQuery.VISIBLE).query(GenreResponse.class).list();
    }
}
