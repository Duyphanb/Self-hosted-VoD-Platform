package com.vodplatform.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
import java.util.List;
import java.util.Map;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = VodBackendApplication.class,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc
class BrowseIntegrationTests implements PostgresTestDatabase {
    private static final String PATH = "/api/v1/titles";
    private static final Timestamp BASE = Timestamp.from(Instant.parse("2026-01-01T00:00:00Z"));

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired BrowseService service;
    @Autowired EntityManagerFactory factory;
    @MockitoSpyBean JdbcClient client;
    @MockitoSpyBean MovieService movies;
    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();

    private final List<UUID> titles = new ArrayList<>();
    private final List<UUID> genres = new ArrayList<>();
    private final UUID user = UUID.randomUUID();
    private final UUID admin = UUID.randomUUID();
    private String viewer;
    private String other;

    @BeforeEach
    void callers() {
        String email = user + "@example.test";
        DatabaseFixtures.insertUser(jdbc, user, email, "unused", "Browse", null);
        jdbc.update("INSERT INTO user_roles SELECT ?, id FROM roles WHERE name = 'ROLE_USER'", user);
        viewer = "Bearer " + sessions.tokenFor(user, email, "ROLE_USER");
        String address = admin + "@example.test";
        DatabaseFixtures.insertUser(jdbc, admin, address, "unused", "Second viewer", null);
        jdbc.update("INSERT INTO user_roles SELECT ?, id FROM roles WHERE name = 'ROLE_ADMIN'", admin);
        other = "Bearer " + sessions.tokenFor(admin, address, "ROLE_ADMIN");
    }

    @AfterEach
    void cleanup() {
        jdbc.update("delete from vietsub_history where reviewer=?", user);
        DatabaseFixtures.removeUser(jdbc, user);
        DatabaseFixtures.removeUser(jdbc, admin);
        titles.forEach(id -> EpisodeFixtures.removeTitle(jdbc, id));
        genres.forEach(id -> jdbc.update("DELETE FROM genres WHERE id = ?", id));
    }

    @Test
    void optionsAndIndependentRequiredGenreRespectVisibilityEvenWithoutAssets() throws Exception {
        UUID anime = genre("Anime");
        UUID action = genre("Action");
        UUID comedy = genre("Comedy");
        UUID hidden = genre("Hidden");
        genre("Unused");
        UUID first = title(2025, anime, action);
        UUID second = title(2024, anime, comedy);
        UUID both = title(null, action, comedy);
        UUID draft = title(2024, hidden);
        jdbc.update("UPDATE titles SET status = 'DRAFT' WHERE id = ?", draft);
        var options = mvc.perform(get(PATH + "/genre-options").header("Authorization", other))
                .andExpect(status().isOk()).andReturn().getResponse();
        assertIds(mapper.readTree(options.getContentAsByteArray()), action, anime, comedy);
        ids(other, "genreId=" + hidden);
        ids(other, "genre=hidden");
        String group = "genreId=" + action + "&genreId=" + comedy;
        ids(viewer, group + "&genreId=" + action, both);
        ids(viewer, group + "&genreMode=AND&yearFrom=1888");
        String tab = group + "&genreMode=OR&requiredGenreId=" + anime;
        ids(viewer, tab + "&type=MOVIE&type=TV_SEASON&sort=release-desc", first, second);
        ids(viewer, tab + "&yearFrom=2024&yearTo=2024", second);
        ids(viewer, tab + "&yearFrom=2025", first);
        ids(viewer, tab + "&type=MOVIE");
        UUID film = title(2023, anime, comedy);
        jdbc.update("UPDATE titles SET status = 'DRAFT' WHERE id = ?", film);
        episode(film, 1);
        jdbc.update("UPDATE titles SET content_type = 'MOVIE' WHERE id = ?", film);
        jdbc.update("UPDATE titles SET status = 'PUBLISHED' WHERE id = ?", film);
        ids(viewer, tab + "&type=MOVIE", film);
        var mixed = page(viewer, tab + "&type=MOVIE&type=TV_SEASON&sort=release-asc&size=2");
        assertIds(mixed.path("items"), film, second);
        assertThat(mixed.at("/page/totalElements").asInt()).isEqualTo(3);
        ids(viewer, "genreId=" + UUID.randomUUID() + "&genreId=" + anime);
        ids(viewer, "requiredGenreId=" + anime + "&genreId=" + UUID.randomUUID()
                + "&genreId=" + comedy + "&genreMode=OR&yearFrom=2024", second);
    }

