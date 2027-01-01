package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.dto.MovieCreditInput;
import com.vodplatform.catalog.dto.UpsertGenreRequest;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.dto.UpsertPersonRequest;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.CreditRole;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.EpisodeAdminService;
import com.vodplatform.catalog.service.FranchiseService;
import com.vodplatform.catalog.service.GenreService;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.PersonService;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.CatalogInputs;
import com.vodplatform.common.support.PostgresTestDatabase;
import jakarta.persistence.EntityManagerFactory;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.LockSupport;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/** Real PostgreSQL transactions. Capture each client's read conditions before either writer starts. */
@SpringBootTest(properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class CatalogRevisionIntegrationTests implements PostgresTestDatabase {
    private static final String TITLE = "/api/v1/admin/titles/{id}";
    private static final String SERIES = "/api/v1/admin/franchises/{id}";
    private final String prefix = "revision-" + UUID.randomUUID() + "-";

    @Autowired JdbcTemplate db;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired PlatformTransactionManager transactions;
    @Autowired EntityManagerFactory entities;
    @Autowired MovieService movies;
    @Autowired FranchiseService franchises;
    @Autowired EpisodeAdminService episodes;
    @Autowired GenreService genres;
    @Autowired PersonService people;

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();
    private String admin;
    private CatalogInputs inputs;
    private String genre;

    @BeforeEach
    void start() {
        admin = "Bearer " + sessions.token("ROLE_ADMIN");
        inputs = new CatalogInputs(db);
        genre = inputs.genre(prefix + "genre");
    }

    @AfterEach
    void clean() {
        db.update("DELETE FROM episodes WHERE title_id IN (SELECT id FROM titles WHERE slug LIKE ?)", prefix + "%");
        for (String table : List.of("titles", "franchises", "genres", "people")) {
            db.update("DELETE FROM " + table + " WHERE slug LIKE ?", prefix + "%");
        }
    }

    @Test
    void waitingEditsAndArchivesCheckTheCommittedRevisionEvenWhenValuesMatch() throws Exception {
        UUID title = create("one", null, null);
        var winner = inputs.bind(input("one", "Edited", null, null), title);
        var loser = inputs.bind(input("one", "Overwritten", null, null), title);
        afterWriter(() -> movies.update(title, winner), () -> save(title, loser))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        var written = snapshot(title);
        save(title, winner).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        var same = inputs.bind(input("one", " Edited ", null, null), title);
        save(title, same).andExpect(status().isOk()).andExpect(jsonPath("$.version").value("1"));
        assertThat(snapshot(title)).isEqualTo(written);

        afterWriter(() -> movies.archive(title, "1"), () -> save(title, same))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        var archived = snapshot(title);
        mvc.perform(delete(TITLE, title).header("Authorization", admin).param("expectedVersion", "1"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        mvc.perform(delete(TITLE, title).header("Authorization", admin).param("expectedVersion", "2"))
                .andExpect(status().isNoContent());
        assertThat(snapshot(title)).isEqualTo(archived);
        save(title, inputs.bind(winner, title)).andExpect(status().isOk()).andExpect(jsonPath("$.version").value("3"));
        save(title, same).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
    }

    @Test
    void titlePositionAndOrderVersionComeFromTheSameSnapshotDuringReorder() throws Exception {
        UUID group = franchise("gaps");
        UUID first = create("first", group, 2);
        UUID last = create("last", group, 4);
        var stale = inputs.bind(input("last", "revised", group, 4), last);

        // Hold just the parent read. The GET sees the committed title at position 4, then waits for the
        // franchise lookup while this writer closes both gaps without changing either title edit version.
        afterWriter(() -> {
            db.execute("LOCK TABLE franchises IN ACCESS EXCLUSIVE MODE");
            franchises.reorder(group, List.of(first, last), "2");
        }, () -> mvc.perform(get(TITLE, last).header("Authorization", admin)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value("0"))
                .andExpect(jsonPath("$.franchise.order").value(4))
                .andExpect(jsonPath("$.franchise.orderVersion").value("2"));

        save(last, stale).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("FRANCHISE_ORDER_CONFLICT"));
        mvc.perform(get(TITLE, last).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value("0"))
                .andExpect(jsonPath("$.franchise.order").value(2))
                .andExpect(jsonPath("$.franchise.orderVersion").value("3"));
    }

    @Test
    void movingAPartChecksBothListsAndOnlyTheMovedTitleChangesRevision() throws Exception {
        UUID source = franchise("source");
        UUID destination = franchise("destination");
        UUID first = create("one", source, 1);
        UUID other = create("two", source, 2);
        UUID kept = create("three", destination, 1);
        var stale = inputs.bind(input("one", "one", destination, 2), first);
        afterWriter(() -> franchises.reorder(source, List.of(other, first), "2"), () -> save(first, stale))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("FRANCHISE_ORDER_CONFLICT"));
        assertThat(inputs.version(first)).isEqualTo("0");
        mvc.perform(get(SERIES, source).header("Authorization", admin).param("size", "1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.orderVersion").value("3"))
                .andExpect(jsonPath("$.items[0].id").value(other.toString()));

        var move = inputs.bind(stale, first);
        var reorder = mapper.writeValueAsString(java.util.Map.of("ids", List.of(first, other), "expectedVersion", "3"));
        afterWriter(() -> movies.update(first, move),
                () -> mvc.perform(put(SERIES + "/titles/order", source).header("Authorization", admin)
                        .contentType("application/json").content(reorder)))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("FRANCHISE_ORDER_CONFLICT"));
        mvc.perform(get(SERIES, source).header("Authorization", admin).param("size", "1").param("page", "1")
                        .param("expectedOrderVersion", "3"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("FRANCHISE_ORDER_CONFLICT"));
        assertThat(franchises.getAdmin(source, 0, 20, "4").items()).extracting(p -> p.title().id())
                .containsExactly(other);
        assertThat(franchises.getAdmin(destination, 0, 20, "2").items()).extracting(p -> p.title().id())
                .containsExactly(kept, first);
        mvc.perform(get(TITLE, first).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value("1"))
                .andExpect(jsonPath("$.franchise.id").value(destination.toString()))
                .andExpect(jsonPath("$.franchise.orderVersion").value("2"));
        assertThat(inputs.version(other)).isEqualTo("0");
        assertThat(inputs.version(kept)).isEqualTo("0");
        save(first, move).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
    }

    @Test
    void renamesKeepIdsButRecreatingASelectedGenreWithItsOldSlugCannotRebindIt() throws Exception {
        String second = inputs.genre(prefix + "other");
        var person = people.create(new UpsertPersonRequest(prefix + "person"));
        var credits = List.of(new MovieCreditInput(person.id(), null, CreditRole.ACTOR));
        UUID title = movies.create(assignment(List.of(genre, second), credits)).id();
        var edit = inputs.bind(assignment(List.of(second, genre), credits), title);
        String renamed = prefix + "renamed";
        var genreId = UUID.fromString(genre);
        afterWriter(() -> genres.rename(genreId, new UpsertGenreRequest(renamed, "0")), () -> save(title, edit))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value("0"))
                .andExpect(jsonPath("$.genres[1].id").value(genre))
                .andExpect(jsonPath("$.genres[1].name").value(renamed));
        people.rename(person.id(), new UpsertPersonRequest(prefix + "renamed-person", "0"));
        var before = snapshot(title);
        save(title, edit).andExpect(status().isOk()).andExpect(jsonPath("$.version").value("0"))
                .andExpect(jsonPath("$.people[0].name").value(prefix + "renamed-person"));
        assertThat(snapshot(title)).isEqualTo(before);
        assertThatThrownBy(() -> db.update("DELETE FROM genres WHERE id=?", genreId))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThat(db.queryForList("SELECT genre_id FROM title_genres WHERE title_id=?", UUID.class, title))
                .containsExactlyInAnyOrder(genreId, UUID.fromString(second));

        String absent = inputs.genre(prefix + "removed");
        var stale = inputs.bind(assignment(List.of(second, absent), credits), title);
        db.update("DELETE FROM genres WHERE id=?", UUID.fromString(absent));
        assertThat(inputs.genre(prefix + "removed")).isNotEqualTo(absent);
        save(title, stale).andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("GENRE_NOT_FOUND"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("genreIds[1]"));
        assertThat(snapshot(title)).isEqualTo(before);
    }

    @Test
    void abortAfterProjectionRestoresTitleAssignmentsIndexAndPersonCreationTogether() {
        UUID title = create("one", null, null);
        var before = snapshot(title);
        String second = inputs.genre(prefix + "extra");
        String actor = prefix + "extra-person";
        var credits = List.of(new MovieCreditInput(null, actor, CreditRole.ACTOR));
        var edit = inputs.bind(assignment(List.of(second), credits), title);
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            var changed = movies.update(title, edit);
            assertThat(changed.editVersion()).isOne();
            assertThat(changed.people().getFirst().name()).isEqualTo(actor);
            assertThat(db.queryForObject("SELECT name FROM title_search_names WHERE title_id=?", String.class, title))
                    .isEqualTo("Assigned");
            assertThat(snapshot(title)).isNotEqualTo(before);
            tx.setRollbackOnly();
        });
        assertThat(snapshot(title)).isEqualTo(before);
        assertThat(db.queryForList("SELECT id FROM people WHERE name=?", UUID.class, actor)).isEmpty();
        assertThat(movies.update(title, edit).editVersion()).isOne();
        assertThat(db.queryForList("SELECT id FROM people WHERE name=?", UUID.class, actor)).hasSize(1);
    }

    @Test
    void paginationKeepsBigintPrecisionAndAnExhaustedCounterRollsBackTheReorder() throws Exception {
        UUID title = create("wide", null, null);
        db.update("""
                INSERT INTO episodes(id,title_id,ordinal,status,created_at,updated_at)
                SELECT gen_random_uuid(),?,n,'DRAFT',now(),now() FROM generate_series(1,101) n
                """, title);
        String high = "9007199254740993";
        db.update("UPDATE titles SET episode_order_version=? WHERE id=?", Long.parseLong(high), title);
        String path = TITLE + "/episodes";
        mvc.perform(get(path, title).header("Authorization", admin).param("size", "100"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.orderVersion").value(high))
                .andExpect(jsonPath("$.items.length()").value(100));
        mvc.perform(get(path, title).header("Authorization", admin).param("size", "100").param("page", "1")
                        .param("expectedOrderVersion", "9007199254740992"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        var ids = db.queryForList("SELECT id FROM episodes WHERE title_id=? ORDER BY ordinal", UUID.class, title);
        episodes.reorder(title, ids.reversed(), high);
        mvc.perform(get(path, title).header("Authorization", admin).param("size", "100").param("page", "1")
                        .param("expectedOrderVersion", high))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        mvc.perform(get(path, title).header("Authorization", admin).param("size", "100").param("page", "1")
                        .param("expectedOrderVersion", "9007199254740994"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value(ids.getFirst().toString()));

        db.update("UPDATE titles SET episode_order_version=? WHERE id=?", Long.MAX_VALUE, title);
        String limit = Long.toString(Long.MAX_VALUE);
        episodes.reorder(title, ids.reversed(), limit);
        assertThatThrownBy(() -> episodes.reorder(title, ids, limit)).isInstanceOf(ArithmeticException.class);
        assertThat(episodes.list(title, 0, 1, limit).items().getFirst().id()).isEqualTo(ids.getLast());
        assertThat(db.queryForList("SELECT id FROM episodes WHERE title_id=? ORDER BY ordinal", UUID.class, title))
                .containsExactlyElementsOf(ids.reversed());
        assertThat(inputs.version(title)).isEqualTo("0");
    }

    @Test
    void adminOrderSnapshotsCoverOneFullAndMultiplePagesWithBoundedQueriesPerPage() {
        UUID group = franchise("pages");
        UUID series = create("serial", null, null);
        var stats = entities.unwrap(SessionFactory.class).getStatistics();
        boolean wasEnabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            int previous = 0;
            for (int count : List.of(1, 100, 101, 201)) {
                db.update("""
                        INSERT INTO titles(id,title,slug,description,status,content_type,created_at,updated_at,
                                           franchise_id,franchise_order)
                        SELECT gen_random_uuid(),'Part ' || n,? || n,'Example','DRAFT','OVA',now(),now(),?,n
                        FROM generate_series(?,?) n
                        """, prefix + "part-", group, previous + 1, count);
                db.update("""
                        INSERT INTO episodes(id,title_id,ordinal,status,created_at,updated_at)
                        SELECT gen_random_uuid(),?,n,'DRAFT',now(),now() FROM generate_series(?,?) n
                        """, series, previous + 1, count);
                int pages = (count + 99) / 100;
                var parts = new ArrayList<UUID>();
                var rows = new ArrayList<UUID>();
                long start = stats.getPrepareStatementCount();
                for (int page = 0; page < pages; page++) {
                    var titles = franchises.getAdmin(group, page, 100, page == 0 ? null : "0");
                    var members = episodes.list(series, page, 100, page == 0 ? null : "0");
                    assertThat(titles.orderVersion()).isEqualTo("0");
                    assertThat(members.orderVersion()).isEqualTo("0");
                    assertThat(titles.page()).isEqualTo(members.page());
                    assertThat(titles.page().page()).isEqualTo(page);
                    assertThat(titles.page().totalElements()).isEqualTo(count);
                    assertThat(titles.page().totalPages()).isEqualTo(pages);
                    for (var item : titles.items()) {
                        assertThat(item.title().franchise().order()).isEqualTo(parts.size() + 1);
                        parts.add(item.title().id());
                    }
                    for (var item : members.items()) {
                        assertThat(item.ordinal()).isEqualTo(rows.size() + 1);
                        rows.add(item.id());
                    }
                }
                long queries = stats.getPrepareStatementCount() - start;
                assertThat(parts).hasSize(count).doesNotHaveDuplicates();
                assertThat(rows).hasSize(count).doesNotHaveDuplicates();
                assertThat(queries).isLessThanOrEqualTo(10L * pages);
                org.slf4j.LoggerFactory.getLogger(getClass()).info(
                        "Admin order reads size={} pagesPerList={} Hibernate statements={}", count, pages, queries);
                previous = count;
            }
        } finally {
            stats.setStatisticsEnabled(wasEnabled);
        }
    }

    private UpsertMovieRequest assignment(List<String> genres, List<MovieCreditInput> people) {
        return new UpsertMovieRequest("Assigned", prefix + "one", "Example", 2026, null, genres, people,
                MovieStatus.DRAFT, ContentType.OVA, null);
    }

    private UUID franchise(String slug) {
        return franchises.create(new FranchiseService.Upsert(slug, prefix + slug, null, MovieStatus.DRAFT, null))
                .data().id();
    }

    private UpsertMovieRequest input(String slug, String name, UUID group, Integer order) {
        return new UpsertMovieRequest(name, prefix + slug, "Example", 2026, null, List.of(genre), List.of(),
                MovieStatus.DRAFT, ContentType.OVA, null, group, order);
    }

    private UUID create(String slug, UUID group, Integer order) {
        return movies.create(inputs.bind(input(slug, slug, group, order), null)).id();
    }

    private ResultActions save(UUID title, UpsertMovieRequest edit) throws Exception {
        return mvc.perform(put(TITLE, title).header("Authorization", admin)
                .contentType("application/json").content(mapper.writeValueAsString(edit)));
    }

    /** xmin changes when even a value-preserving UPDATE or delete/reinsert rewrites a row. */
    private List<String> snapshot(UUID title) {
        var rows = new ArrayList<String>();
        for (String table : List.of("titles", "title_genres", "title_credits",
                "title_search_names", "title_search_documents")) {
            String id = table.equals("titles") ? "id" : "title_id";
            rows.add(table);
            rows.addAll(db.queryForList("SELECT xmin::text || '/' || to_jsonb(t)::text FROM " + table
                    + " t WHERE " + id + "=? ORDER BY 1", String.class, title));
        }
        return rows;
    }

    private ResultActions afterWriter(Runnable writer, Callable<ResultActions> waiting) throws Exception {
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var request = new AtomicReference<Future<ResultActions>>();
            new TransactionTemplate(transactions).executeWithoutResult(tx -> {
                writer.run();
                request.set(pool.submit(waiting));
                long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
                do {
                    if (Boolean.TRUE.equals(db.queryForObject("""
                            SELECT EXISTS (SELECT FROM pg_locks
                              WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))
                            """, Boolean.class))) {
                        return;
                    }
                    LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(20));
                } while (!request.get().isDone() && System.nanoTime() < until);
                throw new AssertionError("Competing request did not block on the writer");
            });
            return request.get().get(10, TimeUnit.SECONDS);
        }
    }
}
