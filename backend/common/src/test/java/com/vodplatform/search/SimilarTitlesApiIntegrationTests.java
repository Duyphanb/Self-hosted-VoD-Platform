package com.vodplatform.search;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.common.VodBackendApplication;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import jakarta.persistence.EntityManagerFactory;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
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
class SimilarTitlesApiIntegrationTests implements PostgresTestDatabase {
    private static final String PATH = "/api/v1/titles/{titleId}/similar";
    private static final Instant BASE = Instant.parse("2026-01-01T00:00:00Z");

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired SimilarTitlesService service;
    @Autowired EntityManagerFactory factory;
    @MockitoSpyBean SimilarTitlesReader reader;
    @MockitoSpyBean JdbcClient client;
    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();

    private final List<UUID> titles = new ArrayList<>();
    private final List<UUID> franchises = new ArrayList<>();
    private final List<UUID> genres = new ArrayList<>();
    private final List<UUID> people = new ArrayList<>();
    private final UUID reviewer = UUID.randomUUID();
    private String viewer;
    private String admin;

    @BeforeEach
    void createFixtures() {
        DatabaseFixtures.insertUser(jdbc, reviewer, reviewer + "@example.test", "unused", "fixture", null);
        viewer = "Bearer " + sessions.token("ROLE_USER");
        admin = "Bearer " + sessions.token("ROLE_ADMIN");
        for (String label : List.of("A", "B", "C", "D", "E", "F", "G")) {
            UUID id = UUID.randomUUID();
            jdbc.update("INSERT INTO genres (id, name, slug) VALUES (?, ?, ?)", id, "RC1 " + label, "rc1-" + label);
            genres.add(id);
        }
        for (String name : List.of("An", "Bình", "Chi", "Dung")) {
            UUID id = UUID.randomUUID();
            jdbc.update("INSERT INTO people (id, name, slug) VALUES (?, ?, ?)", id, name, "rc1-" + id);
            people.add(id);
        }
    }

    @AfterEach
    void removeFixtures() {
        titles.forEach(id -> EpisodeFixtures.removeTitle(jdbc, id));
        DatabaseFixtures.removeUser(jdbc, reviewer);
        genres.forEach(id -> jdbc.update("DELETE FROM genres WHERE id = ?", id));
        people.forEach(id -> jdbc.update("DELETE FROM people WHERE id = ?", id));
        franchises.forEach(id -> jdbc.update("DELETE FROM franchises WHERE id = ?", id));
    }

