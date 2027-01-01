package com.vodplatform.catalog.editorial.viewer;

import com.vodplatform.catalog.dto.FranchiseReference;
import com.vodplatform.catalog.dto.ImageDescriptor;
import com.vodplatform.catalog.dto.MovieSummary;
import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.editorial.EditorialPage;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Chip;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Detail;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Page;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Pin;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Slide;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Summary;
import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.catalog.service.VideoStatusLookup.Availability;
import com.vodplatform.shared.error.ApiException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

@Repository
public class ViewerEditorialReader {
    private static final List<String> VISIBLE = MovieVisibility.PUBLISHED_ONLY.statuses().stream()
            .map(Enum::name).toList();

    private final JdbcClient jdbc;
    private final ObjectMapper mapper;

    public ViewerEditorialReader(JdbcClient jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    private JdbcClient.StatementSpec paged(String sql, EditorialPage page) {
        return jdbc.sql(sql).param("visible", VISIBLE).param("offset", page.offset()).param("size", page.size());
    }

    Page<Summary> directory(EditorialPage page) {
        return paged(EditorialSql.DIRECTORY, page).query(rows -> {
            var items = new ArrayList<Summary>();
            long total = 0;
            while (rows.next()) {
                total = rows.getLong("total");
                UUID id = rows.getObject("id", UUID.class);
                if (id == null) break;
                if (rows.getInt("rank") == 1) {
                    items.add(new Summary(id, rows.getString("name"), rows.getInt("visible_count"), new ArrayList<>()));
                }
                items.getLast().posters().add(artwork(rows));
            }
            return new Page<>(items, total, page.page(), page.size());
        });
    }

    Page<Chip> chips(UUID titleId, EditorialPage page) {
        return paged(EditorialSql.CHIPS, page).param("id", titleId).query(rows -> {
            if (!rows.next()) throw new MovieNotFoundException();
            long total = rows.getLong("total");
            var items = new ArrayList<Chip>();
            do {
                UUID id = rows.getObject("id", UUID.class);
                if (id != null) items.add(new Chip(id, rows.getString("name")));
            } while (rows.next());
            return new Page<>(items, total, page.page(), page.size());
        });
    }

    Detail detail(UUID id, EditorialPage page) {
        return paged(EditorialSql.DETAIL, page).param("id", id).query(rows -> {
            if (!rows.next()) {
                throw new ApiException(HttpStatus.NOT_FOUND, "COLLECTION_NOT_FOUND", "Collection not found");
            }
            String name = rows.getString("name");
            String description = rows.getString("collection_description");
            int total = rows.getInt("visible_count");
            var posters = new ArrayList<ImageDescriptor>();
            var cards = new ArrayList<MovieSummaryResponse>();
            do {
                int rank = rows.getInt("rank");
                var poster = artwork(rows);
                if (rank <= 4) posters.add(poster);
                if (rank > page.offset() && rank <= page.offset() + page.size()) cards.add(card(rows, poster));
            } while (rows.next());
            var members = new Page<>(cards, total, page.page(), page.size());
            return new Detail(id, name, total, posters, description, members);
        });
    }

    List<Pin> pins() {
        return jdbc.sql(EditorialSql.PINS).param("visible", VISIBLE).query(rows -> {
            var items = new ArrayList<Pin>();
            while (rows.next()) {
                if (rows.getInt("rank") == 1) {
                    items.add(new Pin(rows.getObject("id", UUID.class), rows.getString("name"),
                            rows.getInt("visible_count"), new ArrayList<>()));
                }
                items.getLast().items().add(card(rows, artwork(rows)));
            }
            return items;
        });
    }

    List<Slide> hero(UUID viewer) {
        return jdbc.sql(EditorialSql.HERO).param("visible", VISIBLE).param("viewer", viewer)
                .query((row, index) -> new Slide(row.getObject("title_id", UUID.class), row.getString("title"),
                        artwork(row), row.getObject("episode_id", UUID.class), row.getString("action")))
                .list();
    }

    private ImageDescriptor artwork(ResultSet row) throws SQLException {
        UUID version = row.getObject("version", UUID.class);
        if (version == null) return null;
        var variants = mapper.readValue(row.getString("variants"), ImageDescriptor.Variant[].class);
        return new ImageDescriptor(version, List.of(variants));
    }

    private static MovieSummaryResponse card(ResultSet row, ImageDescriptor poster) throws SQLException {
        UUID franchise = row.getObject("franchise_id", UUID.class);
        var reference = franchise == null ? null
                : new FranchiseReference(franchise, row.getString("franchise_name"), row.getInt("franchise_order"));
        var availability = new Availability(row.getInt("episodes"), row.getInt("playable"),
                row.getBoolean("processing"), poster);
        var summary = new MovieSummary(row.getObject("title_id", UUID.class), row.getString("title"),
                row.getString("slug"), row.getString("description"), row.getObject("release_year", Integer.class),
                List.of((String[]) row.getArray("genres").getArray()), MovieStatus.valueOf(row.getString("status")),
                ContentType.valueOf(row.getString("content_type")), row.getString("part_label"), availability,
                reference, new MovieSummary.Artwork(poster), 0);
        return MovieSummaryResponse.of(summary);
    }
}
