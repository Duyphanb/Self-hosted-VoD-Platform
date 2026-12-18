package com.vodplatform.search;

import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.search.SimilarTitlesResponse.Reasons;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class SimilarTitlesReader {
    private static final String SELECT = """
            WITH subject AS (
                SELECT t.id, f.id AS franchise_id
                FROM titles t
                LEFT JOIN franchises f ON f.id = t.franchise_id AND f.status IN (:statuses)
                WHERE t.id = :subject AND t.status IN (:statuses)
            ),
            playable AS (%s),
            %s
            SELECT ranked.id, ranked.genres, ranked.people
            FROM subject LEFT JOIN ranked ON ranked.part_rank = 1
            ORDER BY %s
            LIMIT :size
            """.formatted(SimilarTitlesSql.PLAYABLE, SimilarTitlesSql.RANKING, SimilarTitlesSql.ORDER);

    private final JdbcClient jdbc;

    public SimilarTitlesReader(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    record Match(UUID id, Reasons reasons) {
    }

    List<Match> find(UUID subject, int size, MovieVisibility visibility) {
        return jdbc.sql(SELECT)
                .param("subject", subject)
                .param("statuses", visibility.statuses().stream().map(Enum::name).toList())
                .param("size", size)
                .query(SimilarTitlesReader::matches);
    }

    private static List<Match> matches(ResultSet rows) throws SQLException {
        // The outer join emits one null candidate for a visible subject with no matches.
        if (!rows.next()) {
            throw new MovieNotFoundException();
        }
        List<Match> matches = new ArrayList<>();
        do {
            UUID id = rows.getObject("id", UUID.class);
            if (id != null) {
                matches.add(new Match(id, reasons(rows)));
            }
        } while (rows.next());
        return matches;
    }

    static Reasons reasons(ResultSet rows) throws SQLException {
        return new Reasons(names(rows, "genres"), names(rows, "people"));
    }

    private static List<String> names(ResultSet row, String column) throws SQLException {
        var array = row.getArray(column);
        return array == null ? List.of() : List.of((String[]) array.getArray());
    }
}
