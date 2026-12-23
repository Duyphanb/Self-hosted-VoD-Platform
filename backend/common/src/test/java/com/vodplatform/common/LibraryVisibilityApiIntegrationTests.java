package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@SpringBootTest(properties = {
        "auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m",
        "auth.tokens.refresh-token-ttl=7d"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class LibraryVisibilityApiIntegrationTests implements PostgresTestDatabase {
    private static final Timestamp PLAYED_AT = Timestamp.from(Instant.parse("2026-11-01T00:00:00Z"));
    private static final List<String> PRIVATE_TABLES = List.of("library_entries", "playback_progress",
            "watch_history", "continue_watching_hidden", "progress_generations");

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    private final List<UUID> titles = new ArrayList<>();
    private UUID user;

    @AfterEach
    void cleanup() {
        jdbc.update("delete from vietsub_history where reviewer=?", user);
        if (user != null) DatabaseFixtures.removeUser(jdbc, user);
        for (UUID title : titles) EpisodeFixtures.removeTitle(jdbc, title);
    }

    @ParameterizedTest(name = "{0} as {1}")
    @CsvSource({
            "DRAFT,ROLE_USER", "ARCHIVED,ROLE_USER", "MISSING,ROLE_USER",
            "DRAFT,ROLE_ADMIN", "ARCHIVED,ROLE_ADMIN", "MISSING,ROLE_ADMIN"
    })
    void allLibraryMutationsTreatInvisibleResourcesAsMissingWithoutWriting(String visibility, String role)
            throws Exception {
        String auth = authenticate(role);
        jdbc.update("insert into progress_generations (user_id, generation, updated_at) values (?, 7, ?)",
                user, PLAYED_AT);

        UUID title = UUID.randomUUID();
        UUID episode = UUID.randomUUID();
        UUID episodeUnderHiddenTitle = null;
        if (!"MISSING".equals(visibility)) {
            title = title(visibility);
            episodeUnderHiddenTitle = episode(title, 1, "PUBLISHED");
            seedTitleState(title, episodeUnderHiddenTitle);
            episode = episode(title("PUBLISHED"), 1, visibility);
            seedEpisodeState(episode);
        }

        var before = privateState();
        for (var request : List.of(
                put("/api/v1/me/library/{id}", title).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"PLANNING\"}"),
                delete("/api/v1/me/library/{id}", title),
                delete("/api/v1/me/history/titles/{id}", title),
                delete("/api/v1/titles/{id}/progress", title),
                put("/api/v1/me/continue-watching/{id}/hidden", title))) {
            assertNotFound(request, auth, "TITLE_NOT_FOUND");
            assertThat(privateState()).isEqualTo(before);
        }

        assertEpisodeActionsNotFound(episode, auth, before);
        if (episodeUnderHiddenTitle != null) {
            assertEpisodeActionsNotFound(episodeUnderHiddenTitle, auth, before);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"ROLE_USER", "ROLE_ADMIN"})
    void libraryAndHistoryFilterHiddenTitlesAndEpisodesBeforeCountingAndPaging(String role) throws Exception {
        String auth = authenticate(role);
        UUID visibleTitle = title("PUBLISHED");
        UUID visibleEpisode = episode(visibleTitle, 1, "PUBLISHED");
        seedTitleState(visibleTitle, visibleEpisode);

        for (String hidden : List.of("DRAFT", "ARCHIVED")) {
            UUID hiddenTitle = title(hidden);
            seedTitleState(hiddenTitle, episode(hiddenTitle, 1, "PUBLISHED"));
            UUID titleWithOnlyHiddenActivity = title("PUBLISHED");
            episode(titleWithOnlyHiddenActivity, 1, "PUBLISHED");
            seedEpisodeState(episode(titleWithOnlyHiddenActivity, 2, hidden));
        }

        for (String view : List.of("ALL", "TRACKED")) {
            mvc.perform(get("/api/v1/me/library").param("view", view).param("size", "1")
                            .header("Authorization", auth))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(1))
                    .andExpect(jsonPath("$.items[0].title.id").value(visibleTitle.toString()))
                    .andExpect(jsonPath("$.page.totalElements").value(1));
            mvc.perform(get("/api/v1/me/library").param("view", view).param("size", "1").param("page", "1")
                            .header("Authorization", auth))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.items").isEmpty())
                    .andExpect(jsonPath("$.page.totalElements").value(1));
        }
        mvc.perform(get("/api/v1/me/history").param("size", "1").header("Authorization", auth))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].episode.id").value(visibleEpisode.toString()))
                .andExpect(jsonPath("$.page.totalElements").value(1));
        mvc.perform(get("/api/v1/me/history").param("size", "1").param("page", "1").header("Authorization", auth))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items").isEmpty())
                .andExpect(jsonPath("$.page.totalElements").value(1));
    }

    @ParameterizedTest
    @ValueSource(strings = {"ROLE_USER", "ROLE_ADMIN"})
    void untrackedPartitionsVisibleHistoryByCallerBeforeCountingAndPaging(String role) throws Exception {
        String auth = authenticate(role);
        UUID other = UUID.randomUUID();
        DatabaseFixtures.insertUser(jdbc, other, other + "@example.test", "unused", "Other viewer", null);
        try {
            UUID planning = title("PUBLISHED");
            episode(planning, 1, "PUBLISHED");
            UUID watching = title("PUBLISHED");
            seedTitleState(watching, episode(watching, 1, "PUBLISHED"));
            UUID first = title("PUBLISHED");
            UUID second = title("PUBLISHED");
            seedEpisodeState(episode(first, 1, "PUBLISHED"));
            seedEpisodeState(episode(first, 2, "PUBLISHED"));
            seedEpisodeState(episode(second, 1, "PUBLISHED"));
            jdbc.update("update titles set title = 'Alpha' where id = ?", first);
            jdbc.update("update titles set title = 'Zulu' where id = ?", second);
            // Another viewer's entry cannot hide the caller's history, nor can their history add a title.
            jdbc.update("""
                    insert into library_entries (user_id, title_id, status, created_at, updated_at)
                    values (?, ?, 'PLANNING', now(), now()), (?, ?, 'WATCHING', now(), now())
                    """, user, planning, other, first);
            UUID foreignEpisode = episode(title("PUBLISHED"), 1, "PUBLISHED");
            jdbc.update("""
                    insert into watch_history (id, user_id, episode_id, started_at, last_watched_at)
                    values (?, ?, ?, now(), now())
                    """, UUID.randomUUID(), other, foreignEpisode);
            UUID ratedOnly = title("PUBLISHED");
            episode(ratedOnly, 1, "PUBLISHED");
            jdbc.update("""
                    insert into ratings (id, user_id, title_id, rating, created_at, updated_at)
                    values (?, ?, ?, 9.1, now(), now()), (?, ?, ?, 8.7, now(), now())
                    """, UUID.randomUUID(), user, ratedOnly, UUID.randomUUID(), other, first);
            for (String hidden : List.of("DRAFT", "ARCHIVED")) {
                seedEpisodeState(episode(title(hidden), 1, "PUBLISHED"));
                UUID hiddenActivity = title("PUBLISHED");
                episode(hiddenActivity, 1, "PUBLISHED");
                seedEpisodeState(episode(hiddenActivity, 2, hidden));
            }

            assertView(auth, "ALL", planning, watching, first, second);
            assertView(auth, "TRACKED", planning, watching);
            assertView(auth, "UNTRACKED", first, second);
            for (int page = 0; page <= 2; page++) {
                var result = mvc.perform(get("/api/v1/me/library").header("Authorization", auth)
                                .param("view", "UNTRACKED").param("sort", "title")
                                .param("size", "1").param("page", Integer.toString(page)))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(2))
                        .andExpect(jsonPath("$.page.totalPages").value(2))
                        .andExpect(jsonPath("$.page.page").value(page));
                if (page == 2) {
                    result.andExpect(jsonPath("$.items").isEmpty());
                } else {
                    result.andExpect(jsonPath("$.items.length()").value(1))
                            .andExpect(jsonPath("$.items[0].title.id").value((page == 0 ? first : second).toString()))
                            .andExpect(jsonPath("$.items[0].status").value(nullValue()))
                            .andExpect(jsonPath("$.items[0].userRating").value(nullValue()));
                }
            }
            mvc.perform(get("/api/v1/me/library").header("Authorization", auth)
                            .param("view", "UNTRACKED").param("status", "PLANNING"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(1))
                    .andExpect(jsonPath("$.items[0].title.id").value(planning.toString()));
        } finally {
            DatabaseFixtures.removeUser(jdbc, other);
        }
    }

    private void assertView(String auth, String view, UUID... expected) throws Exception {
        String[] ids = java.util.Arrays.stream(expected).map(UUID::toString).toArray(String[]::new);
        mvc.perform(get("/api/v1/me/library").header("Authorization", auth).param("view", view))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", containsString("no-store")))
                .andExpect(jsonPath("$.page.totalElements").value(expected.length))
                .andExpect(jsonPath("$.items[*].title.id", containsInAnyOrder(ids)));
    }

    private void assertEpisodeActionsNotFound(UUID episode, String auth, List<List<Map<String, Object>>> before)
            throws Exception {
        for (var request : List.of(
                put("/api/v1/episodes/{id}/watched", episode),
                delete("/api/v1/episodes/{id}/watched", episode),
                delete("/api/v1/me/history/episodes/{id}", episode))) {
            assertNotFound(request, auth, "EPISODE_NOT_FOUND");
            assertThat(privateState()).isEqualTo(before);
        }
    }

    private void assertNotFound(MockHttpServletRequestBuilder request, String auth, String code) throws Exception {
        mvc.perform(request.header("Authorization", auth)).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(code))
                .andExpect(header().string("Cache-Control", containsString("no-store")));
    }

    private List<List<Map<String, Object>>> privateState() {
        return PRIVATE_TABLES.stream()
                .map(table -> jdbc.queryForList("select * from " + table + " row where user_id=? order by to_jsonb(row)",
                        user))
                .toList();
    }

    private String authenticate(String role) {
        user = UUID.randomUUID();
        String email = user + "@example.test";
        DatabaseFixtures.insertUser(jdbc, user, email, "unused", "Library visibility fixture", null);
        jdbc.update("insert into user_roles (user_id, role_id) select ?, id from roles where name = ?", user, role);
        return "Bearer " + sessions.tokenFor(user, email, role);
    }

    private UUID title(String status) {
        UUID title = UUID.randomUUID();
        titles.add(title);
        DatabaseFixtures.insertTitle(jdbc, title, "Library fixture", "library-fixture-" + title,
                "Library fixture", status, "TV_SEASON", null, null, null);
        return title;
    }

    private UUID episode(UUID title, int ordinal, String status) {
        UUID episode = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, episode, title, ordinal, Integer.toString(ordinal), "DRAFT", PLAYED_AT);
        DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), episode, 100, PLAYED_AT, user);
        jdbc.update("update episodes set status=? where id=?",status,episode);
        return episode;
    }

    private void seedTitleState(UUID title, UUID episode) {
        jdbc.update("""
                insert into library_entries (user_id, title_id, status, created_at, updated_at)
                values (?, ?, 'WATCHING', ?, ?)
                """, user, title, PLAYED_AT, PLAYED_AT);
        jdbc.update("insert into continue_watching_hidden (user_id, title_id, hidden_at) values (?, ?, ?)",
                user, title, PLAYED_AT);
        seedEpisodeState(episode);
    }

    private void seedEpisodeState(UUID episode) {
        DatabaseFixtures.insertProgress(jdbc, user, episode, 40, 100, true, PLAYED_AT, PLAYED_AT);
        jdbc.update("""
                insert into watch_history (id, user_id, episode_id, started_at, last_watched_at, completed_at)
                values (?, ?, ?, ?, ?, ?)
                """, UUID.randomUUID(), user, episode, PLAYED_AT, PLAYED_AT, PLAYED_AT);
    }
}