    @Test
    void addedKeepsHistoricalRankThroughAssetLossAndRecoveryAndIgnoresLegacyTime() throws Exception {
        UUID unmarked = title(null);
        UUID legacy = title(null);
        UUID laterLegacy = title(null);
        UUID first = title(null);
        UUID tied = title(null);
        UUID older = title(null);
        mark(legacy, "LEGACY", 9);
        mark(laterLegacy, "LEGACY", 10);
        mark(first, "LIVE", 2);
        mark(tied, "LIVE", 2);
        mark(older, "LIVE", 1);
        UUID episode = episode(first, 1);
        UUID[] order = {first, tied, older, legacy, laterLegacy, unmarked};
        ids(viewer, "sort=added", order);
        DatabaseFixtures.removeAssets(jdbc, episode);
        var before = page(viewer, "sort=added");
        assertIds(before.path("items"), order);
        assertThat(before.at("/items/0/availability").asString()).isEqualTo("UNAVAILABLE");
        ready(episode);
        var after = page(viewer, "sort=added");
        assertIds(after.path("items"), order);
        assertThat(after.at("/items/0/availability").asString()).isEqualTo("PLAYABLE");
        ids(viewer, "sort=added&size=1&page=1", tied);
        ids(viewer, "sort=added&size=2&page=2", laterLegacy, unmarked);
    }

    @Test
    void exactRatingsAndTrackingAreCallerOnlyAndNullsStayLastBothWays() throws Exception {
        UUID empty = title(null);
        UUID a = title(2024);
        UUID b = title(2024);
        UUID low = title(2000);
        rate(a, "8.7");
        rate(b, "8.7");
        rate(low, "8.6");
        track(a);
        ids(viewer, "sort=release-asc", low, a, b, empty);
        ids(viewer, "sort=release-desc", a, b, low, empty);
        ids(viewer, "sort=rating-asc", low, a, b, empty);
        ids(viewer, "sort=rating-desc", a, b, low, empty);
        ids(viewer, "sort=rating-desc&size=1&page=1", b);
        ids(other, "sort=rating-desc&userId=" + user, empty, a, b, low);
        ids(viewer, "ratingMin=8.70&ratingMax=8.7&unrated=false&libraryStatus=NONE", b);
        ids(viewer, "libraryStatus=PLANNING&libraryStatus=WATCHING&ratingMin=8.7", a);
        ids(viewer, "ratingMax=8.6", low);
        ids(viewer, "unrated=true", empty);
        ids(other, "ratingMin=1");
        ids(other, "libraryStatus=WATCHING");
        jdbc.update("INSERT INTO ratings VALUES (gen_random_uuid(), ?, ?, 10, now(), now())", admin, low);
        jdbc.update("INSERT INTO library_entries VALUES (?, ?, 'PAUSED', now(), now())", admin, a);
        ids(other, "ratingMin=10.0&ratingMax=10&libraryStatus=NONE", low);
        ids(other, "libraryStatus=PAUSED&unrated=true", a);
        ids(viewer, "libraryStatus=PAUSED");
        ids(viewer, "ratingMin=10");
        ids(viewer, "sort=release-desc&size=1&page=1", b);
        var past = page(viewer, "sort=rating-desc&ratingMin=8.7&size=1&page=2");
        assertThat(past.path("items")).isEmpty();
        assertThat(past.at("/page/totalElements").asInt()).isEqualTo(2);
        assertThat(past.at("/page/totalPages").asInt()).isEqualTo(2);
    }

