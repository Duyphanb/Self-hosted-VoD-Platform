package com.vodplatform.library;

import com.vodplatform.catalog.dto.MovieSummaryResponse;
import com.vodplatform.catalog.dto.PageMeta;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.catalog.text.InvalidTextException;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.validation.UnicodeText;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(isolation = Isolation.READ_COMMITTED)
public class CustomLists {
    private static final MovieVisibility VISIBLE = MovieVisibility.PUBLISHED_ONLY;
    private static final String LISTS = """
            SELECT l.id, l.name, count(t.id) AS item_count, l.created_at, l.updated_at,
                   CASE WHEN CAST(:title AS uuid) IS NULL THEN NULL
                        ELSE count(t.id) FILTER (WHERE t.id = :title) > 0 END AS contains_title
            FROM custom_lists l
            LEFT JOIN custom_list_items i ON i.list_id = l.id
            LEFT JOIN titles t ON t.id = i.title_id AND t.status = 'PUBLISHED'
            WHERE l.user_id = :user
            """;
    private static final String VISIBLE_ITEMS = """
            FROM custom_lists l JOIN custom_list_items i ON i.list_id = l.id
            JOIN titles t ON t.id = i.title_id AND t.status = 'PUBLISHED'
            WHERE l.id = :id AND l.user_id = :user
            """;
    private final JdbcClient jdbc;
    private final MovieService titles;
    private final Clock clock;

    public CustomLists(JdbcClient jdbc, MovieService titles, Clock clock) {
        this.jdbc = jdbc;
        this.titles = titles;
        this.clock = clock;
    }

    public record CustomList(UUID id, String name, long itemCount, Instant createdAt, Instant updatedAt,
                             Boolean containsTitle) {}
    public record Item(MovieSummaryResponse title, Instant addedAt) {}
    public record ItemPage(CustomList list, List<Item> items, PageMeta page) {}
    private record Membership(UUID titleId, Instant addedAt) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<CustomList> all(UUID user, UUID title) {
        if (title != null) titles.requireVisible(title, VISIBLE);
        return jdbc.sql(LISTS + " GROUP BY l.id ORDER BY lower(l.name), l.id")
                .param("user", user).param("title", title).query(CustomList.class).list();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public ItemPage items(UUID user, UUID id, int page, int size) {
        CustomList list = find(user, id);
        var rows = jdbc.sql("SELECT i.title_id, i.added_at " + VISIBLE_ITEMS
                + " ORDER BY i.added_at DESC, i.title_id DESC LIMIT :size OFFSET :offset")
                .param("user", user).param("id", id).param("size", size).param("offset", page * size)
                .query(Membership.class).list();
        var summaries = titles.summaries(rows.stream().map(Membership::titleId).toList(), VISIBLE).stream()
                .collect(Collectors.toMap(title -> title.id(), MovieSummaryResponse::of));
        var items = rows.stream().map(row -> new Item(summaries.get(row.titleId()), row.addedAt())).toList();
        long total = list.itemCount();
        return new ItemPage(list, items, new PageMeta(page, size, total, Math.toIntExact(Math.ceilDiv(total, size))));
    }

    public CustomList create(UUID user, String raw) {
        String name = normalize(raw);
        lockNames(user);
        if (jdbc.sql("SELECT count(*) FROM custom_lists WHERE user_id = :user")
                .param("user", user).query(Long.class).single() >= 50) throw limit();
        UUID id = UUID.randomUUID();
        checkName(user, id, name);
        int inserted = jdbc.sql("""
                INSERT INTO custom_lists (id, user_id, name, created_at, updated_at)
                VALUES (:id, :user, :name, :now, :now)
                ON CONFLICT (user_id, lower(name)) DO NOTHING
                """).param("user", user).param("id", id).param("name", name).param("now", now()).update();
        if (inserted == 0) throw taken();
        return find(user, id);
    }

