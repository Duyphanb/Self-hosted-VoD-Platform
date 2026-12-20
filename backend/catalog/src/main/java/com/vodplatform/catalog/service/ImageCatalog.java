package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.ImageDescriptor;
import com.vodplatform.catalog.dto.ImageDescriptor.Variant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
public class ImageCatalog {
    private final JdbcClient jdbc;

    public ImageCatalog(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public record Slot(UUID owner, String kind) {}

    /** Only visible owners, in the caller's page snapshot. Never load hashes or storage keys for projections. */
    public Map<Slot, ImageDescriptor> project(List<UUID> owners, String... kinds) {
        if (owners.isEmpty()) return Map.of();
        var result = new HashMap<Slot, ImageDescriptor>();
        jdbc.sql("""
                SELECT owner_id, kind, version, variant, width, height, byte_length
                FROM viewer_image_variants WHERE owner_id IN (:owners) AND kind IN (:kinds)
                ORDER BY width
                """).param("owners", owners).param("kinds", List.of(kinds)).query(row -> {
                    UUID owner = row.getObject(1, UUID.class);
                    String kind = row.getString(2);
                    UUID version = row.getObject(3, UUID.class);
                    String variant = row.getString(4);
                    String prefix = kind.equals("frame") ? "/episodes/" : "/titles/";
                    String path = prefix + owner + "/images/" + kind + "/" + version + "/" + variant;
                    result.computeIfAbsent(new Slot(owner, kind),
                                    key -> new ImageDescriptor(version, new ArrayList<>()))
                            .variants().add(new Variant(variant, row.getInt(5), row.getInt(6), row.getInt(7), path));
                });
        return result;
    }
}
