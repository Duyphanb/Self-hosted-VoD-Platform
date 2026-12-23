package com.vodplatform.search;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.common.VodBackendApplication;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import jakarta.persistence.EntityManagerFactory;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = VodBackendApplication.class,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class RecommendationApiIntegrationTests implements PostgresTestDatabase {
    private static final String PATH = "/api/v1/me/recommendations";
    private static final String WATCHED = "/api/v1/episodes/{id}/watched";
    private static final Instant BASE = Instant.parse("2026-01-01T00:00:00Z");

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired RecommendationService service;
    @Autowired EntityManagerFactory factory;
    @MockitoSpyBean RecommendationReader reader;
    @MockitoSpyBean JdbcClient client;
    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();

    private final UUID user = UUID.randomUUID();
    private final UUID other = UUID.randomUUID();
    private final UUID genre = UUID.randomUUID();
    private final List<UUID> titles = new ArrayList<>();
    private final List<UUID> franchises = new ArrayList<>();
    private String viewer;
    private String admin;

    @BeforeEach
    void setUp() {
        viewer = authenticate(user, "ROLE_USER");
        admin = authenticate(other, "ROLE_ADMIN");
        jdbc.update("INSERT INTO genres (id, name, slug) VALUES (?, 'Drama', ?)", genre, "rc2-" + genre);
    }

    @AfterEach
    void cleanUp() {
        jdbc.update("delete from vietsub_history where reviewer=?", user);
        DatabaseFixtures.removeUser(jdbc, user);
        DatabaseFixtures.removeUser(jdbc, other);
        titles.forEach(id -> EpisodeFixtures.removeTitle(jdbc, id));
        jdbc.update("DELETE FROM genres WHERE id = ?", genre);
        franchises.forEach(id -> jdbc.update("DELETE FROM franchises WHERE id = ?", id));
    }

    @Test
    void onlyTheAuthenticatedCallersVisibleSignalsAndExclusionsApply() throws Exception {
        mvc.perform(get(PATH)).andExpect(status().isUnauthorized());
        UUID seed = title();
        UUID a = title();
        UUID b = title();
        UUID c = title();
        UUID d = title();
        UUID hidden = title();
        UUID archived = title();
        jdbc.update("UPDATE titles SET status = 'DRAFT' WHERE id = ?", hidden);
        jdbc.update("UPDATE titles SET status = 'ARCHIVED' WHERE id = ?", archived);
        // Pre-S5 admin inspection and a READY asset alone create no viewer signal.
        mvc.perform(get("/api/v1/admin/titles/{id}", hidden).header("Authorization", admin))
                .andExpect(status().isOk());
        track(other, a, "PLANNING");
        rate(user, seed, "8.0", 1);
        track(user, c, "DROPPED");
        started(user, episode(d));
        assertEmpty(row(admin));
        assertEmpty(row(viewer));
        rate(other, hidden, "10.0", 3);
        complete(other, episode(archived), 3);
        assertEmpty(row(admin));
        rate(other, b, "9.0", 2);
        assertSeed(row(admin), b, "RATED");
        assertIds(row(admin), d, c, a, seed);
        UUID extra = title();
        assertSeed(row(viewer), seed, "RATED");
        assertIds(row(viewer), extra, b, a);
    }

    @Test
    void exactDecimalsAndSignalTimesChooseOneVisibleSeedIncludingUuidTies() throws Exception {
        UUID low = title();
        UUID mid = title();
        UUID high = title();
        UUID rated = title();
        UUID tied = title();
        title();
        title();
        title();
        rate(user, low, "6.0", 5);
        rate(user, mid, "6.1", 4);
        rate(user, high, "7.9", 6);
        complete(user, episode(low), 100);
        assertEmpty(row(viewer));
        complete(user, episode(mid), 1);
        assertSeed(row(viewer), mid, "WATCHED");
        complete(user, episode(high), 2);
        assertSeed(row(viewer), high, "WATCHED");
        for (int ordinal = 2; ordinal <= 24; ordinal++) {
            complete(user, addEpisode(mid, ordinal, "PUBLISHED"), ordinal == 9 ? 2 : 1);
        }
        complete(user, addEpisode(mid, 25, "DRAFT"), 90);
        historyWithoutCompletion(addEpisode(mid, 26, "PUBLISHED"));
        assertSeed(row(viewer), firstUuid(mid, high), "WATCHED");
        jdbc.update("UPDATE episodes SET status = 'ARCHIVED' WHERE id = ?", episode(high));
        assertSeed(row(viewer), mid, "WATCHED");
        complete(user, addEpisode(high, 2, "PUBLISHED"), 3);
        assertSeed(row(viewer), high, "WATCHED");
        rate(user, rated, "8.0", 0);
        assertSeed(row(viewer), rated, "RATED");
        rate(user, tied, "10.0", 0);
        assertSeed(row(viewer), firstUuid(rated, tied), "RATED");
        jdbc.update("UPDATE ratings SET updated_at = ? WHERE title_id = ?", at(1), rated);
        assertSeed(row(viewer), rated, "RATED");
        jdbc.update("UPDATE titles SET status = 'ARCHIVED' WHERE id = ?", rated);
        assertSeed(row(viewer), tied, "RATED");
    }

    @Test
    void progressOnAnyEpisodeBlocksTheTitleUntilRestartEvenAfterHiding() throws Exception {
        UUID seed = title();
        UUID candidate = title();
        UUID second = addEpisode(candidate, 2, "PUBLISHED");
        UUID a = title();
        UUID b = title();
        rate(user, seed, "8.0", 1);
        complete(user, second, 2);
        started(user, second);
        mvc.perform(put("/api/v1/me/continue-watching/{id}/hidden", candidate).header("Authorization", viewer))
                .andExpect(status().isNoContent());
        assertEmpty(row(viewer));
        mvc.perform(delete("/api/v1/titles/{id}/progress", candidate).header("Authorization", viewer))
                .andExpect(status().isNoContent());
        assertIds(row(viewer), b, a, candidate);
    }

    @Test
    void libraryActionsChangeOnlyTheirOwnEvidenceOnTheNextRequest() throws Exception {
        UUID seed = title();
        UUID part = title();
        franchise(seed, part);
        UUID episode = episode(seed);
        mvc.perform(put(WATCHED, episode).header("Authorization", viewer)).andExpect(status().isOk());
        JsonNode original = row(viewer);
        assertSeed(original, seed, "WATCHED");
        assertIds(original, part);
        mvc.perform(put("/api/v1/me/continue-watching/{id}/hidden", seed).header("Authorization", viewer))
                .andExpect(status().isNoContent());
        assertThat(row(viewer)).isEqualTo(original);
        mvc.perform(delete("/api/v1/titles/{id}/progress", seed).header("Authorization", viewer))
                .andExpect(status().isNoContent());
        assertThat(row(viewer)).isEqualTo(original);
        mvc.perform(delete(WATCHED, episode).header("Authorization", viewer)).andExpect(status().isNoContent());
        assertEmpty(row(viewer));
        mvc.perform(put(WATCHED, episode).header("Authorization", viewer)).andExpect(status().isOk());
        assertThat(row(viewer)).isEqualTo(original);
        mvc.perform(delete("/api/v1/me/history/titles/{id}", seed).header("Authorization", viewer))
                .andExpect(status().isNoContent());
        assertEmpty(row(viewer));
    }

    @Test
    void nextPartRequiresTheGreatestVisibleOrdinalAndSkipsEveryIneligiblePart() throws Exception {
        UUID earlier = title();
        UUID seed = title();
        List<UUID> members = new ArrayList<>(List.of(earlier, seed));
        List<String> roles = List.of("SIDE_STORY", "SPIN_OFF", "SPECIAL", "RECAP", "ALTERNATIVE");
        roles.forEach(role -> members.add(title()));
        UUID hidden = title();
        UUID unplayable = title();
        UUID started = title();
        UUID rated = title();
        UUID dropped = title();
        UUID implicit = title();
        UUID explicit = title();
        members.addAll(List.of(hidden, unplayable, started, rated, dropped, implicit, explicit));
        UUID group = franchise(members.toArray(UUID[]::new));
        for (int i = 0; i < roles.size(); i++) {
            role(members.get(i + 2), roles.get(i));
        }
        role(explicit, "MAIN");
        jdbc.update("UPDATE titles SET status = 'DRAFT' WHERE id = ?", hidden);
        DatabaseFixtures.removeAssets(jdbc, episode(unplayable));
        started(user, addEpisode(started, 2, "ARCHIVED"));
        rate(user, rated, "1.0", 3);
        track(user, dropped, "DROPPED");
        rate(user, seed, "8.0", 1);
        complete(user, episode(seed), 1);
        UUID last = addEpisode(seed, 9, "PUBLISHED");
        addEpisode(seed, 10, "ARCHIVED");
        complete(other, last, 2);
        assertEmpty(row(viewer));
        complete(user, last, 3);
        JsonNode result = row(viewer);
        assertIds(result, implicit);
        assertThat(result.at("/items/0/kind").asString()).isEqualTo("NEXT_PART");
        assertThat(result.at("/items/0/reasons/genres")).isEmpty();
        assertThat(result.at("/items/0/reasons/people")).isEmpty();
        started(user, episode(implicit));
        assertIds(row(viewer), explicit);
        jdbc.update("UPDATE franchises SET status = 'ARCHIVED' WHERE id = ?", group);
        JsonNode independent = row(viewer);
        assertThat(independent.path("items").valueStream()).allSatisfy(item -> {
            assertThat(item.path("kind").asString()).isEqualTo("SIMILAR");
            assertThat(item.path("title").has("franchise")).isFalse();
        });
        assertThat(independent.path("items").size()).isEqualTo(7);
        assertThat(independent.path("items").valueStream().map(item -> item.at("/title/id").asString()))
                .doesNotContain(hidden.toString(), unplayable.toString(), started.toString(), rated.toString(),
                        dropped.toString(), implicit.toString());
    }

    @Test
    void callerFiltersPrecedeFranchiseDeduplicationAndCombinedLimit() throws Exception {
        UUID seed = title();
        UUID next = title();
        franchise(seed, next);
        List<UUID> expected = new ArrayList<>();
        for (int i = 0; i < 13; i++) {
            expected.addFirst(title());
        }
        UUID survivor = title();
        UUID rated = title();
        UUID started = title();
        UUID dropped = title();
        franchise(survivor, rated, started, dropped);
        rate(user, rated, "7.9", 1);
        started(user, episode(started));
        track(user, dropped, "DROPPED");
        complete(user, episode(seed), 1);
        JsonNode result = row(viewer);
        expected.addFirst(survivor);
        expected.addFirst(next);
        assertIds(result, expected.subList(0, 12).toArray(UUID[]::new));
        assertThat(result.at("/items/0/kind").asString()).isEqualTo("NEXT_PART");
        assertThat(result.path("items").valueStream().skip(1)).allSatisfy(item -> {
            assertThat(item.path("kind").asString()).isEqualTo("SIMILAR");
            assertThat(item.at("/reasons/genres/0").asString()).isEqualTo("Drama");
            assertThat(item.at("/reasons/people")).isEmpty();
        });
    }

    @Test
    void fixedSelectionAndSummaryBatchAcrossEmptySuppressedAndPopulatedRows() {
        UUID seed = title();
        assertStatements(0);
        complete(user, episode(seed), 1);
        UUID sibling = title();
        title();
        assertStatements(0);
        title();
        assertStatements(3);
        franchise(seed, sibling);
        jdbc.update("DELETE FROM title_genres WHERE title_id = ?", seed);
        assertStatements(1);
        addGenre(seed);
        for (int i = 0; i < 20; i++) {
            title();
        }
        assertStatements(12);
    }

    @Test
    void peerCommitAfterSelectionChangesOnlyTheFollowingRequest() throws Exception {
        UUID seed = title();
        UUID candidate = title();
        franchise(seed, candidate);
        complete(user, episode(seed), 1);
        try (var peer = Executors.newSingleThreadExecutor()) {
            doAnswer(invocation -> {
                Object selected = invocation.callRealMethod();
                assertThat(jdbc.queryForObject("SHOW transaction_isolation", String.class)).isEqualTo("repeatable read");
                assertThat(jdbc.queryForObject("SHOW transaction_read_only", String.class)).isEqualTo("on");
                int changed = peer.submit(() -> jdbc.update("UPDATE titles SET status = 'ARCHIVED' WHERE id = ?",
                        candidate)).get(10, TimeUnit.SECONDS);
                assertThat(changed).isOne();
                return selected;
            }).doCallRealMethod().when(reader).select(user, MovieVisibility.PUBLISHED_ONLY);
            assertIds(row(viewer), candidate);
            assertEmpty(row(viewer));
        }
    }

    private void assertStatements(int count) {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        boolean enabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            clearInvocations(client);
            long start = stats.getPrepareStatementCount();
            assertThat(service.find(user).items()).hasSize(count);
            assertThat(stats.getPrepareStatementCount() - start).isEqualTo(count == 0 ? 0 : 3);
            assertThat(mockingDetails(client).getInvocations().stream()
                    .filter(call -> call.getMethod().getName().equals("sql"))).hasSize(1);
        } finally {
            stats.setStatisticsEnabled(enabled);
        }
    }

    private String authenticate(UUID id, String role) {
        String email = id + "@example.test";
        DatabaseFixtures.insertUser(jdbc, id, email, "unused", "Viewer", null);
        jdbc.update("INSERT INTO user_roles SELECT ?, id FROM roles WHERE name = ?", id, role);
        return "Bearer " + sessions.tokenFor(id, email, role);
    }

    private JsonNode row(String caller) throws Exception {
        var result = mvc.perform(get(PATH).header("Authorization", caller))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andReturn().getResponse();
        return mapper.readTree(result.getContentAsByteArray());
    }

    private void assertEmpty(JsonNode result) {
        assertThat(result.path("seed").isNull()).isTrue();
        assertThat(result.path("items")).isEmpty();
    }

    private void assertSeed(JsonNode result, UUID title, String reason) {
        assertThat(result.at("/seed/titleId").asString()).isEqualTo(title.toString());
        assertThat(result.at("/seed/displayTitle").asString()).isEqualTo("Title " + title);
        assertThat(result.at("/seed/reason").asString()).isEqualTo(reason);
    }

    private void assertIds(JsonNode result, UUID... expected) {
        assertThat(result.path("items").valueStream().map(item -> UUID.fromString(item.at("/title/id").asString())))
                .containsExactly(expected);
    }

    private UUID firstUuid(UUID a, UUID b) {
        return List.of(a, b).stream().min(Comparator.comparing(UUID::toString)).orElseThrow();
    }

    private Timestamp at(int second) {
        return Timestamp.from(BASE.plusSeconds(second));
    }

    private UUID title() {
        UUID id = UUID.randomUUID();
        titles.add(id);
        Timestamp time = at(titles.size());
        DatabaseFixtures.insertTitle(jdbc, id, "Title " + id, "rc2-" + id, "Fixture", "PUBLISHED",
                "TV_SEASON", 2026, time, time);
        addEpisode(id, 1, "PUBLISHED");
        addGenre(id);
        return id;
    }

    private void addGenre(UUID id) {
        jdbc.update("INSERT INTO title_genres (title_id, genre_id) VALUES (?, ?)", id, genre);
    }

    private UUID episode(UUID title) {
        return EpisodeFixtures.episode(jdbc, title);
    }

    private UUID addEpisode(UUID title, int ordinal, String status) {
        UUID id = UUID.randomUUID();
        boolean publish = "PUBLISHED".equals(status);
        EpisodeFixtures.insertEpisode(jdbc, id, title, ordinal, Integer.toString(ordinal), publish ? "DRAFT" : status, at(0));
        if (publish) {
            DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), id, 60, at(0), user);
            jdbc.update("update episodes set status='PUBLISHED' where id=?", id);
        }
        return id;
    }

    private void rate(UUID viewerId, UUID title, String rating, int second) {
        jdbc.update("INSERT INTO ratings VALUES (gen_random_uuid(), ?, ?, ?, ?, ?)",
                viewerId, title, new BigDecimal(rating), at(0), at(second));
    }

    private void track(UUID viewerId, UUID title, String status) {
        jdbc.update("INSERT INTO library_entries VALUES (?, ?, ?, now(), now())", viewerId, title, status);
    }

    private void complete(UUID viewerId, UUID episode, int second) {
        jdbc.update("INSERT INTO watch_history VALUES (gen_random_uuid(), ?, ?, ?, ?, ?)",
                viewerId, episode, at(0), at(second), at(second));
    }

    private void historyWithoutCompletion(UUID episode) {
        jdbc.update("INSERT INTO watch_history VALUES (gen_random_uuid(), ?, ?, now(), now(), null)", user, episode);
    }

    private void started(UUID viewerId, UUID episode) {
        DatabaseFixtures.insertProgress(jdbc, viewerId, episode, 0, 60, false, at(0), at(0));
    }

    private UUID franchise(UUID... members) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO franchises (id, name, slug, status, created_at, updated_at)
                VALUES (?, 'Fixture group', ?, 'PUBLISHED', now(), now())
                """, id, "rc2-" + id);
        franchises.add(id);
        for (int i = 0; i < members.length; i++) {
            jdbc.update("UPDATE titles SET franchise_id = ?, franchise_order = ? WHERE id = ?", id, i + 1, members[i]);
        }
        return id;
    }

    private void role(UUID title, String role) {
        jdbc.update("UPDATE titles SET franchise_role = ? WHERE id = ?", role, title);
    }
}