    @Test
    void authenticationValidationAndSubjectVisibilityApplyToBothRoles() throws Exception {
        UUID subject = title(0, "A");
        mvc.perform(get(PATH, subject)).andExpect(status().isUnauthorized());
        for (String invalid : List.of("", " ", "-1", "0", "21", "1.5", "abc", "2147483648")) {
            mvc.perform(get(PATH, subject).param("size", invalid).header("Authorization", viewer))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        for (String state : List.of("DRAFT", "ARCHIVED")) {
            jdbc.update("UPDATE titles SET status = ? WHERE id = ?", state, subject);
            for (String caller : List.of(admin, viewer)) {
                for (UUID id : List.of(subject, UUID.randomUUID())) {
                    mvc.perform(get(PATH, id).header("Authorization", caller))
                            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
                }
            }
        }
    }

    @Test
    void onlyLocalGenreAssignmentsAndVisibleCurrentAssetsQualify() throws Exception {
        UUID subject = title(0, "A");
        credit(subject, 0, "ACTOR");
        credit(subject, 1, "DIRECTOR");
        credit(playable(1, "B"), 0, "ACTOR");
        credit(playable(2, ""), 1, "DIRECTOR");
        title(3, "A");
        asset(title(4, "A"), "PROCESSING");
        for (String hidden : List.of("DRAFT", "ARCHIVED")) {
            jdbc.update("UPDATE titles SET status = ? WHERE id = ?", hidden, playable(5, "A"));
            jdbc.update("UPDATE episodes SET status = ? WHERE title_id = ?", hidden, playable(6, "A"));
        }
        assertThat(items(subject, viewer)).isEmpty();
        assertThat(items(title(0, ""), viewer)).isEmpty();
        UUID match = playable(7, "AB");
        asset(match, "FAILED");
        JsonNode result = items(subject, viewer);
        assertIds(result, match);
        assertThat(result).isEqualTo(items(subject, admin));
        assertThat(result.get(0).path("title").path("availability").asString()).isEqualTo("PLAYABLE");
        assertThat(result.get(0).path("reasons").path("people")).isEmpty();
        assertThat(result.get(0).path("reasons").path("genres").valueStream().map(JsonNode::asString))
                .containsExactly("RC1 A");
        jdbc.update("DELETE FROM title_genres WHERE title_id = ? AND genre_id = ?", match, genres.getFirst());
        assertThat(items(subject, viewer)).isEmpty();
    }

    @Test
    void ranksByFullIntersectionThenJaccardDistinctPeopleTimeAndPostgresUuid() throws Exception {
        UUID subject = playable(0, "ABCD");
        credit(subject, 0, "ACTOR");
        credit(subject, 0, "DIRECTOR");
        credit(subject, 1, "DIRECTOR");
        credit(subject, 2, "ACTOR");
        UUID mostShared = playable(1, "ABCD");
        UUID three = playable(2, "ABCEFG");
        UUID exact = playable(3, "AB");
        UUID triple = playable(4, "ABE");
        UUID pair = playable(5, "ABE");
        UUID dualRole = playable(6, "ABE");
        UUID newest = playable(8, "ABE");
        UUID first = playable(7, "ABE");
        UUID second = playable(7, "ABE");
        for (UUID id : List.of(triple, pair, dualRole)) {
            credit(id, 0, "DIRECTOR");
        }
        credit(dualRole, 0, "ACTOR");
        credit(pair, 1, "ACTOR");
        credit(triple, 1, "ACTOR");
        credit(triple, 2, "ACTOR");
        credit(triple, 3, "ACTOR");
        var ties = List.of(first, second).stream().sorted(java.util.Comparator.comparing(UUID::toString)).toList();
        JsonNode result = items(subject, viewer);
        assertIds(result, mostShared, three, exact, triple, pair, dualRole, newest, ties.get(0), ties.get(1));
        assertThat(result.get(1).path("reasons").path("genres").valueStream().map(JsonNode::asString))
                .containsExactly("RC1 A", "RC1 B");
        assertThat(result.get(3).path("reasons").path("people").valueStream().map(JsonNode::asString))
                .containsExactly("An", "Bình");
        assertThat(result.get(5).path("reasons").path("people").size()).isOne();
        assertThat(items(subject, viewer)).isEqualTo(result);
        assertThat(items(subject, admin)).isEqualTo(result);
    }

    @Test
    void excludesTheSubjectsFranchiseAndKeepsTheBestPartBeforeLimitingOnlyWhileVisible() throws Exception {
        UUID subject = playable(0, "A");
        UUID sibling = playable(5, "A");
        UUID best = playable(4, "A");
        UUID other = playable(3, "A");
        UUID standalone = playable(2, "A");
        JsonNode independent = items(subject, viewer);
        assertIds(independent, sibling, best, other, standalone);
        UUID home = franchise(subject, sibling);
        UUID group = franchise(other, best);
        JsonNode limited = items(subject, viewer, 2);
        assertIds(limited, best, standalone);
        assertThat(limited.get(0).path("title").path("franchise").path("id").asString()).isEqualTo(group.toString());
        jdbc.update("UPDATE franchises SET status = 'ARCHIVED' WHERE id = ?", group);
        jdbc.update("UPDATE franchises SET status = 'DRAFT' WHERE id = ?", home);
        assertThat(items(subject, viewer)).isEqualTo(independent);
    }

    @Test
    void selectionAndBatchCostStayFixedAcrossCandidateCountsSizesAndFranchiseMembership() throws Exception {
        UUID subject = title(0, "A");
        assertStatements(subject, 1, 0);
        playable(1, "A");
        assertStatements(subject, 1, 1);
        for (int i = 2; i <= 21; i++) {
            UUID candidate = playable(i, "A");
            if (i == 12) {
                franchise(candidate);
            }
        }
        assertStatements(subject, 1, 1);
        assertStatements(subject, 12, 12);
        assertStatements(subject, 20, 20);
        assertThat(items(subject, viewer).size()).isEqualTo(12);
        assertThat(items(subject, viewer, 20).size()).isEqualTo(20);
        assertThat(items(subject, viewer, 1).size()).isOne();
    }

    private void assertStatements(UUID subject, int size, int expected) {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        boolean enabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            clearInvocations(client);
            long start = stats.getPrepareStatementCount();
            assertThat(service.find(subject, size).items()).hasSize(expected);
            assertThat(stats.getPrepareStatementCount() - start).isEqualTo(expected == 0 ? 0 : 3);
            assertThat(mockingDetails(client).getInvocations().stream()
                    .filter(call -> call.getMethod().getName().equals("sql"))).hasSize(1);
        } finally {
            stats.setStatisticsEnabled(enabled);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"archive", "removeApproval"})
    void aPeerCommitBetweenSelectionAndHydrationAffectsOnlyTheNextRequest(String change) throws Exception {
        UUID subject = title(0, "A");
        UUID candidate = playable(1, "A");
        try (var peer = Executors.newSingleThreadExecutor()) {
            doAnswer(invocation -> {
                Object selected = invocation.callRealMethod();
                assertThat(jdbc.queryForObject("SHOW transaction_isolation", String.class)).isEqualTo("repeatable read");
                assertThat(jdbc.queryForObject("SHOW transaction_read_only", String.class)).isEqualTo("on");
                int affected = peer.submit(() -> change.equals("archive")
                        ? jdbc.update("UPDATE titles SET status = 'ARCHIVED' WHERE id = ?", candidate)
                        : removeApproval(candidate)).get(10, TimeUnit.SECONDS);
                assertThat(affected).isOne();
                return selected;
            }).doCallRealMethod().when(reader).find(subject, 12, MovieVisibility.PUBLISHED_ONLY);
            JsonNode before = items(subject, viewer);
            assertIds(before, candidate);
            assertThat(before.get(0).path("title").path("availability").asString()).isEqualTo("PLAYABLE");
            assertThat(items(subject, viewer)).isEmpty();
        }
    }