    public CustomList rename(UUID user, UUID id, String raw) {
        String name = normalize(raw);
        lockNames(user);
        if (lockList(user, id).equals(name)) return find(user, id);
        checkName(user, id, name);
        try {
            jdbc.sql("""
                    UPDATE custom_lists SET name = :name, updated_at = :now
                    WHERE user_id = :user AND id = :id
                    """).param("name", name).param("now", now()).param("user", user).param("id", id).update();
        } catch (DuplicateKeyException failure) {
            // A writer bypassed the name lock. Never log the driver detail, which includes the name.
            String message = failure.getMostSpecificCause().getMessage();
            if (message != null && message.lines().findFirst().orElse("").contains("\"ux_custom_lists_user_name\"")) {
                throw taken();
            }
            throw failure;
        }
        return find(user, id);
    }

    public void delete(UUID user, UUID id) {
        int removed = jdbc.sql("DELETE FROM custom_lists WHERE user_id = :user AND id = :id")
                .param("user", user).param("id", id).update();
        if (removed == 0) throw missing();
    }

    public void add(UUID user, UUID id, UUID title) {
        lockList(user, id);
        titles.requireVisible(title, VISIBLE);
        if (jdbc.sql("SELECT EXISTS (SELECT FROM custom_list_items WHERE list_id = :id AND title_id = :title)")
                .param("id", id).param("title", title).query(Boolean.class).single()) return;
        if (jdbc.sql("SELECT count(*) FROM custom_list_items WHERE list_id = :id")
                .param("id", id).query(Long.class).single() >= 1000) throw limit();
        Timestamp added = now();
        int inserted = jdbc.sql("""
                INSERT INTO custom_list_items (list_id, title_id, added_at) VALUES (:id, :title, :now)
                ON CONFLICT (list_id, title_id) DO NOTHING
                """).param("id", id).param("title", title).param("now", added).update();
        if (inserted > 0) touch(user, id, added);
    }

    public void remove(UUID user, UUID id, UUID title) {
        lockList(user, id);
        titles.requireVisible(title, VISIBLE);
        int removed = jdbc.sql("DELETE FROM custom_list_items WHERE list_id = :id AND title_id = :title")
                .param("id", id).param("title", title).update();
        if (removed > 0) touch(user, id, now());
    }

    private CustomList find(UUID user, UUID id) {
        return jdbc.sql(LISTS + " AND l.id = :id GROUP BY l.id")
                .param("user", user).param("id", id).param("title", (UUID) null)
                .query(CustomList.class).optional().orElseThrow(CustomLists::missing);
    }

    private void lockNames(UUID user) {
        jdbc.sql("SELECT pg_advisory_xact_lock(22016, hashtext(CAST(:user AS text)))")
                .param("user", user).query((row, index) -> true).single();
    }

    private String lockList(UUID user, UUID id) {
        return jdbc.sql("SELECT name FROM custom_lists WHERE id = :id AND user_id = :user FOR NO KEY UPDATE")
                .param("id", id).param("user", user).query(String.class).optional().orElseThrow(CustomLists::missing);
    }

    private void checkName(UUID user, UUID id, String name) {
        if (jdbc.sql("""
                SELECT EXISTS (SELECT FROM custom_lists WHERE user_id = :user AND id <> :id
                    AND lower(name) = lower(:name))
                """).param("user", user).param("id", id).param("name", name).query(Boolean.class).single()) {
            throw taken();
        }
    }

    private void touch(UUID user, UUID id, Timestamp time) {
        jdbc.sql("UPDATE custom_lists SET updated_at = :now WHERE id = :id AND user_id = :user")
                .param("now", time).param("id", id).param("user", user).update();
    }

    private Timestamp now() {
        return Timestamp.from(clock.instant());
    }

    private static String normalize(String raw) {
        if (raw == null || UnicodeText.containsUnpairedSurrogate(raw) || raw.codePointCount(0, raw.length()) > 100) {
            throw LibraryStatus.invalid("name");
        }
        try {
            return TextNormalizer.normalizeName(raw);
        } catch (InvalidTextException invalid) {
            throw LibraryStatus.invalid("name");
        }
    }

    private static ApiException missing() {
        return new ApiException(HttpStatus.NOT_FOUND, "LIST_NOT_FOUND", "List not found");
    }

    private static ApiException taken() {
        return new ApiException(HttpStatus.CONFLICT, "LIST_NAME_TAKEN", "List name already in use");
    }

    private static ApiException limit() {
        return new ApiException(HttpStatus.CONFLICT, "LIST_LIMIT_REACHED", "List limit reached");
    }
}
