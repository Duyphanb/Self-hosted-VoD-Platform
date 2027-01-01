package com.vodplatform.catalog.editorial.admin;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.common.VodBackendApplication;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = VodBackendApplication.class,
        properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class AdminEditorialIntegrationTests implements PostgresTestDatabase {
    private static final String COLLECTIONS = "/api/v1/admin/collections";
    private static final String ITEM = COLLECTIONS + "/{id}";
    private static final String HOME = "/api/v1/admin/home-editorial";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager transactions;
    @Autowired MovieService titles;
    @Autowired AdminEditorialService editorial;

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();
    private final UUID actor = UUID.randomUUID();
    private final UUID first = UUID.randomUUID();
    private final UUID second = UUID.randomUUID();
    private String admin;

    @BeforeEach
    void fixture() {
        String email = actor + "@example.test";
        DatabaseFixtures.insertUser(db, actor, email, "unused", "editor", null);
        db.update("INSERT INTO user_roles SELECT ?, id FROM roles WHERE name='ROLE_ADMIN'", actor);
        admin = "Bearer " + sessions.tokenFor(actor, email, "ROLE_ADMIN");
        DatabaseFixtures.insertTitle(db, first, "Published", first.toString(), "", "PUBLISHED", "TV_SEASON",
                2026, null, null);
        DatabaseFixtures.insertTitle(db, second, "Private", second.toString(), "", "DRAFT", "MOVIE",
                2026, null, null);
    }

    @AfterEach
    void clean() {
        db.update("DELETE FROM editorial_hero WHERE title_id IN (?, ?)", first, second);
        db.update("""
                DELETE FROM editorial_pins WHERE collection_id IN
                  (SELECT id FROM editorial_collections WHERE created_by=?)
                """, actor);
        db.update("""
                DELETE FROM editorial_members WHERE collection_id IN
                  (SELECT id FROM editorial_collections WHERE created_by=?)
                """, actor);
        db.update("DELETE FROM editorial_collections WHERE created_by=?", actor);
        db.update("""
                UPDATE editorial_home SET revision=0, default_consumed=false, updated_by=null WHERE updated_by=?
                """, actor);
        db.update("DELETE FROM titles WHERE id IN (?, ?)", first, second);
        DatabaseFixtures.removeUser(db, actor);
    }

    @Test
    void authorizesAllOperationsBeforeBindingAndDoesNotTrustAStaleAdminClaim() throws Exception {
        UUID absent = UUID.randomUUID();
        String viewer = "Bearer " + sessions.token("ROLE_USER");
        for (var request : List.of(get(COLLECTIONS).param("page", "-1"), post(COLLECTIONS), get(ITEM, absent),
                put(ITEM, absent), post(ITEM + "/publish", absent), post(ITEM + "/unpublish", absent),
                post(ITEM + "/archive", absent), post(ITEM + "/restore", absent), get(HOME), put(HOME),
                post(COLLECTIONS).contentType("multipart/form-data; boundary=editorial"))) {
            request.content("{");
            mvc.perform(request).andExpect(status().isUnauthorized())
                    .andExpect(header().string("Cache-Control", "private, no-store"));
            mvc.perform(request.header("Authorization", viewer)).andExpect(status().isForbidden())
                    .andExpect(header().string("Cache-Control", "private, no-store"));
        }
        perform(post(COLLECTIONS).contentType("multipart/form-data; boundary=editorial"))
                .andExpect(status().isBadRequest());
        perform(get(HOME)).andExpect(status().isOk());
        db.update("DELETE FROM user_roles WHERE user_id=?", actor);
        perform(get(HOME)).andExpect(status().isForbidden());
    }

    @Test
    void strictInputUnicodeLimitsAndMissingReferencesRejectTheWholeWrite() throws Exception {
        String valid = json(fields("Valid", List.of(first)));
        for (String body : List.of("{", "null", "{}", valid + valid,
                valid.replaceFirst("\\{", "{\"extra\":1,"), valid.replaceFirst("\\{", "{\"name\":\"x\","),
                valid.replace("\"Valid\"", "false"), valid.replace(first.toString(), "1-2-3-4-5"),
                valid.replace("\"" + first + "\"", "null"), json(fields("   ", List.of())),
                json(fields("x\u0000", List.of())), json(fields("🎬".repeat(101), List.of())),
                json(fields("Repeat", List.of(first, first))),
                json(fields("Huge", Stream.generate(UUID::randomUUID).limit(201).toList())),
                json(Map.of("name", "Valid", "description", "x".repeat(501), "titleIds", List.of())))) {
            write(post(COLLECTIONS), body).andExpect(status().isBadRequest());
        }
        write(post(COLLECTIONS), valid.replace("Valid", "\\ud800")).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("name"));
        write(post(COLLECTIONS), fields("Unknown", List.of(first, UUID.randomUUID())))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
        perform(get(ITEM, UUID.randomUUID())).andExpect(status().isNotFound());
        perform(get(COLLECTIONS)).andExpect(jsonPath("$.totalElements").value(0));
        var validText = Map.of("name", "🎬".repeat(100), "description", "🎞".repeat(500), "titleIds", List.of());
        write(post(COLLECTIONS), validText).andExpect(status().isCreated())
                .andExpect(jsonPath("$.name").value(validText.get("name")));
    }

    @Test
    void orderedMemberSwapsKeepHiddenReferencesAndRejectStaleInvalidOrEmptyPublishedEdits() throws Exception {
        UUID id = create("  A ", first, second);
        perform(get(ITEM, id)).andExpect(jsonPath("$.name").value("A"))
                .andExpect(jsonPath("$.titleIds[1]").value(second.toString()));
        edit(id, "0", second, first).andExpect(status().isOk())
                .andExpect(jsonPath("$.titleIds[0]").value(second.toString()))
                .andExpect(jsonPath("$.revision").value("1"));
        edit(id, "0", first).andExpect(status().isConflict());
        edit(id, "1", first, UUID.randomUUID()).andExpect(status().isNotFound());
        transition(id, "publish", "1", "0").andExpect(status().isOk());
        edit(id, "2").andExpect(status().isConflict());
        perform(get(ITEM, id)).andExpect(jsonPath("$.titleIds[0]").value(second.toString()))
                .andExpect(jsonPath("$.titleIds[1]").value(first.toString()));
        edit(id, "2", first).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("3"));
        assertThat(db.queryForObject("SELECT updated_by FROM editorial_collections WHERE id=?", UUID.class, id))
                .isEqualTo(actor);
        assertThat(db.queryForObject("SELECT updated_by FROM editorial_home", UUID.class)).isEqualTo(actor);
    }

    @Test
    void identicalEditsPreserveRowsAndRequireTheCurrentRevisionEvenAfterAnEmptyFirstPinChoice() throws Exception {
        UUID id = create("Set", first, second);
        edit(id, "0", second, first).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("1"));
        var before = db.queryForMap("SELECT * FROM editorial_collections WHERE id=?", id);
        var members = db.queryForList("""
                SELECT title_id, xmin::text FROM editorial_members WHERE collection_id=? ORDER BY position
                """, id);
        edit(id, "0", second, first).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EDITORIAL_REVISION_CONFLICT"));
        edit(id, "1", second, first).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("1"));
        assertThat(db.queryForMap("SELECT * FROM editorial_collections WHERE id=?", id)).isEqualTo(before);
        assertThat(db.queryForList("""
                SELECT title_id, xmin::text FROM editorial_members WHERE collection_id=? ORDER BY position
                """, id)).isEqualTo(members);

        hero("0").andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("0"))
                .andExpect(jsonPath("$.defaultConsumed").value(false));
        pins("0").andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("1"))
                .andExpect(jsonPath("$.defaultConsumed").value(true));
        pins("0").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EDITORIAL_REVISION_CONFLICT"));
        pins("1").andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("1"));
        transition(id, "publish", "1", "1").andExpect(status().isOk());
        assertHome("1", List.of(), List.of());
        pins("1", id).andExpect(status().isOk());
        hero("2", second, first).andExpect(status().isOk());
        var home = db.queryForMap("SELECT * FROM editorial_home");
        var pins = db.queryForList("SELECT collection_id, xmin::text FROM editorial_pins ORDER BY position");
        var hero = db.queryForList("SELECT title_id, xmin::text FROM editorial_hero ORDER BY position");
        write(put(HOME), Map.of("expectedHomeRevision", "3", "pinIds", List.of(id),
                "heroTitleIds", List.of(second, first))).andExpect(status().isOk());
        assertHome("3", List.of(id), List.of(second, first));
        assertThat(db.queryForMap("SELECT * FROM editorial_home")).isEqualTo(home);
        assertThat(db.queryForList("SELECT collection_id, xmin::text FROM editorial_pins ORDER BY position"))
                .isEqualTo(pins);
        assertThat(db.queryForList("SELECT title_id, xmin::text FROM editorial_hero ORDER BY position"))
                .isEqualTo(hero);
    }

    @Test
    void filtersByStatusAndPagesByNameThenIdWithTotalsPastTheEnd() throws Exception {
        UUID a = create("Z", first);
        UUID b = create("á", second);
        UUID c = create("Z");
        transition(b, "archive", "0", "0").andExpect(status().isOk());
        var ids = Stream.of(a, c).map(UUID::toString).sorted().toList();
        var all = body(perform(get(COLLECTIONS)).andExpect(status().isOk()));
        assertThat(all.get("items").get(0).get("id").asString()).isEqualTo(ids.get(0));
        assertThat(all.get("items").get(2).get("id").asString()).isEqualTo(b.toString());
        perform(get(COLLECTIONS).param("status", "DRAFT").param("size", "1").param("page", "1"))
                .andExpect(jsonPath("$.items[0].id").value(ids.get(1))).andExpect(jsonPath("$.totalElements").value(2));
        perform(get(COLLECTIONS).param("page", "10000").param("size", "24"))
                .andExpect(jsonPath("$.items").isEmpty()).andExpect(jsonPath("$.totalElements").value(3));
        for (var request : List.of(get(COLLECTIONS).param("page", "10001"), get(COLLECTIONS).param("size", "25"),
                get(COLLECTIONS).param("status", ""), get(COLLECTIONS).param("status", "DRAFT", "DRAFT"),
                get(COLLECTIONS).param("size", "0"), get(COLLECTIONS).param("status", "other"))) {
            perform(request).andExpect(status().isBadRequest());
        }
    }

    @Test
    void onlyTheFirstPublicationConsumesDefaultAndRestoringToAnOccupiedSlotKeepsTheNewPin() throws Exception {
        UUID a = create("A", second);
        UUID b = create("B", first);
        hero("0", second, first).andExpect(status().isOk()).andExpect(jsonPath("$.defaultConsumed").value(false));
        transition(a, "publish", "0", "1").andExpect(status().isOk())
                .andExpect(jsonPath("$.homeRevision").value("2"));
        assertHome("2", List.of(a), List.of(second, first));
        transition(b, "publish", "0", "2").andExpect(status().isOk());
        transition(a, "archive", "1", "2").andExpect(status().isOk());
        assertHome("3", List.of(), List.of(second, first));
        edit(a, "2", first).andExpect(status().isConflict());
        transition(a, "publish", "2", "3").andExpect(status().isConflict());
        pins("3", b).andExpect(status().isOk());
        transition(a, "restore", "2", "3").andExpect(status().isConflict());
        transition(a, "restore", "2", "4").andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("DRAFT"))
                .andExpect(jsonPath("$.titleIds[0]").value(second.toString()));
        transition(a, "publish", "3", "4").andExpect(status().isOk());
        assertHome("4", List.of(b), List.of(second, first));
    }

    @Test
    void zeroPinsCountAsAnExplicitChoiceAndUnpublishCompactsWithoutBackfill() throws Exception {
        UUID a = create("A", first);
        UUID b = create("B", second);
        UUID c = create("C", first);
        UUID other = create("Other");
        transition(other, "publish", "0", "0").andExpect(status().isConflict());
        pins("0").andExpect(status().isOk()).andExpect(jsonPath("$.defaultConsumed").value(true));
        for (UUID id : List.of(a, b, c)) {
            transition(id, "publish", "0", "1").andExpect(status().isOk());
        }
        assertHome("1", List.of(), List.of());
        pins("1", a, b, c).andExpect(status().isOk());
        pins("2", c, b, a).andExpect(status().isOk());
        hero("3", first, second).andExpect(status().isOk());
        hero("4", second, first).andExpect(status().isOk());
        assertHome("5", List.of(c, b, a), List.of(second, first));
        transition(b, "unpublish", "1", "5").andExpect(status().isOk());
        assertHome("6", List.of(c, a), List.of(second, first));
        assertThat(db.queryForList("SELECT position FROM editorial_pins ORDER BY position", Integer.class))
                .containsExactly(1, 2);
        transition(b, "archive", "2", "6").andExpect(status().isOk());
        transition(b, "restore", "3", "6").andExpect(status().isOk());
        assertHome("6", List.of(c, a), List.of(second, first));
    }

    @Test
    void invalidOrStaleHomeChangesLeaveBothOrdersIntact() throws Exception {
        UUID draft = create("Draft", first);
        UUID id = create("Active", first);
        transition(id, "publish", "0", "0").andExpect(status().isOk());
        hero("1", first).andExpect(status().isOk());
        pins("2", draft).andExpect(status().isConflict());
        pins("2", UUID.randomUUID()).andExpect(status().isNotFound());
        pins("2", id, id).andExpect(status().isBadRequest());
        pins("2", id, draft, first, second).andExpect(status().isBadRequest());
        hero("2", first, second, id, draft, UUID.randomUUID(), UUID.randomUUID()).andExpect(status().isBadRequest());
        hero("2", first, first).andExpect(status().isBadRequest());
        hero("1", second).andExpect(status().isConflict());
        for (String change : List.of("\"pinIds\":null", "\"heroTitleIds\":null", "\"unknown\":[]",
                "\"pinIds\":[],\"heroTitleIds\":null", "\"pinIds\":[],\"pinIds\":[]")) {
            write(put(HOME), "{\"expectedHomeRevision\":\"2\"," + change + "}").andExpect(status().isBadRequest());
        }
        write(put(HOME), Map.of("expectedHomeRevision", "2")).andExpect(status().isBadRequest());
        for (Object invalid : List.of("02", "-1", " 2", "9223372036854775808", 2)) {
            write(put(HOME), Map.of("expectedHomeRevision", invalid, "pinIds", List.of()))
                    .andExpect(status().isBadRequest());
        }
        write(put(HOME), Map.of("expectedHomeRevision", "2", "pinIds", List.of(),
                "heroTitleIds", List.of(second, UUID.randomUUID()))).andExpect(status().isNotFound());
        assertHome("2", List.of(id), List.of(first));
    }

    @Test
    void firstPublicationBlocksTheCompetitorUntilItSeesTheConsumedDefault() throws Exception {
        UUID a = create("A", first);
        UUID b = create("B", second);
        afterWriter(() -> transition(a, "publish", "0", "0").andExpect(status().isOk()),
                () -> transition(b, "publish", "0", "0")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EDITORIAL_REVISION_CONFLICT"));
        perform(get(ITEM, b)).andExpect(jsonPath("$.status").value("DRAFT"));
        transition(b, "publish", "0", "1").andExpect(status().isOk());
        assertHome("1", List.of(a), List.of());
    }

    @Test
    void archiveAndConcurrentPinChangeCannotResurrectThePinAndStaleReordersCannotOverwrite() throws Exception {
        UUID a = create("A", first, second);
        UUID b = create("B", second);
        transition(a, "publish", "0", "0").andExpect(status().isOk());
        transition(b, "publish", "0", "1").andExpect(status().isOk());
        pins("1", a, b).andExpect(status().isOk());
        afterWriter(() -> transition(a, "archive", "1", "2").andExpect(status().isOk()),
                () -> pins("2", b, a)).andExpect(status().isConflict());
        assertHome("3", List.of(b), List.of());
        afterWriter(() -> edit(b, "1", first, second).andExpect(status().isOk()),
                () -> edit(b, "1", second, first)).andExpect(status().isConflict());
        perform(get(ITEM, b)).andExpect(jsonPath("$.titleIds[0]").value(first.toString()));
        afterWriter(() -> hero("3", first, second).andExpect(status().isOk()),
                () -> hero("3", second, first)).andExpect(status().isConflict());
        assertHome("4", List.of(b), List.of(first, second));
    }

    @Test
    void withdrawalBlocksAConcurrentMemberWriteThenHidesTheTitleWithoutDroppingItsLink() throws Exception {
        UUID id = create("A", first);
        transition(id, "publish", "0", "0").andExpect(status().isOk());
        perform(get("/api/v1/collections/{id}", id)).andExpect(status().isOk());
        afterWriter(() -> titles.archive(first, "0"), () -> edit(id, "1", second, first)).andExpect(status().isOk());
        perform(get("/api/v1/collections/{id}", id)).andExpect(status().isNotFound());
        perform(get(ITEM, id)).andExpect(jsonPath("$.titleIds[1]").value(first.toString()));
        assertHome("1", List.of(id), List.of());
    }

    @Test
    void retriesStopAtThreeAndFailedWritesRestoreBothOrdersAndTheCheckedRevision() throws Exception {
        UUID id = create("A", first);
        transition(id, "publish", "0", "0").andExpect(status().isOk());
        hero("1", first, second).andExpect(status().isOk());
        // nextval survives rollback. A failed attempt must restore both lists and the checked revision.
        db.execute("CREATE SEQUENCE test_editorial_attempt");
        try {
            db.execute("""
                    CREATE FUNCTION test_editorial_retry() RETURNS trigger LANGUAGE plpgsql AS $$
                    DECLARE attempt bigint = nextval('test_editorial_attempt');
                    BEGIN
                        IF attempt = 1 OR attempt > 3 THEN RAISE serialization_failure;
                        ELSIF attempt = 2 THEN RAISE deadlock_detected;
                        END IF;
                        RETURN NEW;
                    END $$;
                    CREATE TRIGGER test_editorial_retry AFTER UPDATE ON editorial_home
                    FOR EACH ROW EXECUTE FUNCTION test_editorial_retry()
                    """);
            write(put(HOME), Map.of("expectedHomeRevision", "2", "pinIds", List.of(),
                    "heroTitleIds", List.of(second, first))).andExpect(status().isOk());
            assertThat(db.queryForObject("SELECT last_value FROM test_editorial_attempt", Long.class)).isEqualTo(3);
            assertHome("3", List.of(), List.of(second, first));

            var failing = new EditorialRequests.HomeChange(3, List.of(id), List.of(first));
            assertThatThrownBy(() -> editorial.saveHome(failing, actor)).isInstanceOf(DataAccessException.class);
            assertThat(db.queryForObject("SELECT last_value FROM test_editorial_attempt", Long.class)).isEqualTo(6);
            assertHome("3", List.of(), List.of(second, first));
        } finally {
            db.execute("DROP TRIGGER IF EXISTS test_editorial_retry ON editorial_home");
            db.execute("DROP FUNCTION IF EXISTS test_editorial_retry()");
            db.execute("DROP SEQUENCE test_editorial_attempt");
        }
    }

    @FunctionalInterface
    interface Writer {
        void run() throws Exception;
    }

    // Do not release connection 1 until PostgreSQL reports connection 2 blocked by this transaction.
    private ResultActions afterWriter(Writer writer, Callable<ResultActions> competitor) throws Exception {
        try (var tasks = Executors.newVirtualThreadPerTaskExecutor()) {
            var transaction = transactions.getTransaction(null);
            try {
                writer.run();
                var waiting = tasks.submit(competitor);
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                while (!waiting.isDone() && System.nanoTime() < deadline) {
                    if (Boolean.TRUE.equals(db.queryForObject("""
                            SELECT EXISTS (SELECT FROM pg_locks
                                WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))
                            """, Boolean.class))) {
                        transactions.commit(transaction);
                        return waiting.get(15, TimeUnit.SECONDS);
                    }
                    LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(10));
                }
                throw new AssertionError("Competing editorial transaction did not wait on the writer");
            } finally {
                if (!transaction.isCompleted()) transactions.rollback(transaction);
            }
        }
    }

    private UUID create(String name, UUID... members) throws Exception {
        JsonNode data = body(write(post(COLLECTIONS), fields(name, List.of(members)))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.status").value("DRAFT"))
                .andExpect(jsonPath("$.revision").value("0")));
        return UUID.fromString(data.get("id").asString());
    }

    private Map<String, Object> fields(String name, List<UUID> members) {
        return Map.of("name", name, "description", "", "titleIds", members);
    }

    private ResultActions edit(UUID id, String revision, UUID... members) throws Exception {
        return write(put(ITEM, id), Map.of("name", "Edited", "description", "A\nB", "titleIds", members,
                "expectedRevision", revision));
    }

    private ResultActions transition(UUID id, String action, String revision, String homeRevision) throws Exception {
        return write(post(ITEM + "/{action}", id, action), Map.of("expectedRevision", revision,
                "expectedHomeRevision", homeRevision));
    }

    private ResultActions pins(String revision, UUID... ids) throws Exception {
        return write(put(HOME), Map.of("pinIds", ids, "expectedHomeRevision", revision));
    }

    private ResultActions hero(String revision, UUID... ids) throws Exception {
        return write(put(HOME), Map.of("heroTitleIds", ids, "expectedHomeRevision", revision));
    }

    private void assertHome(String revision, List<UUID> pins, List<UUID> hero) throws Exception {
        var home = body(perform(get(HOME)).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(revision))
                .andExpect(jsonPath("$.defaultConsumed").value(true)));
        assertThat(home.get("pinIds")).isEqualTo(mapper.readTree(json(pins)));
        assertThat(home.get("heroTitleIds")).isEqualTo(mapper.readTree(json(hero)));
    }

    private ResultActions perform(MockHttpServletRequestBuilder request) throws Exception {
        return mvc.perform(request.header("Authorization", admin))
                .andExpect(header().string("Cache-Control", "private, no-store"));
    }

    private ResultActions write(MockHttpServletRequestBuilder request, Object payload) throws Exception {
        return perform(request.contentType("application/json").content(payload instanceof String text
                ? text : json(payload)));
    }

    private String json(Object payload) {
        return mapper.writeValueAsString(payload);
    }

    private JsonNode body(ResultActions result) {
        return mapper.readTree(result.andReturn().getResponse().getContentAsByteArray());
    }
}