    private JsonNode items(UUID subject, String caller, int... size) throws Exception {
        var request = get(PATH, subject).header("Authorization", caller);
        if (size.length > 0) {
            request.param("size", Integer.toString(size[0]));
        }
        var response = mvc.perform(request).andExpect(status().isOk()).andReturn().getResponse();
        return mapper.readTree(response.getContentAsByteArray()).path("items");
    }

    private static void assertIds(JsonNode items, UUID... ids) {
        assertThat(items.valueStream().map(item -> UUID.fromString(item.path("title").path("id").asString())))
                .containsExactly(ids);
    }

    private UUID playable(int second, String assignments) {
        UUID id = title(second, assignments);
        asset(id, "READY");
        return id;
    }

    private UUID title(int second, String assignments) {
        UUID id = UUID.randomUUID();
        Timestamp at = Timestamp.from(BASE.plusSeconds(second));
        DatabaseFixtures.insertTitle(jdbc, id, "Fixture", "rc1-" + id, "Similar titles", "PUBLISHED",
                "TV_SEASON", 2026, at, at);
        titles.add(id);
        EpisodeFixtures.insertEpisode(jdbc, UUID.randomUUID(), id, 1, "1", "DRAFT", at);
        for (char letter : assignments.toCharArray()) {
            jdbc.update("INSERT INTO title_genres (title_id, genre_id) VALUES (?, ?)", id, genres.get(letter - 'A'));
        }
        return id;
    }

    private int removeApproval(UUID title) {
        UUID episode = EpisodeFixtures.episode(jdbc,title);
        DatabaseFixtures.removeAssets(jdbc, episode);
        return jdbc.queryForObject("select count(*) from episodes where id=? and not exists "
                + "(select from released_episode_assets where episode_id=?)", Integer.class, episode, episode);
    }

    private void asset(UUID id, String status) {
        if ("READY".equals(status)) {
            UUID episode = EpisodeFixtures.episode(jdbc,id);
            DatabaseFixtures.insertApproved(jdbc,UUID.randomUUID(),episode,60,null,reviewer);
            jdbc.update("update episodes set status='PUBLISHED' where id=?",episode);
            return;
        }
        DatabaseFixtures.insertAsset(jdbc, UUID.randomUUID(), EpisodeFixtures.episode(jdbc, id), status,
                status.equals("READY") ? 60 : null, null, null);
    }

    private void credit(UUID title, int person, String role) {
        jdbc.update("INSERT INTO title_credits (title_id, person_id, credit_role) VALUES (?, ?, ?)",
                title, people.get(person), role);
    }

    private UUID franchise(UUID... members) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO franchises (id, name, slug, status, created_at, updated_at)
                VALUES (?, 'Fixture group', ?, 'PUBLISHED', now(), now())
                """, id, "rc1-" + id);
        franchises.add(id);
        for (int i = 0; i < members.length; i++) {
            jdbc.update("UPDATE titles SET franchise_id = ?, franchise_order = ? WHERE id = ?", id, i + 1, members[i]);
        }
        return id;
    }
}