    @Test
    void currentPlayableSetExcludesHiddenAndMissingAssetsAndKeepsStoredProgress() throws Exception {
        UUID series = title(2025);
        UUID missing = title(2025);
        UUID one = episode(series, 1);
        track(series);
        rate(series, "9");
        DatabaseFixtures.insertProgress(jdbc, user, one, 0, 60, false, BASE, BASE);
        ids(viewer, "progress=NOT_STARTED&libraryStatus=WATCHING", series);
        ids(viewer, "progress=IN_PROGRESS");
        jdbc.update("UPDATE playback_progress SET current_seconds = 1 WHERE episode_id = ?", one);
        ids(viewer, "progress=IN_PROGRESS", series);
        ids(other, "progress=NOT_STARTED", series);
        jdbc.update("UPDATE video_assets SET duration_seconds = 0 WHERE episode_id = ?", one);
        ids(viewer, "progress=NOT_STARTED", series);
        jdbc.update("UPDATE video_assets SET duration_seconds = 60 WHERE episode_id = ?", one);
        mvc.perform(put("/api/v1/me/continue-watching/{id}/hidden", series).header("Authorization", viewer))
                .andExpect(status().isNoContent());
        mvc.perform(put("/api/v1/me/library/{id}", series).header("Authorization", viewer)
                        .contentType("application/json").content("{\"status\":\"PAUSED\"}"))
                .andExpect(status().isOk());
        ids(viewer, "progress=IN_PROGRESS&libraryStatus=PAUSED", series);
        jdbc.update("UPDATE playback_progress SET current_seconds = 0, finished = true WHERE episode_id = ?", one);
        ids(viewer, "progress=COMPLETED_AVAILABLE", series);
        UUID two = episode(series, 2);
        ids(viewer, "progress=IN_PROGRESS", series);
        ids(viewer, "progress=COMPLETED_AVAILABLE");
        DatabaseFixtures.insertProgress(jdbc, user, two, 60, 60, true, BASE, BASE);
        ids(viewer, "progress=COMPLETED_AVAILABLE", series);
        jdbc.update("UPDATE playback_progress SET finished = false WHERE episode_id = ?", two);
        for (String state : List.of("DRAFT", "ARCHIVED")) {
            jdbc.update("UPDATE episodes SET status = ? WHERE id = ?", state, two);
            ids(viewer, "progress=COMPLETED_AVAILABLE", series);
        }
        DatabaseFixtures.removeAssets(jdbc, one);
        for (String state : List.of("NOT_STARTED", "IN_PROGRESS", "COMPLETED_AVAILABLE")) {
            ids(viewer, "progress=" + state);
        }
        ids(viewer, "sort=added", series, missing);
        ready(one);
        ids(viewer, "progress=COMPLETED_AVAILABLE&ratingMin=9&libraryStatus=PAUSED", series);
    }

    @Test
    void watchedUnwatchedRestartAndHistoryDeletionChangeTheNextBrowse() throws Exception {
        UUID series = title(null);
        UUID one = episode(series, 1);
        for (String reset : List.of("/episodes/" + one + "/watched", "/titles/" + series + "/progress",
                "/me/history/episodes/" + one, "/me/history/titles/" + series, "/me/history?scope=ALL")) {
            mvc.perform(put("/api/v1/episodes/{id}/watched", one).header("Authorization", viewer))
                    .andExpect(status().isOk());
            ids(viewer, "progress=COMPLETED_AVAILABLE", series);
            mvc.perform(delete("/api/v1" + reset).header("Authorization", viewer)).andExpect(status().isNoContent());
            ids(viewer, "progress=NOT_STARTED", series);
        }
    }

