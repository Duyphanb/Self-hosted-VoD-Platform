package com.vodplatform.common.support;

import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.dto.UpsertMovieRequest.FranchiseOrder;
import com.vodplatform.catalog.text.SlugNormalizer;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.node.ObjectNode;

/** Read a fixture's base once, before sending an edit. Stale-write tests keep that original payload. */
public record CatalogInputs(JdbcTemplate jdbc) {
    public String genre(String name) {
        String slug = SlugNormalizer.slugify(name);
        jdbc.update("insert into genres(id,name,slug) values (?,?,?) on conflict do nothing",
                UUID.randomUUID(), name, slug);
        return jdbc.queryForObject("select id from genres where slug=?", UUID.class, slug).toString();
    }

    public String version(UUID title) {
        return jdbc.queryForObject("select edit_version from titles where id=?", Long.class, title).toString();
    }

    private List<FranchiseOrder> orders(UUID title, UUID destination) {
        var ids = new LinkedHashSet<UUID>();
        if (title != null) {
            ids.add(jdbc.queryForObject("select franchise_id from titles where id=?", UUID.class, title));
        }
        ids.add(destination);
        ids.remove(null);
        return ids.stream().map(id -> new FranchiseOrder(id, jdbc.queryForObject(
                "select title_order_version from franchises where id=?", Long.class, id).toString())).toList();
    }

    public UpsertMovieRequest bind(UpsertMovieRequest input, UUID title) {
        return input.withConditions(title == null ? null : version(title), orders(title, input.franchiseId()));
    }

    public ObjectNode bind(ObjectNode payload, UUID title) {
        if (title != null) {
            payload.put("expectedVersion", version(title));
        }
        var destination = payload.path("franchiseId");
        var bindings = payload.putArray("expectedFranchiseOrders");
        for (var order : orders(title, destination.isString() ? UUID.fromString(destination.asString()) : null)) {
            bindings.addObject().put("franchiseId", order.franchiseId().toString())
                    .put("expectedVersion", order.expectedVersion());
        }
        return payload;
    }
}
