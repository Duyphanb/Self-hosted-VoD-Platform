package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The viewer episode list and episode detail (ADR-013 D11) on real PostgreSQL, through the full JWT and HTTP
 * wiring, with automatic API contract validation of every response.
 */
@SpringBootTest(properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class ViewerEpisodeApiIntegrationTests implements PostgresTestDatabase {

    private static final Instant T0 = Instant.parse("2026-11-01T00:00:00.123456Z");

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    ObjectMapper mapper;

    @RegisterExtension
    final BearerSessionFixture bearerSessions = new BearerSessionFixture();

    private final List<UUID> titles = new ArrayList<>();
    private final List<UUID> users = new ArrayList<>();
    private UUID viewer;
    private String token;

    @BeforeEach
    void fixtures() {
        viewer = user();
        token = "Bearer " + bearerSessions.tokenFor(viewer, "episodes@example.test", "ROLE_USER");
    }

    @AfterEach
    void cleanup() {
        for (UUID title : titles) {
            EpisodeFixtures.removeTitle(jdbc, title);
        }
        for (UUID user : users) {
            DatabaseFixtures.removeUser(jdbc, user);
        }
    }

    @Test
    void listsVisibleEpisodesByOrdinalAndCountsOnlyThoseBeforePaging() throws Exception {
        UUID title = title("PUBLISHED");
        UUID third = releasedEpisode(title, 3);
        episode(title, 2, "DRAFT");
        UUID first = releasedEpisode(title, 1);

        JsonNode firstPage = list(title, 0, 1);
        JsonNode secondPage = list(title, 1, 1);

        assertThat(firstPage.path("items").size()).isEqualTo(1);
        assertThat(firstPage.path("items").get(0).path("id").asString()).isEqualTo(first.toString());
        assertThat(firstPage.path("page").path("totalElements").asInt()).isEqualTo(2);
        assertThat(firstPage.path("page").path("totalPages").asInt()).isEqualTo(2);
        assertThat(secondPage.path("items").size()).isEqualTo(1);
        assertThat(secondPage.path("items").get(0).path("id").asString()).isEqualTo(third.toString());
    }

    // Roll back the V25-only visible queued/empty state. The upgrade smoke exercises committed legacy rows.
    @org.springframework.transaction.annotation.Transactional
    @Test
    void eachEpisodeCarriesItsVideoStatusAndOnlyTheCallersNormalizedProgress() throws Exception {
        UUID title = title("PUBLISHED");
        UUID ready = episode(title, 1, "PUBLISHED");
        UUID queued = episode(title, 2, "PUBLISHED");
        UUID empty = episode(title, 3, "PUBLISHED");
        asset(ready, "READY", 100);
        asset(queued, "QUEUED", null);
        progress(viewer, ready, 40);
        UUID otherViewer = user();
        progress(otherViewer, queued, 10);

        JsonNode items = list(title, 0, 20).path("items");

        assertThat(items.size()).isEqualTo(3);
        JsonNode readyItem = items.get(0);
        assertThat(readyItem.path("id").asString()).isEqualTo(ready.toString());
        assertThat(readyItem.path("titleId").asString()).isEqualTo(title.toString());
        assertThat(readyItem.path("videoStatus").asString()).isEqualTo("READY");
        assertThat(readyItem.path("progress").path("episodeId").asString()).isEqualTo(ready.toString());
        assertThat(readyItem.path("progress").path("currentSeconds").asInt()).isEqualTo(40);
        assertThat(readyItem.path("progress").path("durationSeconds").asInt()).isEqualTo(100);
        assertThat(readyItem.has("status")).as("the episode status is admin-only").isFalse();
        assertThat(items.get(1).path("videoStatus").asString()).isEqualTo("QUEUED");
        assertThat(items.get(1).path("progress").isNull()).as("another viewer's progress").isTrue();
        assertThat(items.get(2).path("id").asString()).isEqualTo(empty.toString());
        assertThat(items.get(2).path("videoStatus").isNull()).isTrue();
        assertThat(items.get(2).path("progress").isNull()).isTrue();
    }

    @Test
    void episodePagesInlineOnlyVisibleSynopsesAndKeepEpisodeDetailUnchanged() throws Exception {
        UUID title = title("PUBLISHED");
        UUID visible = releasedEpisode(title, 1);
        UUID hidden = episode(title, 2, "DRAFT");
        UUID withoutSynopsis = releasedEpisode(title, 3);
        String synopsis = "Bến cảng\n" + "a".repeat(4991);
        jdbc.update("update episodes set synopsis=? where id=?", synopsis, visible);
        jdbc.update("update episodes set synopsis='Draft only' where id=?", hidden);

        JsonNode items = list(title, 0, 20).path("items");
        assertThat(items.size()).isEqualTo(2);
        assertThat(items.get(0).path("id").asString()).isEqualTo(visible.toString());
        assertThat(items.get(0).path("synopsis").asString()).isEqualTo(synopsis);
        assertThat(items.get(1).path("id").asString()).isEqualTo(withoutSynopsis.toString());
        assertThat(items.get(1).path("synopsis").isNull()).isTrue();

        mvc.perform(get("/api/v1/episodes/{episodeId}", visible).header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.synopsis").value(synopsis))
                .andExpect(jsonPath("$.episode.synopsis").doesNotHaveJsonPath());
    }

    @Test
    void hiddenOrMissingTitleHasNoEpisodeList() throws Exception {
        UUID draft = title("DRAFT");
        episode(draft, 1, "PUBLISHED");

        for (UUID hiddenOrMissing : List.of(draft, UUID.randomUUID())) {
            mvc.perform(get("/api/v1/titles/{titleId}/episodes", hiddenOrMissing).header("Authorization", token))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
        }
    }

    @Test
    void episodeDetailCarriesItsTitleAndHidesHiddenEpisodes() throws Exception {
        UUID title = title("PUBLISHED");
        UUID visible = releasedEpisode(title, 1);
        UUID draftEpisode = episode(title, 2, "DRAFT");
        UUID hiddenTitle = title("ARCHIVED");
        UUID episodeOfHiddenTitle = episode(hiddenTitle, 1, "PUBLISHED");

        mvc.perform(get("/api/v1/episodes/{episodeId}", visible).header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.episode.id").value(visible.toString()))
                .andExpect(jsonPath("$.title.id").value(title.toString()));
        for (UUID hidden : List.of(draftEpisode, episodeOfHiddenTitle, UUID.randomUUID())) {
            mvc.perform(get("/api/v1/episodes/{episodeId}", hidden).header("Authorization", token))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("EPISODE_NOT_FOUND"));
        }
    }

    private JsonNode list(UUID title, int page, int size) throws Exception {
        String body = mvc.perform(get("/api/v1/titles/{titleId}/episodes", title)
                        .param("page", Integer.toString(page))
                        .param("size", Integer.toString(size))
                        .header("Authorization", token))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        return mapper.readTree(body);
    }

    private UUID title(String status) {
        UUID id = UUID.randomUUID();
        titles.add(id);
        DatabaseFixtures.insertTitle(jdbc, id, "Episode fixture", "episodes-" + id, "Episode fixture",
                status, "TV_SEASON", null, Timestamp.from(T0), Timestamp.from(T0));
        return id;
    }

    private UUID releasedEpisode(UUID title, int ordinal) {
        UUID id = episode(title, ordinal, "DRAFT");
        asset(id, "READY", 100);
        jdbc.update("update episodes set status='PUBLISHED' where id=?", id);
        return id;
    }

    private UUID episode(UUID title, int ordinal, String status) {
        UUID id = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, id, title, ordinal, Integer.toString(ordinal), status,
                Timestamp.from(T0));
        return id;
    }

    private void asset(UUID episode, String status, Integer duration) {
        UUID id = UUID.randomUUID();
        if ("READY".equals(status)) {
            DatabaseFixtures.insertApproved(jdbc, id, episode, duration, Timestamp.from(T0), viewer);
        } else {
            DatabaseFixtures.insertAsset(jdbc, id, episode, status, duration, Timestamp.from(T0), Timestamp.from(T0));
        }
    }

    private void progress(UUID user, UUID episode, int position) {
        DatabaseFixtures.insertProgress(jdbc, user, episode, position, 999, false,
                Timestamp.from(T0), Timestamp.from(T0));
    }

    private UUID user() {
        UUID id = UUID.randomUUID();
        users.add(id);
        DatabaseFixtures.insertUser(jdbc, id, id + "@example.test", "unused", "Episode fixture", Timestamp.from(T0));
        return id;
    }
}