    @Test
    void invalidWireFormsReportFieldNamesWithoutRejectedValues() throws Exception {
        String id = UUID.randomUUID().toString();
        for (String query : List.of("type=", "type=MOVIE,OVA", "type=movie", "type=MOVIE&type=",
                "type=MOVIE" + "&type=MOVIE".repeat(5), "genreId=1-1-1-1-1", "genreId=" + id + "," + id,
                "genreId=" + id + ("&genreId=" + id).repeat(20), "requiredGenreId=bad",
                "requiredGenreId=" + id + "&requiredGenreId=" + id, "genreMode=and&genreId=" + id,
                "progress=WATCHING", "progress=IN_PROGRESS&progress=IN_PROGRESS", "libraryStatus=none",
                "libraryStatus=NONE&libraryStatus=PAUSED", "libraryStatus=PAUSED" + "&libraryStatus=PAUSED".repeat(6),
                "yearFrom=1887", "yearFrom=2000.0", "yearTo=2101", "yearTo=", "yearTo=2000&yearTo=2000",
                "ratingMin=8.71", "ratingMax=1e1", "ratingMin=0.9", "ratingMax=10.1", "ratingMax=8,7",
                "unrated=1", "unrated=True", "sort=added&sort=added")) {
            invalid(query, query.split("=")[0]);
        }
        invalid("genreMode=OR", "genreId", "genreMode");
        invalid("genre=anime&genreId=" + id, "genre", "genreId");
        invalid("genre=anime&requiredGenreId=" + id, "genre", "requiredGenreId");
        invalid("year=2000&yearFrom=2000", "year", "yearFrom");
        invalid("year[]=2000&yearFrom=2025", "year", "yearFrom");
        invalid("year[]=2025&yearTo=2000", "year", "yearTo");
        invalid("yearFrom=2001&yearTo=2000", "yearFrom", "yearTo");
        invalid("ratingMin=9.0&ratingMax=8.7", "ratingMin", "ratingMax");
        invalid("ratingMax=8.7&unrated=true", "ratingMax", "unrated");
    }

    private void invalid(String query, String... fields) throws Exception {
        var response = mvc.perform(get(PATH + "?" + query).header("Authorization", viewer))
                .andExpect(status().isBadRequest()).andReturn().getResponse();
        JsonNode error = mapper.readTree(response.getContentAsByteArray());
        assertThat(error.path("code").asString()).isEqualTo("VALIDATION_ERROR");
        assertThat(error.path("fieldErrors").valueStream().map(row -> row.path("field").asString()))
                .containsExactlyInAnyOrder(fields);
        // The generated timestamp can legitimately end in e.g. 08.714Z.
        ((tools.jackson.databind.node.ObjectNode) error).remove("timestamp");
        assertThat(error.toString()).doesNotContain("8.71", "IN_PROGRESS", "PAUSED");
    }

    @Test
    void archiveBetweenPageAndHydrationDoesNotChangeThisSnapshot() throws Exception {
        UUID title = title(2026);
        rate(title, "8.7");
        try (var peer = Executors.newSingleThreadExecutor()) {
            doAnswer(call -> {
                assertThat(jdbc.queryForObject("SHOW transaction_isolation", String.class))
                        .isEqualTo("repeatable read");
                assertThat(jdbc.queryForObject("SHOW transaction_read_only", String.class)).isEqualTo("on");
                int changed = peer.submit(() -> jdbc.update(
                                "UPDATE titles SET status = 'ARCHIVED' WHERE id = ?", title))
                        .get(10, TimeUnit.SECONDS);
                assertThat(changed).isOne();
                return call.callRealMethod();
            }).doCallRealMethod().when(movies).summaries(anyList(), eq(MovieVisibility.PUBLISHED_ONLY));
            var before = page(viewer, "ratingMin=8");
            assertThat(before.at("/page/totalElements").asInt()).isOne();
            assertIds(before.path("items"), title);
            var after = page(viewer, "ratingMin=8");
            assertThat(after.at("/page/totalElements").asInt()).isZero();
            assertThat(after.path("items")).isEmpty();
        }
    }

