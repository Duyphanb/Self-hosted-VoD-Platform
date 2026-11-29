package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.support.BearerSessionFixture;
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
            jdbc.update("delete from users where id=?", user);
        }
    }

    @Test
    void listsVisibleEpisodesByOrdinalAndCountsOnlyThoseBeforePaging() throws Exception {
        UUID title = title("PUBLISHED");
        UUID third = episode(title, 3, "PUBLISHED");
        episode(title, 2, "DRAFT");
        UUID first = episode(title, 1, "PUBLISHED");

        JsonNode firstPage = list(title, 0, 1);
        JsonNode secondPage = list(title, 1, 1);

        assertThat(firstPage.path("items").size()).isEqualTo(1);
        assertThat(firstPage.path("items").get(0).path("id").asString()).isEqualTo(first.toString());
        assertThat(firstPage.path("page").path("totalElements").asInt()).isEqualTo(2);
        assertThat(firstPage.path("page").path("totalPages").asInt()).isEqualTo(2);
        assertThat(secondPage.path("items").size()).isEqualTo(1);
        assertThat(secondPage.path("items").get(0).path("id").asString()).isEqualTo(third.toString());
    }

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
        UUID visible = episode(title, 1, "PUBLISHED");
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
                .getContentAsString();
        return mapper.readTree(body);
    }

    private UUID title(String status) {
        UUID id = UUID.randomUUID();
        titles.add(id);
        jdbc.update("""
                insert into titles(id,title,slug,description,status,content_type,created_at,updated_at)
                values(?,'Episode fixture',?,'Episode fixture',?,'TV_SEASON',?,?)
                """, id, "episodes-" + id, status, Timestamp.from(T0), Timestamp.from(T0));
        return id;
    }

    private UUID episode(UUID title, int ordinal, String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                insert into episodes(id,title_id,ordinal,display_label,status,created_at,updated_at)
                values(?,?,?,?,?,?,?)
                """, id, title, ordinal, Integer.toString(ordinal), status, Timestamp.from(T0), Timestamp.from(T0));
        return id;
    }

    private void asset(UUID episode, String status, Integer duration) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                insert into video_assets(id,episode_id,raw_bucket,raw_object_key,status,duration_seconds,
                                         created_at,updated_at)
                values(?,?,'fixture',?,?,?,?,?)
                """, id, episode, id.toString(), status, duration, Timestamp.from(T0), Timestamp.from(T0));
    }

    private void progress(UUID user, UUID episode, int position) {
        jdbc.update("""
                insert into playback_progress(user_id,episode_id,current_seconds,duration_seconds,finished,
                                              last_played_at,created_at,updated_at)
                values(?,?,?,999,false,?,?,?)
                """, user, episode, position, Timestamp.from(T0), Timestamp.from(T0), Timestamp.from(T0));
    }

    private UUID user() {
        UUID id = UUID.randomUUID();
        users.add(id);
        jdbc.update("""
                insert into users(id,email,password_hash,display_name,status,created_at,updated_at)
                values(?,?,'unused','Episode fixture','ACTIVE',?,?)
                """, id, id + "@example.test", Timestamp.from(T0), Timestamp.from(T0));
        return id;
    }
}
