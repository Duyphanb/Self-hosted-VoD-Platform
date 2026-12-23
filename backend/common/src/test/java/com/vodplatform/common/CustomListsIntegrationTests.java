package com.vodplatform.common;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.common.support.EpisodeFixtures;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.*;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import jakarta.persistence.EntityManagerFactory;
import com.vodplatform.library.CustomLists;
import org.springframework.test.context.bean.override.mockito.*;
import org.springframework.test.web.servlet.*;
import tools.jackson.databind.ObjectMapper;

/** Committed isolated fixtures, real PostgreSQL upserts and separate HTTP request transactions. */
@SpringBootTest(properties={"auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@ExtendWith(OutputCaptureExtension.class)
@AutoConfigureMockMvc(print=MockMvcPrint.NONE)
class CustomListsIntegrationTests implements PostgresTestDatabase {
    private static final Instant T0=Instant.parse("2026-11-01T00:00:00.123456789Z");
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @RegisterExtension
    final BearerSessionFixture bearerSessions = new BearerSessionFixture();
    @Autowired ObjectMapper mapper;
    @Autowired EntityManagerFactory factory;
    @Autowired CustomLists lists;

    private static final String ROOT = "/api/v1/me/lists";
    private static final String PRIVATE = "no-cache, no-store, max-age=0, must-revalidate";
    @MockitoSpyBean JdbcClient client;
    private final UUID viewer = UUID.randomUUID();
    private final UUID other = UUID.randomUUID();
    private final String slugPrefix = "lists-" + UUID.randomUUID() + "-";
    private String token;
    private UUID title;

    @BeforeEach
    void seed() {
        for (UUID user : List.of(viewer, other)) {
            DatabaseFixtures.insertUser(jdbc, user, user + "@example.test", "unused", "List fixture",
                    Timestamp.from(T0));
        }
        token = bearer(viewer, "ROLE_USER");
        title = title("PUBLISHED");
    }

    private String bearer(UUID user, String role) {
        return "Bearer " + bearerSessions.tokenFor(user, user + "@example.test", role);
    }

    private UUID title(String status) {
        UUID id = UUID.randomUUID();
        DatabaseFixtures.insertTitle(jdbc, id, "Test", slugPrefix + id, "Test", "DRAFT", "MOVIE", null,
                Timestamp.from(T0), Timestamp.from(T0));
        UUID episode = EpisodeFixtures.addFilmEpisode(jdbc, id);
        if ("PUBLISHED".equals(status)) {
            DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), episode, 90, Timestamp.from(T0), other);
        }
        jdbc.update("update titles set status=? where id=?", status, id);
        return id;
    }

    @AfterEach
    void cleanup() {
        DatabaseFixtures.removeUser(jdbc, viewer);
        jdbc.queryForList("select e.id from episodes e join titles t on t.id=e.title_id where t.slug like ?",
                UUID.class, slugPrefix + "%").forEach(episode -> DatabaseFixtures.removeAssets(jdbc, episode));
        DatabaseFixtures.removeUser(jdbc, other);
        jdbc.update("delete from episodes where title_id in (select id from titles where slug like ?)",
                slugPrefix + "%");
        jdbc.update("delete from titles where slug like ?", slugPrefix + "%");
    }

    private ResultActions call(MockHttpServletRequestBuilder request, String auth) throws Exception {
        return mvc.perform(request.header("Authorization", auth)).andExpect(header().string("Cache-Control", PRIVATE));
    }

    private ResultActions call(MockHttpServletRequestBuilder request) throws Exception {
        return call(request, token);
    }

    private MockHttpServletRequestBuilder named(MockHttpServletRequestBuilder request, String name) {
        return request.contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(Map.of("name", name)));
    }

    private UUID create(String name) throws Exception {
        var response = call(named(post(ROOT), name)).andExpect(status().isCreated())
                .andExpect(jsonPath("$.itemCount").value(0)).andExpect(jsonPath("$.containsTitle").isEmpty())
                .andReturn().getResponse();
        return UUID.fromString(mapper.readTree(response.getContentAsString()).get("id").asString());
    }

    private String items(UUID list) {
        return ROOT + "/" + list + "/items";
    }

    @Test
    void namesAreNormalizedAfterCheckingRawLengthAndNeverLogged(CapturedOutput output) throws Exception {
        String marker = "private-" + UUID.randomUUID();
        UUID id = create("  " + marker + "\u00a0  hay  ");
        call(named(post(ROOT), marker.toUpperCase(Locale.ROOT) + " HAY")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("LIST_NAME_TAKEN"));
        var before = updated(id);
        call(named(put(ROOT + "/" + id), marker + "  hay")).andExpect(status().isOk());
        assertThat(updated(id)).isEqualTo(before);
        call(named(put(ROOT + "/" + id), marker + " HAY")).andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value(marker + " HAY"));
        create("\u0110\u00e3 xem");
        call(named(post(ROOT), "\u0110\u00c3 XEM")).andExpect(status().isConflict());
        create("x".repeat(99) + "\ud83c\udfac");
        for (String invalid : List.of(" ".repeat(100) + "a", "\u2007", "a\tb", marker + "\n")) {
            call(named(post(ROOT), invalid)).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        call(post(ROOT).contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"\\ud800\"}"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        assertThat(output.getAll()).doesNotContainIgnoringCase(marker);
        assertThat(POSTGRES.getLogs()).doesNotContainIgnoringCase(marker);
    }

    private Timestamp updated(UUID id) {
        return jdbc.queryForObject("select updated_at from custom_lists where id=?", Timestamp.class, id);
    }

    @ParameterizedTest
    @ValueSource(strings = {"ROLE_ADMIN", "ROLE_USER"})
    void ownershipPrecedesTitleLookupForAllRoles(String role) throws Exception {
        UUID list = create("Owner");
        String stranger = bearer(other, role);
        call(named(post(ROOT), "Owner"), stranger).andExpect(status().isCreated());
        for (UUID id : List.of(list, UUID.randomUUID())) {
            for (var request : List.of(get(items(id)), named(put(ROOT + "/" + id), "Rename"),
                    delete(ROOT + "/" + id), put(items(id) + "/" + title),
                            delete(items(id) + "/" + UUID.randomUUID()))) {
                call(request, stranger).andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.code").value("LIST_NOT_FOUND"))
                        .andExpect(jsonPath("$.message").value("List not found"));
            }
        }
        for (UUID hidden : List.of(title("ARCHIVED"), title("DRAFT"), UUID.randomUUID())) {
            String path = items(list) + "/" + hidden;
            for (var request : List.of(get(ROOT + "?titleId=" + hidden), put(path), delete(path))) {
                call(request, bearer(viewer, role)).andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
            }
        }
        call(get(ROOT)).andExpect(jsonPath("$[0].name").value("Owner")).andExpect(jsonPath("$[0].itemCount").value(0));
    }

    @Test
    void visibilityAndRepeatedItemsPreserveCountsTimesAndOtherLists() throws Exception {
        UUID list = create("B");
        UUID second = create("A");
        String path = items(list) + "/" + title;
        call(put(path)).andExpect(status().isNoContent());
        Timestamp added = updated(list);
        call(put(path)).andExpect(status().isNoContent());
        assertThat(updated(list)).isEqualTo(added);
        assertThat(jdbc.queryForObject("select added_at from custom_list_items where list_id=?", Timestamp.class, list))
                .isEqualTo(added);
        call(get(ROOT + "?titleId=" + title)).andExpect(jsonPath("$[0].containsTitle").value(false))
                .andExpect(jsonPath("$[1].containsTitle").value(true));
        call(put(items(second) + "/" + title)).andExpect(status().isNoContent());
        UUID later = title("PUBLISHED");
        call(put(items(list) + "/" + later)).andExpect(status().isNoContent());
        jdbc.update("update custom_list_items set added_at=? where list_id=? and title_id=?",
                Timestamp.from(added.toInstant().plusSeconds(1)), list, later);
        jdbc.update("update titles set status='ARCHIVED' where id=?", title);
        call(get(items(list) + "?page=1&size=1")).andExpect(jsonPath("$.items").isEmpty())
                .andExpect(jsonPath("$.page.totalElements").value(1)).andExpect(jsonPath("$.list.itemCount").value(1));
        jdbc.update("update titles set status='PUBLISHED' where id=?", title);
        call(get(items(list)))
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].title.id").value(later.toString()))
                .andExpect(jsonPath("$.items[1].title.id").value(title.toString()));
        call(delete(path)).andExpect(status().isNoContent());
        Timestamp removed = updated(list);
        call(delete(path)).andExpect(status().isNoContent());
        assertThat(updated(list)).isEqualTo(removed);
        call(delete(ROOT + "/" + list)).andExpect(status().isNoContent());
        call(delete(ROOT + "/" + list)).andExpect(status().isNotFound());
        call(get(items(second))).andExpect(jsonPath("$.items[0].title.id").value(title.toString()));
        DatabaseFixtures.removeUser(jdbc, viewer);
        assertThat(jdbc.queryForObject("select count(*) from custom_list_items where list_id=?",
                Long.class, second)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from custom_lists where user_id=?",
                Long.class, viewer)).isZero();
    }

    @Test
    void newestItemPrecedesHigherIdsAndTiesSpanPagesInDescendingIdOrder() throws Exception {
        UUID list = create("Ordered");
        // PostgreSQL compares UUID bytes unsigned, unlike UUID.compareTo.
        var ids = List.of(title, title("PUBLISHED"), title("PUBLISHED")).stream()
                .sorted(Comparator.comparing(UUID::toString)).toList();
        UUID newest = ids.getFirst();
        UUID lower = ids.get(1);
        UUID higher = ids.getLast();
        jdbc.update("""
                insert into custom_list_items (list_id, title_id, added_at)
                values (?, ?, ?), (?, ?, ?), (?, ?, ?)
                """, list, lower, Timestamp.from(T0), list, higher, Timestamp.from(T0),
                list, newest, Timestamp.from(T0.plusSeconds(1)));

        call(get(items(list) + "?page=0&size=2")).andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].title.id").value(newest.toString()))
                .andExpect(jsonPath("$.items[1].title.id").value(higher.toString()));
        call(get(items(list) + "?page=1&size=2")).andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].title.id").value(lower.toString()));
    }

    @Test
    void statementsStayConstantAsMembershipsAndListsGrow() throws Exception {
        UUID id = create("Collection");
        call(put(items(id) + "/" + title)).andExpect(status().isNoContent());
        var statistics = factory.unwrap(org.hibernate.SessionFactory.class).getStatistics();
        boolean enabled = statistics.isStatisticsEnabled();
        statistics.setStatisticsEnabled(true);
        try {
            var one = statements(() -> assertThat(lists.all(viewer, title)).hasSize(1));
            var small = statements(() -> assertThat(lists.items(viewer, id, 0, 1).items()).hasSize(1));
            for (int i = 0; i < 3; i++) {
                create("Group " + i);
                call(put(items(id) + "/" + title("PUBLISHED"))).andExpect(status().isNoContent());
            }
            assertThat(statements(() -> assertThat(lists.all(viewer, title)).hasSize(4))).isEqualTo(one);
            assertThat(statements(() -> assertThat(lists.items(viewer, id, 0, 10).items()).hasSize(4)))
                    .isEqualTo(small);
            assertThat(small.jdbc()).isGreaterThanOrEqualTo(2);
        } finally {
            statistics.setStatisticsEnabled(enabled);
        }
    }

    private record Statements(long jdbc, long hibernate) {}

    private Statements statements(Runnable read) {
        var statistics = factory.unwrap(org.hibernate.SessionFactory.class).getStatistics();
        clearInvocations(client);
        long before = statistics.getPrepareStatementCount();
        read.run();
        long sql = mockingDetails(client).getInvocations().stream()
                .filter(invocation -> invocation.getMethod().getName().equals("sql")).count();
        return new Statements(sql, statistics.getPrepareStatementCount() - before);
    }

    @Test
    void deletingListCannotChangeTrackingOrPlayback() throws Exception {
        UUID episode = EpisodeFixtures.episode(jdbc, title);
        jdbc.update("insert into library_entries values (?,?,'PAUSED',now(),now())", viewer, title);
        jdbc.update("insert into ratings values (gen_random_uuid(),?,?,4,now(),now())", viewer, title);
        jdbc.update("insert into watch_history values (gen_random_uuid(),?,?,now(),now(),null)", viewer, episode);
        jdbc.update("insert into progress_generations (user_id,generation,updated_at) values (?,7,now())", viewer);
        DatabaseFixtures.insertProgress(jdbc, viewer, episode, 30, 90, false, Timestamp.from(T0), Timestamp.from(T0));
        var state = viewerState();
        UUID list = create("Keep progress");
        call(put(items(list) + "/" + title)).andExpect(status().isNoContent());
        call(delete(ROOT + "/" + list)).andExpect(status().isNoContent());
        assertThat(viewerState()).isEqualTo(state);
    }

    private List<Map<String, Object>> viewerState() {
        return List.of("library_entries", "ratings", "watch_history", "playback_progress", "progress_generations")
                .stream()
                        .map(table -> jdbc.queryForMap("select * from " + table + " where user_id=?", viewer)).toList();
    }

    private record Gate(CountDownLatch entered, CountDownLatch release, AtomicInteger pid) {}

    private Gate pauseBefore(String prefix) {
        var gate = new Gate(new CountDownLatch(1), new CountDownLatch(1), new AtomicInteger());
        var first = new java.util.concurrent.atomic.AtomicBoolean(true);
        doAnswer(call -> {
            String sql = call.getArgument(0);
            if (sql.startsWith(prefix) && first.compareAndSet(true, false)) {
                gate.pid().set(jdbc.queryForObject("select pg_backend_pid()", Integer.class));
                gate.entered().countDown();
                if (!gate.release().await(20, TimeUnit.SECONDS)) throw new IllegalStateException("Test gate timed out");
            }
            return call.callRealMethod();
        }).when(client).sql(anyString());
        return gate;
    }

    private void race(String prefix, MockHttpServletRequestBuilder first, MockHttpServletRequestBuilder second,
                      int expected, String error) throws Exception {
        var gate = pauseBefore(prefix);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var holder = pool.submit(() -> call(first));
            assertThat(gate.entered().await(10, TimeUnit.SECONDS)).isTrue();
            var waiter = pool.submit(() -> call(second));
            try {
                awaitLockWait(gate.pid().get(), "%");
            } finally {
                gate.release().countDown();
            }
            holder.get(10, TimeUnit.SECONDS).andExpect(status().is(expected));
            var result = waiter.get(10, TimeUnit.SECONDS);
            if (error == null) {
                result.andExpect(status().isNoContent());
            } else {
                result.andExpect(status().isConflict()).andExpect(jsonPath("$.code").value(error));
            }
        } finally {
            gate.release().countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void concurrentCreatesAtFortyNineCannotExceedLimit() throws Exception {
        jdbc.update("""
                insert into custom_lists select gen_random_uuid(), ?, 'List ' || n, now(), now()
                from generate_series(1,49) n
                """, viewer);
        race("INSERT INTO custom_lists", named(post(ROOT), "A"), named(post(ROOT), "B"), 201, "LIST_LIMIT_REACHED");
        call(named(post(ROOT), "A")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("LIST_LIMIT_REACHED"));
        call(get(ROOT)).andExpect(jsonPath("$.length()").value(50));
    }

    @Test
    void concurrentCreatesCompareNamesUnderTheSameLock() throws Exception {
        race("INSERT INTO custom_lists", named(post(ROOT), "Phim hay"), named(post(ROOT), "PHIM HAY"),
                201, "LIST_NAME_TAKEN");
    }

    @Test
    void renameAndCreateUseTheSameNameLock() throws Exception {
        UUID list = create("Original");
        race("UPDATE custom_lists SET name", named(put(ROOT + "/" + list), "New"), named(post(ROOT), "new"),
                200, "LIST_NAME_TAKEN");
    }

    @Test
    void listDeletionWaitsForItemWriteAndCascades() throws Exception {
        UUID list = create("Films");
        race("INSERT INTO custom_list_items", put(items(list) + "/" + title), delete(ROOT + "/" + list), 204, null);
        assertThat(jdbc.queryForObject("select count(*) from custom_list_items where list_id=?",
                Long.class, list)).isZero();
    }

    @Test
    void concurrentAddsCountArchivedMembershipsAndAllowRepeatsAtLimit() throws Exception {
        UUID list = create("Full");
        jdbc.update("""
                with seeded as (
                    insert into titles(id,title,slug,description,status,created_at,updated_at,content_type)
                    select gen_random_uuid(),'Film',? || n,'Test','ARCHIVED',now(),now(),'MOVIE'
                    from generate_series(1,999) n returning id
                )
                insert into custom_list_items select ?,id,now() from seeded
                """, slugPrefix, list);
        String path = items(list) + "/" + title;
        race("INSERT INTO custom_list_items", put(path), put(items(list) + "/" + title("PUBLISHED")),
                204, "LIST_LIMIT_REACHED");
        call(put(path)).andExpect(status().isNoContent());
        call(get(items(list))).andExpect(jsonPath("$.page.totalElements").value(1));
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void writerOutsideTheLockStillGetsAConflict(boolean rename, CapturedOutput output) throws Exception {
        UUID list = create("Original");
        String name = "conflict-" + UUID.randomUUID();
        var gate = pauseBefore(rename ? "UPDATE custom_lists SET name" : "INSERT INTO custom_lists");
        var pool = Executors.newSingleThreadExecutor();
        try {
            var request = named(rename ? put(ROOT + "/" + list) : post(ROOT), name);
            var result = pool.submit(() -> call(request));
            assertThat(gate.entered().await(10, TimeUnit.SECONDS)).isTrue();
            jdbc.update("insert into custom_lists values (gen_random_uuid(),?,?,now(),now())", viewer, name);
            gate.release().countDown();
            result.get(10, TimeUnit.SECONDS).andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("LIST_NAME_TAKEN"));
            assertThat(output.getAll()).doesNotContain(name);
            if (!rename) assertThat(POSTGRES.getLogs()).doesNotContain(name);
        } finally {
            gate.release().countDown();
            pool.shutdownNow();
        }
    }
    private void awaitLockWait(int holderPid, String sqlPattern) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        do {
            Boolean waiting = jdbc.execute((org.springframework.jdbc.core.ConnectionCallback<Boolean>) connection -> {
                try (var statement = connection.prepareStatement("""
                        SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                          WHERE datname=current_database() AND pid<>pg_backend_pid()
                            AND wait_event_type='Lock' AND ?=ANY(pg_blocking_pids(pid))
                            AND query LIKE ?)
                        """)) {
                    statement.setQueryTimeout(2);
                    statement.setInt(1, holderPid);
                    statement.setString(2, sqlPattern);
                    try (var result = statement.executeQuery()) {
                        result.next();
                        return result.getBoolean(1);
                    }
                }
            });
            if (Boolean.TRUE.equals(waiting)) return;
            Thread.sleep(25);
        } while (System.nanoTime() < deadline);
        fail("Waiter did not block on the holder's PostgreSQL lock: " + sqlPattern);
    }

}