    @Test
    void countAndBatchWorkAreFixedAcrossPageSizesAndCardinalities() {
        UUID genre = genre("Populated");
        Map<String, List<String>> personal = Map.of(
                "type", List.of("TV_SEASON"), "genreId", List.of(genre.toString()),
                "yearFrom", List.of("2020"), "progress", List.of("IN_PROGRESS"),
                "libraryStatus", List.of("WATCHING"), "ratingMin", List.of("8.7"));
        for (int count : List.of(1, 120)) {
            while (titles.size() < count) {
                UUID title = title(2026, genre);
                UUID episode = episode(title, 1);
                DatabaseFixtures.insertProgress(jdbc, user, episode, 1, 60, false, BASE, BASE);
                track(title);
                rate(title, "8.7");
            }
            for (int size : List.of(1, 24, 100)) {
                int expected = Math.min(size, count);
                statements(Map.of(), "added", 0, size, expected);
                statements(personal, "rating-desc", 0, size, expected);
                statements(personal, "rating-desc", 999, size, 0);
                statements(Map.of("unrated", List.of("true")), "latest", 0, size, 0);
            }
        }
        clearInvocations(client);
        assertThat(service.genreOptions()).hasSize(1);
        assertThat(jdbcStatements()).isOne();
    }

    private void statements(Map<String, List<String>> params, String sort, int page, int size, int expected) {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        boolean enabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            clearInvocations(client);
            long start = stats.getPrepareStatementCount();
            var result = service.list(user, params, null, null, sort, page, size);
            assertThat(result.getContent()).hasSize(expected);
            assertThat(stats.getPrepareStatementCount() - start).isEqualTo(expected == 0 ? 0 : 3);
            assertThat(jdbcStatements()).isEqualTo(2);
        } finally {
            stats.setStatisticsEnabled(enabled);
        }
    }

    private long jdbcStatements() {
        return mockingDetails(client).getInvocations().stream()
                .filter(call -> call.getMethod().getName().equals("sql")).count();
    }

    private JsonNode page(String caller, String query) throws Exception {
        var response = mvc.perform(get(PATH + "?" + query).header("Authorization", caller))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"))
                .andReturn().getResponse();
        return mapper.readTree(response.getContentAsByteArray());
    }

    private void ids(String caller, String query, UUID... expected) throws Exception {
        assertIds(page(caller, query).path("items"), expected);
    }

    private static void assertIds(JsonNode items, UUID... expected) {
        assertThat(items.valueStream().map(row -> UUID.fromString(row.path("id").asString())))
                .containsExactly(expected);
    }

    private UUID genre(String name) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO genres (id, name, slug) VALUES (?, ?, ?)",
                id, name, name.toLowerCase(java.util.Locale.ROOT));
        genres.add(id);
        return id;
    }

    private UUID title(Integer year, UUID... assignments) {
        UUID id = new UUID(304, titles.size() + 1);
        DatabaseFixtures.insertTitle(jdbc, id, "Browse", "browse-" + id, "Fixture", "PUBLISHED",
                "TV_SEASON", year, BASE, BASE);
        titles.add(id);
        for (UUID genre : assignments) {
            jdbc.update("INSERT INTO title_genres VALUES (?, ?)", id, genre);
        }
        return id;
    }

    private UUID episode(UUID title, int ordinal) {
        UUID id = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, id, title, ordinal, Integer.toString(ordinal), "DRAFT", BASE);
        ready(id);
        jdbc.update("update episodes set status='PUBLISHED' where id=?",id);
        return id;
    }

    private void ready(UUID episode) {
        DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), episode, 60, BASE, user);
    }

    private void mark(UUID title, String source, int seconds) {
        jdbc.update("UPDATE titles SET first_playable_source = ?, first_playable_at = ? WHERE id = ?",
                source, Timestamp.from(BASE.toInstant().plusSeconds(seconds)), title);
    }

    private void rate(UUID title, String rating) {
        jdbc.update("INSERT INTO ratings VALUES (gen_random_uuid(), ?, ?, ?, now(), now())",
                user, title, new BigDecimal(rating));
    }

    private void track(UUID title) {
        jdbc.update("INSERT INTO library_entries VALUES (?, ?, 'WATCHING', now(), now())", user, title);
    }
}
