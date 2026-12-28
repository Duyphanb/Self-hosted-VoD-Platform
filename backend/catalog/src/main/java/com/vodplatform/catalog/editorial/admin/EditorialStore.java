package com.vodplatform.catalog.editorial.admin;

import com.vodplatform.catalog.editorial.EditorialPage;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Collection;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Home;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Page;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Status;
import com.vodplatform.catalog.editorial.admin.EditorialRequests.Fields;
import com.vodplatform.shared.error.ApiException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Repository
class EditorialStore {
    private static final String COLLECTION = """
            SELECT c.id, c.name, c.description, c.status, c.revision, h.revision AS home_revision,
                   ARRAY(SELECT m.title_id FROM editorial_members m
                         WHERE m.collection_id = c.id ORDER BY m.position) AS members
            FROM editorial_collections c CROSS JOIN editorial_home h
            """;

    private final JdbcTemplate db;
    private final JdbcClient jdbc;

    EditorialStore(JdbcTemplate db, JdbcClient jdbc) {
        this.db = db;
        this.jdbc = jdbc;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page list(EditorialPage window, Status status) {
        String filter = status == null ? "" : " WHERE c.status = :status";
        var count = jdbc.sql("SELECT count(*) FROM editorial_collections c" + filter);
        var page = jdbc.sql(COLLECTION + filter + " ORDER BY c.name, c.id LIMIT :size OFFSET :offset")
                .param("size", window.size()).param("offset", window.offset());
        if (status != null) {
            count.param("status", status.name());
            page.param("status", status.name());
        }
        return new Page(page.query(this::collection).list(), count.query(Long.class).single(),
                window.page(), window.size());
    }

    Collection get(UUID id) {
        return jdbc.sql(COLLECTION + " WHERE c.id = ?").param(id).query(this::collection)
                .optional().orElseThrow(EditorialStore::missing);
    }

    Home home(boolean lock) {
        return jdbc.sql("""
                SELECT revision, default_consumed,
                       ARRAY(SELECT collection_id FROM editorial_pins ORDER BY position) AS pins,
                       ARRAY(SELECT title_id FROM editorial_hero ORDER BY position) AS hero
                FROM editorial_home WHERE singleton
                """ + (lock ? " FOR UPDATE" : ""))
                .query((row, number) -> new Home(ids(row, "pins"), ids(row, "hero"),
                        row.getLong("revision"), row.getBoolean("default_consumed"))).single();
    }

    List<Collection> lockCollections(Set<UUID> ids) {
        if (ids.isEmpty()) return List.of();
        var rows = jdbc.sql(COLLECTION + " WHERE c.id IN (:ids) ORDER BY c.id FOR UPDATE OF c")
                .param("ids", ids).query(this::collection).list();
        if (rows.size() != ids.size()) throw missing();
        return rows;
    }

    void lockTitles(java.util.Collection<UUID> ids) {
        if (ids.isEmpty()) return;
        var rows = jdbc.sql("SELECT id FROM titles WHERE id IN (:ids) ORDER BY id FOR UPDATE")
                .param("ids", ids).query(UUID.class).list();
        if (rows.size() != ids.size()) {
            throw new ApiException(HttpStatus.NOT_FOUND, "TITLE_NOT_FOUND", "Title not found.");
        }
    }

    void create(UUID id, Fields fields, UUID actor) {
        db.update("""
                INSERT INTO editorial_collections(id, name, description, status, created_by, updated_by)
                VALUES (?, ?, ?, 'DRAFT', ?, ?)
                """, id, fields.name(), fields.description(), actor, actor);
        insertMembers(id, fields.titleIds());
    }

    void edit(UUID id, Fields fields, UUID actor) {
        db.update("""
                UPDATE editorial_collections SET name = ?, description = ?, revision = revision + 1,
                    updated_at = clock_timestamp(), updated_by = ? WHERE id = ?
                """, fields.name(), fields.description(), actor, id);
        db.update("DELETE FROM editorial_members WHERE collection_id = ?", id);
        insertMembers(id, fields.titleIds());
    }

    private void insertMembers(UUID id, List<UUID> titleIds) {
        if (titleIds.isEmpty()) return;
        db.update("""
                INSERT INTO editorial_members(collection_id, title_id, position)
                SELECT ?, title_id, position FROM unnest(?::uuid[]) WITH ORDINALITY AS members(title_id, position)
                """, id, titleIds.toArray(UUID[]::new));
    }

    void setStatus(UUID id, Status target, UUID actor) {
        db.update("""
                UPDATE editorial_collections SET status = ?, revision = revision + 1,
                    updated_at = clock_timestamp(), updated_by = ? WHERE id = ?
                """, target.name(), actor, id);
    }

    void changeHome(List<UUID> pins, List<UUID> hero, UUID actor) {
        if (pins != null) {
            db.update("DELETE FROM editorial_pins");
            db.update("""
                    INSERT INTO editorial_pins(collection_id, position)
                    SELECT * FROM unnest(?::uuid[]) WITH ORDINALITY
                    """, (Object) pins.toArray(UUID[]::new));
        }
        if (hero != null) {
            db.update("DELETE FROM editorial_hero");
            db.update("""
                    INSERT INTO editorial_hero(title_id, position)
                    SELECT * FROM unnest(?::uuid[]) WITH ORDINALITY
                    """, (Object) hero.toArray(UUID[]::new));
        }
        db.update("""
                UPDATE editorial_home SET revision = revision + 1, default_consumed = default_consumed OR ?,
                    updated_at = clock_timestamp(), updated_by = ? WHERE singleton
                """, pins != null, actor);
    }

    private Collection collection(ResultSet row, int number) throws SQLException {
        return new Collection(row.getObject("id", UUID.class), row.getString("name"), row.getString("description"),
                ids(row, "members"), Status.valueOf(row.getString("status")),
                row.getLong("revision"), row.getLong("home_revision"));
    }

    private static List<UUID> ids(ResultSet row, String field) throws SQLException {
        return List.of((UUID[]) row.getArray(field).getArray());
    }

    private static ApiException missing() {
        return new ApiException(HttpStatus.NOT_FOUND, "COLLECTION_NOT_FOUND", "Collection not found.");
    }
}
