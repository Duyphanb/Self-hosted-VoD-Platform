package com.vodplatform.search;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.auth.persistence.AuthSessionRepository;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = VodBackendApplication.class,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class HomeAvailabilityApiIntegrationTests implements PostgresTestDatabase {
    private static final String PATH = "/api/v1/home/availability";
    private static final UUID FIRST = UUID.fromString("00000000-0000-0000-0000-000000000001");
    private static final UUID LAST = UUID.fromString("ffffffff-ffff-ffff-ffff-ffffffffffff");

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired HomeAvailabilityService service;
    @Autowired EntityManagerFactory factory;
    @Autowired PlatformTransactionManager transactions;
    @MockitoSpyBean AuthSessionRepository sessions;
    @MockitoSpyBean HomeAvailabilityReader reader;
    @MockitoSpyBean JdbcClient client;
    @RegisterExtension
    final BearerSessionFixture tokens = new BearerSessionFixture();

    private final List<UUID> titles = new ArrayList<>();
    private final UUID reviewer = UUID.randomUUID();
    private String viewer;
    private String admin;

    @BeforeEach
    void signIn() {
        DatabaseFixtures.insertUser(jdbc, reviewer, reviewer + "@example.test", "unused", "fixture", null);
        viewer = "Bearer " + tokens.token("ROLE_USER");
        admin = "Bearer " + tokens.token("ROLE_ADMIN");
    }

    @AfterEach
    void cleanUp() {
        titles.forEach(id -> EpisodeFixtures.removeTitle(jdbc, id));
        DatabaseFixtures.removeUser(jdbc, reviewer);
    }

    @Test
    void requiresAuthenticationAndAnExplicitValidTabAndRejectsInvalidSizes() throws Exception {
        mvc.perform(get(PATH).param("tab", "added")).andExpect(status().isUnauthorized());
        for (String suffix : List.of("", "?tab=", "?tab=ADDED", "?tab=latest", "?tab=added&tab=episodes",
                "?tab=added&size=", "?tab=added&size=0", "?tab=episodes&size=21", "?tab=added&size=1.5",
                "?tab=added&size=-1", "?tab=added&size=2147483648", "?tab=added&size=1&size=2")) {
            mvc.perform(get(PATH + suffix).header("Authorization", viewer))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        doThrow(new DataAccessResourceFailureException("fixture")).when(sessions).readState(any(), eq(false));
        mvc.perform(get(PATH + "?tab=episodes").header("Authorization", admin))
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.code").value("AUTH_STATE_UNAVAILABLE"));
    }

    @Test
    void addedUsesOnlyMarkersAndCurrentPlayabilityWithLiveBeforeLegacyForEveryRole() throws Exception {
        assertThat(items(viewer, "added")).isEmpty();
        UUID legacyA = title(90);
        UUID legacyB = title(90);
        jdbc.update("UPDATE titles SET first_playable_source = 'LEGACY' WHERE id IN (?, ?)", legacyA, legacyB);
        jdbc.update("UPDATE episodes SET first_playable_kind = 'LEGACY' WHERE title_id IN (?, ?)", legacyA, legacyB);
        UUID a = title(1);
        UUID b = title(1);
        UUID film = title(2);
        jdbc.update("UPDATE titles SET status = 'DRAFT' WHERE id = ?", film);
        jdbc.update("UPDATE titles SET content_type = 'MOVIE' WHERE id = ?", film);
        jdbc.update("UPDATE titles SET status = 'PUBLISHED' WHERE id = ?", film);
        update(film, 2, "Excluded", 5, FIRST);
        jdbc.update("UPDATE titles SET status = 'DRAFT' WHERE id = ?", title(5));
        jdbc.update("UPDATE episodes SET status = 'ARCHIVED' WHERE title_id = ?", title(6));
        DatabaseFixtures.removeAssets(jdbc, EpisodeFixtures.episode(jdbc, title(7)));
        UUID unmarked = title(8);
        jdbc.update("UPDATE episodes SET first_playable_at = NULL, first_playable_kind = NULL WHERE title_id = ?",
                unmarked);
        jdbc.update("UPDATE titles SET first_playable_at = NULL, first_playable_source = NULL WHERE id = ?", unmarked);
        for (String caller : List.of(viewer, admin)) {
            var row = items(caller, "added");
            assertThat(ids(row)).containsExactly(film, lower(a, b), higher(a, b),
                    lower(legacyA, legacyB), higher(legacyA, legacyB));
            for (var item : row) {
                assertThat(item.path("episodes")).isEmpty();
                assertThat(item.path("remainingEpisodeCount").asInt()).isZero();
            }
            assertThat(ids(items(caller, "added&size=1"))).containsExactly(film);
            assertThat(items(caller, "episodes")).isEmpty();
        }
    }

    @Test
    void updateGroupFallsBackAtItsOwnRankAndCountsOnlyPlayableLabels() throws Exception {
        UUID a = title(1);
        UUID b = title(2);
        UUID hidden = title(3);
        update(hidden, 2, "Hidden", 99, FIRST);
        jdbc.update("UPDATE titles SET status = 'ARCHIVED' WHERE id = ?", hidden);
        update(b, 2, "Other", 8, LAST);
        update(a, 2, "Old", 6, LAST);
        update(a, 3, "Other group at same time", 6, LAST);
        for (int i = 4; i <= 8; i++) {
            update(a, i, i == 7 ? null : "Part " + i, 6, FIRST);
        }
        var draft = update(a, 9, "Draft", 6, FIRST);
        var lost = update(a, 10, "Lost", 6, FIRST);
        var latest = update(a, 11, "New", 10, UUID.randomUUID());
        jdbc.update("UPDATE episodes SET status = 'DRAFT' WHERE id = ?", draft);
        DatabaseFixtures.removeAssets(jdbc, lost);
        var newest = items(viewer, "episodes&size=1");
        assertThat(ids(newest)).containsExactly(a);
        assertThat(newest.at("/0/episodes/0/episodeId").asString()).isEqualTo(latest.toString());
        jdbc.update("UPDATE episodes SET status = 'ARCHIVED' WHERE id = ?", latest);
        for (String caller : List.of(viewer, admin)) {
            assertThat(ids(items(caller, "episodes&size=1"))).containsExactly(b);
            var row = items(caller, "episodes");
            assertThat(ids(row)).containsExactly(b, a);
            assertThat(row.at("/1/episodes").valueStream().map(e -> e.path("displayLabel").asString()))
                    .containsExactly("Part 8", "7", "Part 6");
            assertThat(row.at("/1/remainingEpisodeCount").asInt()).isEqualTo(2);
        }
        jdbc.update("UPDATE episodes SET status = 'DRAFT' WHERE id = ?", lost);
        jdbc.update("UPDATE episodes SET status = 'PUBLISHED' WHERE id = ?", latest);
        assertThat(ids(items(viewer, "episodes"))).containsExactly(a, b);
        DatabaseFixtures.removeAssets(jdbc, latest);
        assertThat(ids(items(viewer, "episodes"))).containsExactly(b, a);
    }

    @Test
    void tiedCardsAndTemporarilyTiedOrdinalsUsePostgresUuidOrder() throws Exception {
        UUID a = title(1);
        UUID b = title(2);
        UUID x = update(a, 2, "A", 5, LAST);
        UUID y = update(a, 3, "B", 5, LAST);
        update(b, 2, "C", 5, FIRST);
        assertThat(ids(items(viewer, "episodes"))).containsExactly(lower(a, b), higher(a, b));
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            tx.setRollbackOnly();
            jdbc.execute("SET CONSTRAINTS ux_episodes_title_ordinal DEFERRED");
            jdbc.update("UPDATE episodes SET ordinal = 2 WHERE id = ?", y);
            var cards = reader.select("episodes", 2, MovieVisibility.PUBLISHED_ONLY);
            var labels = cards.stream().filter(card -> card.id().equals(a)).findFirst().orElseThrow().episodes();
            assertThat(labels).extracting(HomeAvailabilityResponse.Episode::episodeId)
                    .containsExactly(lower(x, y), higher(x, y));
        });
    }

    @Test
    void bothTabsUseOneSelectionAndThreeBatchStatementsRegardlessOfCardCount() throws Exception {
        for (int i = 1; i <= 21; i++) {
            update(title(i), 2, "Update", 40 + i, UUID.randomUUID());
        }
        for (String tab : List.of("added", "episodes")) {
            assertThat(items(viewer, tab)).hasSize(12);
            assertThat(items(viewer, tab + "&size=20")).hasSize(20);
            assertStatements(tab, 1);
            assertStatements(tab, 20);
        }
    }

    @Test
    void peerArchiveBetweenSelectionAndHydrationOnlyAffectsTheNextSnapshot() throws Exception {
        UUID title = title(1);
        update(title, 2, "Update", 2, FIRST);
        try (var peer = Executors.newSingleThreadExecutor()) {
            doAnswer(invocation -> {
                Object cards = invocation.callRealMethod();
                assertThat(jdbc.queryForObject("SHOW transaction_isolation", String.class)).isEqualTo("repeatable read");
                assertThat(jdbc.queryForObject("SHOW transaction_read_only", String.class)).isEqualTo("on");
                int changed = peer.submit(() -> jdbc.update("UPDATE titles SET status = 'ARCHIVED' WHERE id = ?",
                        title)).get(10, TimeUnit.SECONDS);
                assertThat(changed).isOne();
                return cards;
            }).doCallRealMethod().when(reader).select("episodes", 12, MovieVisibility.PUBLISHED_ONLY);
            assertThat(ids(items(viewer, "episodes"))).containsExactly(title);
            assertThat(items(viewer, "episodes")).isEmpty();
        }
    }

    private void assertStatements(String tab, int size) {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        boolean enabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            clearInvocations(client);
            long start = stats.getPrepareStatementCount();
            assertThat(service.find(tab, size).items()).hasSize(size);
            assertThat(stats.getPrepareStatementCount() - start).isEqualTo(3);
            assertThat(mockingDetails(client).getInvocations().stream()
                    .filter(call -> call.getMethod().getName().equals("sql"))).hasSize(1);
        } finally {
            stats.setStatisticsEnabled(enabled);
        }
    }

    private JsonNode items(String caller, String query) throws Exception {
        var response = mvc.perform(get(PATH + "?tab=" + query).header("Authorization", caller))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"))
                .andReturn().getResponse();
        return mapper.readTree(response.getContentAsByteArray()).path("items");
    }

    private List<UUID> ids(JsonNode items) {
        return items.valueStream().map(item -> UUID.fromString(item.at("/title/id").asString())).toList();
    }

    private UUID lower(UUID a, UUID b) {
        return a.toString().compareTo(b.toString()) < 0 ? a : b;
    }

    private UUID higher(UUID a, UUID b) {
        return a.equals(lower(a, b)) ? b : a;
    }

    private Timestamp at(int second) {
        return Timestamp.from(Instant.parse("2026-01-01T00:00:00Z").plusSeconds(second));
    }

    private UUID title(int second) {
        UUID id = UUID.randomUUID();
        titles.add(id);
        DatabaseFixtures.insertTitle(jdbc, id, "Title " + id, "home-" + id, "Fixture", "PUBLISHED",
                "TV_SEASON", 2026, at(0), at(0));
        jdbc.update("UPDATE titles SET first_playable_at = ?, first_playable_source = 'LIVE' WHERE id = ?",
                at(second), id);
        UUID episode = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, episode, id, 1, "1", "DRAFT", at(0));
        DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), episode, 60, at(0), reviewer);
        jdbc.update("UPDATE episodes SET status='PUBLISHED', first_playable_at = ?, first_playable_kind = 'LAUNCH' WHERE id = ?",
                at(second), episode);
        return id;
    }

    private UUID update(UUID title, int ordinal, String label, int second, UUID group) {
        UUID id = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, id, title, ordinal, label, "DRAFT", at(0));
        DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), id, 60, at(0), reviewer);
        jdbc.update("""
                UPDATE episodes SET status='PUBLISHED', first_playable_at = ?, first_playable_kind = 'UPDATE', first_playable_group_id = ?
                WHERE id = ?
                """, at(second), group, id);
        return id;
    }
}
