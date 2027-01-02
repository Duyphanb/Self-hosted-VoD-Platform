package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.dto.BulkEpisodeCreateRequest;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.EpisodeAdminService;
import com.vodplatform.catalog.service.FranchiseService;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.EpisodeService;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.CatalogInputs;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.JdbcStatementRecorder;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.progress.service.ViewerEpisodes;
import com.vodplatform.search.TitleSearchReconciler;
import com.vodplatform.shared.error.ApiException;
import jakarta.persistence.EntityManagerFactory;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;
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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class CatalogAdministrationIntegrationTests implements PostgresTestDatabase {
    private static final String TITLES = "/api/v1/admin/titles";
    private static final String FRANCHISES = "/api/v1/admin/franchises";
    private static final String EPISODES = "/api/v1/admin/episodes";
    private static final String SERIES = "/{id}/episodes";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager transactions;
    @Autowired FranchiseService franchiseService;
    @Autowired MovieService movieService;
    @Autowired EpisodeAdminService episodeService;
    @Autowired EpisodeService viewerEpisodes;
    @Autowired EntityManagerFactory entities;
    @Autowired TitleSearchReconciler reconciler;

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();
    private final List<UUID> titles = new ArrayList<>();
    private final List<UUID> franchises = new ArrayList<>();
    private final UUID reviewer = UUID.randomUUID();
    private String admin;
    private String viewer;

    @BeforeEach
    void authorize() {
        com.vodplatform.common.support.DatabaseFixtures.insertUser(jdbc, reviewer, reviewer + "@example.test",
                "unused", "fixture", null);
        admin = "Bearer " + sessions.token("ROLE_ADMIN");
        viewer = "Bearer " + sessions.token("ROLE_USER");
    }

    @AfterEach
    void clean() {
        jdbc.update("delete from vietsub_history where reviewer=?", reviewer);
        for (UUID title : titles) {
            jdbc.update("""
                    delete from subtitle_sets where asset_id in
                    (select a.id from video_assets a join episodes e on e.id=a.episode_id where e.title_id=?)
                    """, title);
            EpisodeFixtures.removeTitle(jdbc, title);
        }
        com.vodplatform.common.support.DatabaseFixtures.removeUser(jdbc, reviewer);
        franchises.forEach(id -> jdbc.update("DELETE FROM franchises WHERE id = ?", id));
        jdbc.update("DELETE FROM genres WHERE slug = 'catalog-admin-262-fixture'");
    }

    @Test
    void publicationStampsTheCanonicalEpisodeOnceAndNeverExposesTheMarker() throws Exception {
        var input = titleInput("First availability", ContentType.MOVIE, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        UUID episode = EpisodeFixtures.episode(jdbc, title);
        seedReady(episode);
        var published = body(publish(title, null)
                .andExpect(status().isOk()));
        assertThat(published.has("firstPlayableAt")).isFalse();
        String query = """
                SELECT t.first_playable_at FROM titles t JOIN episodes e ON e.title_id=t.id
                WHERE t.id=? AND t.first_playable_source='LIVE' AND e.first_playable_kind='LAUNCH'
                  AND t.first_playable_at=e.first_playable_at AND e.first_playable_group_id IS NULL
                """;
        var launch = jdbc.queryForObject(query, java.sql.Timestamp.class, title);
        assertThat(launch).isNotNull();
        archiveTitle(title);
        replaceTitle(title, input, ContentType.MOVIE, MovieStatus.DRAFT).andExpect(status().isOk());
        publish(title, null).andExpect(status().isOk());
        assertThat(jdbc.queryForObject(query, java.sql.Timestamp.class, title)).isEqualTo(launch);
    }

    @Test
    void unreviewedEpisodeWritesReturnReleaseConflictAndRollBack() throws Exception {
        var input = titleInput("Unreviewed", ContentType.TV_SEASON, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        UUID draft = episode(title, "Private", "DRAFT");
        publish(title, null).andExpect(status().isOk());
        mvc.perform(post(TITLES + SERIES, title).header("Authorization", admin).contentType("application/json")
                        .content(json(Map.of("status", "PUBLISHED", "name", "Rejected", "expectedOrderVersion", "1"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PUBLICATION_CONFLICT"));
        mvc.perform(put(EPISODES + "/{id}", draft).header("Authorization", admin).contentType("application/json")
                        .content(json(Map.of("status", "PUBLISHED", "name", "Rejected", "expectedVersion", "0"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PUBLICATION_CONFLICT"));
        assertThat(episodeService.get(draft).version()).isEqualTo("0");
        assertThat(episodeService.list(title, 0, 1, null).orderVersion()).isEqualTo("1");
        assertThat(jdbc.queryForList("SELECT id FROM episodes WHERE title_id=?", UUID.class, title))
                .containsExactly(draft);
        assertThat(episodeService.get(draft).status()).isEqualTo(MovieStatus.DRAFT);
        assertThat(episodeService.get(draft).name()).isEqualTo("Private");
    }

    @Test
    void publishingAnEpisodeAfterLaunchAddsAnUpdate() throws Exception {
        var input = titleInput("Prepared", ContentType.TV_SEASON, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        seedReady(episode(title, "First", "PUBLISHED"));
        UUID next = episode(title, "Second", "DRAFT");
        seedReady(next);
        publish(title, null).andExpect(status().isOk());
        publish(title, next).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("""
                SELECT first_playable_group_id FROM episodes
                WHERE id=? AND first_playable_kind='UPDATE' AND first_playable_at IS NOT NULL
                """, UUID.class, next)).isNotNull();
    }

    private void seedReady(UUID episode) {
        UUID asset = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at,
                                         hls_bucket,hls_master_object_key,duration_seconds)
                VALUES (?,?,'vod-raw',?,'READY',now(),now(),'vod-hls',?,60)
                """, asset, episode, episode + ".mp4", "video-assets/" + asset + "/attempt-1/master.m3u8");
        com.vodplatform.common.support.DatabaseFixtures.approveHard(jdbc, asset, reviewer, 1);
    }

    @Test
    void adminFranchiseListIncludesHiddenFranchisesAndRejectsViewer() throws Exception {
        UUID draft = franchise("Draft franchise list fixture", "DRAFT");
        UUID archived = franchise("Archived franchise list fixture", "ARCHIVED");
        var result = body(mvc.perform(get(FRANCHISES).param("size", "100").header("Authorization", admin))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.page.size").value(100)));
        List<JsonNode> items = new ArrayList<>();
        result.path("items").forEach(items::add);

        assertThat(items).filteredOn(item -> id(item).equals(draft)).singleElement().satisfies(item -> {
            assertThat(item.path("name").asString()).isEqualTo("Draft franchise list fixture");
            assertThat(item.path("status").asString()).isEqualTo("DRAFT");
            assertThat(item.path("version").asString()).isEqualTo("0");
        });
        assertThat(items).filteredOn(item -> id(item).equals(archived)).singleElement().satisfies(item ->
                assertThat(item.path("status").asString()).isEqualTo("ARCHIVED"));
        mvc.perform(get(FRANCHISES).header("Authorization", viewer))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    @Test
    void adminEpisodeDetailReturnsDraftEpisodeAndRejectsViewer() throws Exception {
        UUID series = createTitle(titleInput("Admin episode fixture", ContentType.TV_SEASON,
                MovieStatus.DRAFT, null, null));
        UUID draft = episode(series, "Unreleased episode", "DRAFT");

        mvc.perform(get(EPISODES + "/{id}", draft).header("Authorization", admin))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(draft.toString()))
                .andExpect(jsonPath("$.titleId").value(series.toString()))
                .andExpect(jsonPath("$.ordinal").value(1))
                .andExpect(jsonPath("$.version").value("0"))
                .andExpect(jsonPath("$.name").value("Unreleased episode"))
                .andExpect(jsonPath("$.status").value("DRAFT"));
        mvc.perform(get(EPISODES + "/{id}", draft).header("Authorization", viewer))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    @Test
    void onlyAdminSeesNewestStreamReportEvenWhenAnOlderAssetIsCurrent() throws Exception {
        UUID title = createTitle(titleInput("Report fixture", ContentType.TV_SEASON, MovieStatus.DRAFT, null, null));
        UUID episode = episode(title, "Tracks", "PUBLISHED");
        UUID ready = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,hls_bucket,hls_master_object_key,
                                         status,created_at,updated_at,source_streams)
                VALUES (?,?,'raw','old.mp4','hls',?,'READY',now()-interval '1 day',
                        now(), '[]'),
                       (gen_random_uuid(),?,'raw','new.mkv',null,null,'FAILED',now(),now(),
                        '[{"index":0,"type":"AUDIO","codec":"mp2","language":null,
                           "outcome":"DROPPED","reason":"UNSUPPORTED_CODEC"},
                          {"index":1,"type":"SUBTITLE","codec":"hdmv_pgs_subtitle","language":null,
                           "outcome":"DROPPED","reason":"PGS_NOT_PRESERVED"}]')
                """, ready, episode, "video-assets/" + ready + "/attempt-1/master.m3u8", episode);
        com.vodplatform.common.support.DatabaseFixtures.approveHard(jdbc, ready, reviewer, 1);
        mvc.perform(get(TITLES + SERIES, title).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].videoStatus").value("READY"))
                .andExpect(jsonPath("$.items[0].currentReadyAssetId").value(ready.toString()))
                .andExpect(jsonPath("$.items[0].sourceStreams[0].reason").value("UNSUPPORTED_CODEC"))
                .andExpect(jsonPath("$.items[0].sourceStreams[1].reason").value("PGS_NOT_PRESERVED"));
        mvc.perform(get(EPISODES + "/{id}", episode).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.sourceStreams[0].codec").value("mp2"))
                .andExpect(jsonPath("$.sourceStreams[1].reason").value("PGS_NOT_PRESERVED"));
        mvc.perform(get(EPISODES + "/{id}", episode).header("Authorization", viewer))
                .andExpect(status().isForbidden());
        publish(title, null).andExpect(status().isOk());
        mvc.perform(get("/api/v1/titles/{id}/episodes", title).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value(episode.toString()))
                .andExpect(jsonPath("$.items[0].version").doesNotHaveJsonPath())
                .andExpect(jsonPath("$.orderVersion").doesNotHaveJsonPath())
                .andExpect(jsonPath("$.items[0].sourceStreams").doesNotHaveJsonPath());
        jdbc.update("UPDATE video_assets SET source_streams = NULL WHERE episode_id = ? AND status = 'FAILED'",
                episode);
        assertThat(episodeService.get(episode).sourceStreams()).isNull();
    }

    @Test
    void seriesPublicationAndRestorationOnlyRevealPublishedEpisodes() throws Exception {
        var input = titleInput("Serial fixture", ContentType.TV_SEASON, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        seedReady(episode(title, "Prepared", "PUBLISHED"));
        episode(title, "Unprepared", "DRAFT");

        createTitle(titleInput("Published fixture", ContentType.TV_SEASON, MovieStatus.PUBLISHED, null, null));
        mvc.perform(get("/api/v1/titles/{id}/episodes", title).header("Authorization", admin))
                .andExpect(status().isNotFound());
        mvc.perform(get(TITLES + SERIES, title).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(2))
                .andExpect(jsonPath("$.items[0].status").value("PUBLISHED"));
        mvc.perform(get(TITLES + SERIES, title).header("Authorization", viewer)).andExpect(status().isForbidden());
        replaceTitle(title, input, ContentType.MOVIE, MovieStatus.DRAFT)
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PUBLICATION_CONFLICT"));

        publish(title, null).andExpect(status().isOk());
        archiveTitle(title);
        mvc.perform(get("/api/v1/titles/{id}/episodes", title).header("Authorization", viewer))
                .andExpect(status().isNotFound());
        replaceTitle(title, input, ContentType.TV_SEASON, MovieStatus.DRAFT).andExpect(status().isOk());
        publish(title, null).andExpect(status().isOk());
        mvc.perform(get("/api/v1/titles/{id}/episodes", title).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(1))
                .andExpect(jsonPath("$.items[0].name").value("Prepared"));
    }

    @Test
    void publishedSeriesNavigatesOnlyToTheImmediatePlayableSuccessor() throws Exception {
        var input = titleInput("Prepared series", ContentType.TV_SEASON, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        UUID first = episode(title, "Start", "PUBLISHED");
        UUID second = episode(title, "Next", "PUBLISHED");
        seedReady(first);
        seedReady(second);
        publish(title, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.completedPlayableEpisodeCount").doesNotHaveJsonPath());
        mvc.perform(get("/api/v1/episodes/{id}", first).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.episode.durationSeconds").value(60))
                .andExpect(jsonPath("$.episode.progress").isEmpty());
        var playback = "/api/v1/episodes/{id}/playback";
        mvc.perform(get(playback, first).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.nextEpisode.episodeId").value(second.toString()))
                .andExpect(jsonPath("$.nextEpisode.displayLabel").value("2"))
                .andExpect(jsonPath("$.nextEpisodeUnavailable").value(false));
        mvc.perform(get(playback, second).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.nextEpisode").isEmpty())
                .andExpect(jsonPath("$.nextEpisodeUnavailable").value(false));
        mvc.perform(put("/api/v1/episodes/{id}/watched", first).header("Authorization", viewer))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/me/continue-watching").header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].episode.id").value(second.toString()));
        for (String caller : List.of(viewer, admin)) {
            mvc.perform(get("/api/v1/titles/{id}", title).header("Authorization", caller))
                    .andExpect(status().isOk())
                    .andExpect(result -> assertThat(result.getResponse().getHeader("Cache-Control"))
                            .contains("no-store"))
                    .andExpect(jsonPath("$.playableEpisodeCount").value(2))
                    .andExpect(jsonPath("$.completedPlayableEpisodeCount").value(caller.equals(viewer) ? 1 : 0));
        }
        UUID later = episode(title, "Later", "DRAFT");
        seedReady(later);
        jdbc.update("update episodes set status='PUBLISHED' where id=?", later);
        jdbc.update("UPDATE episodes SET status='DRAFT' WHERE id=?", second);
        for (String state : List.of("DRAFT", "PUBLISHED")) {
            if (state.equals("PUBLISHED")) {
                jdbc.update("delete from vietsub_history where episode_id=?", second);
                org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        jdbc.update("UPDATE episodes SET status='PUBLISHED' WHERE id=?", second))
                        .hasStackTraceContaining("VIETSUB_REQUIRED");
            }
            mvc.perform(get(playback, first).header("Authorization", viewer))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.nextEpisode").isEmpty())
                    .andExpect(jsonPath("$.nextEpisodeUnavailable").value(true));
            mvc.perform(get("/api/v1/me/continue-watching").header("Authorization", viewer))
                    .andExpect(status().isOk()).andExpect(jsonPath("$").isEmpty());
        }
    }

    @Test
    void releaseOrderKeepsViewingPositionAndExcludesHiddenPartsBeforePaging() throws Exception {
        UUID group = franchise("Seasons", "PUBLISHED");
        UUID missing = createTitle(titleInput("Undated", ContentType.OVA, MovieStatus.PUBLISHED, group, 1));
        UUID later = createTitle(titleInput("Later", ContentType.OVA, MovieStatus.PUBLISHED, group, 2));
        UUID early = createTitle(titleInput("Early", ContentType.OVA, MovieStatus.PUBLISHED, group, 3));
        createTitle(titleInput("Hidden", ContentType.OVA, MovieStatus.DRAFT, group, 4));
        UUID tie = createTitle(titleInput("Tie", ContentType.OVA, MovieStatus.PUBLISHED, group, 5));
        jdbc.update("UPDATE titles SET release_year=NULL WHERE id=?", missing);
        jdbc.update("UPDATE titles SET release_year=2000 WHERE id=?", early);
        var path = "/api/v1/franchises/{id}";
        for (String order : List.of("viewing", "release")) {
            var expected = order.equals("release") ? List.of(early, later, tie, missing)
                    : List.of(missing, later, early, tie);
            for (int i = 0; i < expected.size(); i++) {
                mvc.perform(get(path, group).param("order", order).param("size", "1")
                                .param("page", Integer.toString(i)).header("Authorization", viewer))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(4))
                        .andExpect(jsonPath("$.items[0].id").value(expected.get(i).toString()))
                        .andExpect(jsonPath("$.items[0].franchise.order").value(
                                List.of(missing, later, early, group, tie).indexOf(expected.get(i)) + 1));
            }
        }
        mvc.perform(get(path, group).param("order", "story").header("Authorization", viewer))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
    }

    @Test
    void plannedCountIsPresenceAwareIndependentOfRowsAndClearedOnlyOnValidFilmConversion() throws Exception {
        var input = titleInput("Episode plan", ContentType.OVA, MovieStatus.DRAFT, null, null);
        var payload = mapper.valueToTree(input).asObject().put("expectedEpisodeCount", Integer.MAX_VALUE);
        UUID title = id(body(mvc.perform(post(TITLES).header("Authorization", admin)
                        .contentType("application/json").content(json(payload))).andExpect(status().isCreated())
                .andExpect(jsonPath("$.episodeCount").value(0))
                .andExpect(jsonPath("$.expectedEpisodeCount").value(Integer.MAX_VALUE))));
        titles.add(title);
        payload.remove("expectedEpisodeCount");
        putMember(title, payload).andExpect(status().isOk())
                .andExpect(jsonPath("$.expectedEpisodeCount").value(Integer.MAX_VALUE));
        putMember(title, payload.put("contentType", "MOVIE")).andExpect(status().isConflict());
        mvc.perform(get(TITLES + "/{id}", title).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.expectedEpisodeCount").value(Integer.MAX_VALUE));
        payload.put("contentType", "OVA");
        for (String invalid : List.of("0", "-1", "2.5", "2147483648")) {
            payload.set("expectedEpisodeCount", mapper.readTree(invalid));
            putMember(title, payload).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.fieldErrors[0].field").value("expectedEpisodeCount"));
        }
        putMember(title, payload.put("expectedEpisodeCount", "1")).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        putMember(title, payload.putNull("expectedEpisodeCount")).andExpect(status().isOk())
                .andExpect(jsonPath("$.expectedEpisodeCount").isEmpty());
        episode(title, "Only", "PUBLISHED");
        putMember(title, payload.put("expectedEpisodeCount", 1)).andExpect(status().isOk());
        putMember(title, payload.put("contentType", "MOVIE")).andExpect(status().isBadRequest());
        payload.remove("expectedEpisodeCount");
        putMember(title, payload).andExpect(status().isConflict());
        convert(title);
        mvc.perform(get(TITLES + "/{id}", title).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.expectedEpisodeCount").isEmpty());
        putMember(title, payload.put("contentType", "OVA").put("expectedEpisodeCount", 1))
                .andExpect(status().isOk());
        episode(title, "More", "PUBLISHED");
        putMember(title, payload).andExpect(status().isOk()).andExpect(jsonPath("$.episodeCount").value(2));
    }

    @Test
    void filmEpisodeIsRetainedAndOnlyAnEligibleSeriesCanBecomeAFilm() throws Exception {
        var input = titleInput("Film fixture", ContentType.MOVIE, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        var stored = body(mvc.perform(get(TITLES + SERIES, title).header("Authorization", admin))
                .andExpect(status().isOk()));
        UUID episode = id(stored.path("items").get(0));
        assertThat(stored.path("items").size()).isEqualTo(1);
        assertThat(stored.path("items").get(0).path("status").asString()).isEqualTo("PUBLISHED");
        assertThat(stored.path("items").get(0).path("ordinal").asInt()).isEqualTo(1);
        mvc.perform(delete(EPISODES + "/{id}", episode).param("expectedVersion", "0").header("Authorization", admin))
                .andExpect(status().isConflict());
        mvc.perform(post(TITLES + SERIES, title).header("Authorization", admin)
                        .contentType("application/json")
                        .content(json(Map.of("status", "DRAFT", "expectedOrderVersion", "0"))))
                .andExpect(status().isConflict());

        replaceTitle(title, input, ContentType.TV_SEASON, MovieStatus.ARCHIVED).andExpect(status().isConflict());
        replaceTitle(title, input, ContentType.TV_SEASON, MovieStatus.DRAFT).andExpect(status().isOk());
        mvc.perform(delete(EPISODES + "/{id}", episode).param("expectedVersion", "0").header("Authorization", admin))
                .andExpect(status().isNoContent());
        replaceTitle(title, input, ContentType.MOVIE, MovieStatus.DRAFT).andExpect(status().isConflict());
        mvc.perform(put(EPISODES + "/{id}", episode).header("Authorization", admin)
                        .contentType("application/json")
                        .content(json(Map.of("status", "PUBLISHED", "expectedVersion", "1"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PUBLICATION_CONFLICT"));
        mvc.perform(put(EPISODES + "/{id}", episode).header("Authorization", admin)
                        .contentType("application/json")
                        .content(json(Map.of("status", "DRAFT", "expectedVersion", "1"))))
                .andExpect(status().isOk());
        convert(title);
        replaceTitle(title, input, ContentType.MOVIE, MovieStatus.PUBLISHED)
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PUBLICATION_CONFLICT"));
        seedReady(episode);
        publish(title, null).andExpect(status().isOk());
        mvc.perform(get(TITLES + "/{id}", title).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.episode.id").value(episode.toString()));
    }

    @Test
    void hiddenFranchiseOnlyHidesItsOwnPageReferenceAndSearchName() throws Exception {
        String oldName = "Qzaxiv Collected";
        String renamed = "Vovqax Collection";
        UUID franchise = franchise(oldName, "PUBLISHED");
        var alphaInput = titleInput("Part Alpha", ContentType.MOVIE, MovieStatus.PUBLISHED, franchise, 3);
        UUID alpha = createTitle(alphaInput);
        UUID zulu = createTitle(titleInput("Part Zulus", ContentType.MOVIE, MovieStatus.PUBLISHED, franchise, 1));
        createTitle(titleInput("Hidden Part", ContentType.MOVIE, MovieStatus.DRAFT, franchise, 2));

        mvc.perform(get("/api/v1/franchises/{id}?size=1", franchise).header("Authorization", viewer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(2))
                .andExpect(jsonPath("$.items[0].id").value(zulu.toString()));
        assertThat(searchIds(oldName)).containsExactly(zulu, alpha);
        for (String bearer : List.of(viewer, admin)) {
            mvc.perform(suggest(oldName, bearer)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.items.length()").value(2))
                    .andExpect(jsonPath("$.items[0].titleId").value(zulu.toString()))
                    .andExpect(jsonPath("$.items[1].titleId").value(alpha.toString()))
                    .andExpect(jsonPath("$.items[0].matchedName").value(oldName))
                    .andExpect(jsonPath("$.items[0].franchiseName").value(oldName));
        }
        mvc.perform(post("/api/v1/search").header("Authorization", viewer)
                        .contentType("application/json").content(json(Map.of("q", oldName))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].matchedName").value(oldName))
                .andExpect(jsonPath("$.items[0].title.franchise.id").value(franchise.toString()));
        assertThat(searchIds("Part")).containsExactly(zulu, alpha);
        UUID ownName = createTitle(titleInput(oldName, ContentType.MOVIE, MovieStatus.PUBLISHED, null, null));
        assertThat(searchIds(oldName)).containsExactly(ownName, zulu, alpha);
        archiveTitle(ownName);
        UUID row = jdbc.queryForObject("SELECT id FROM title_search_names WHERE franchise_id = ?", UUID.class,
                franchise);

        var slug = "renamed-" + franchise;
        mvc.perform(put(FRANCHISES + "/{id}", franchise).header("Authorization", admin)
                        .contentType("application/json").content(json(franchiseEdit(renamed, slug, "PUBLISHED", "0"))))
                .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT id FROM title_search_names WHERE franchise_id = ?", UUID.class,
                franchise)).isEqualTo(row);
        assertThat(searchIds(oldName)).isEmpty();
        assertThat(searchIds(renamed)).containsExactly(zulu, alpha);

        for (String state : List.of("DRAFT", "ARCHIVED")) {
            if (state.equals("DRAFT")) {
                mvc.perform(put(FRANCHISES + "/{id}", franchise).header("Authorization", admin)
                                .contentType("application/json")
                                .content(json(franchiseEdit(renamed, slug, state, "1"))))
                        .andExpect(status().isOk());
            } else {
                mvc.perform(delete(FRANCHISES + "/{id}", franchise).param("expectedVersion", "2")
                                .header("Authorization", admin))
                        .andExpect(status().isNoContent());
            }
            assertThat(searchIds(renamed)).isEmpty();
            assertThat(searchIds("Part")).containsExactly(alpha, zulu);
            for (String bearer : List.of(viewer, admin)) {
                mvc.perform(suggest(renamed, bearer)).andExpect(status().isOk())
                        .andExpect(jsonPath("$.items").isEmpty());
                mvc.perform(suggest("Part", bearer)).andExpect(status().isOk())
                        .andExpect(jsonPath("$.items[0].titleId").value(alpha.toString()))
                        .andExpect(jsonPath("$.items[1].titleId").value(zulu.toString()))
                        .andExpect(jsonPath("$.items[0].franchiseName").value(org.hamcrest.Matchers.nullValue()));
            }
            mvc.perform(get("/api/v1/franchises/{id}", franchise).header("Authorization", admin))
                    .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("FRANCHISE_NOT_FOUND"));
            mvc.perform(get("/api/v1/titles/{id}", alpha).header("Authorization", viewer))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.franchise").doesNotExist());
            mvc.perform(get(FRANCHISES + "/{id}", franchise).header("Authorization", admin))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(3));
        }

        var parts = franchiseService.getAdmin(franchise, 0, 20, "3").items();
        var reversed = parts.reversed().stream().map(item -> item.title().id()).toList();
        franchiseService.reorder(franchise, reversed, "3");
        assertThat(searchIds("Part")).containsExactly(alpha, zulu);
        assertThat(searchIds(renamed)).isEmpty();

        String hiddenName = "Qqxet Hidden Collection";
        mvc.perform(put(FRANCHISES + "/{id}", franchise).header("Authorization", admin)
                        .contentType("application/json")
                        .content(json(franchiseEdit(hiddenName, slug, "ARCHIVED", "3"))))
                .andExpect(status().isOk());
        assertThat(searchIds("Part")).containsExactly(alpha, zulu);
        assertThat(searchIds(hiddenName)).isEmpty();

        var beforeMove = jdbc.queryForObject("SELECT rebuilt_at FROM title_search_documents WHERE title_id = ?",
                java.sql.Timestamp.class, alpha);
        var standalone = titleInput(alphaInput.title(), ContentType.MOVIE, MovieStatus.PUBLISHED, null, null);
        replaceTitle(alpha, standalone, ContentType.MOVIE, MovieStatus.PUBLISHED).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT rebuilt_at FROM title_search_documents WHERE title_id = ?",
                java.sql.Timestamp.class, alpha)).isEqualTo(beforeMove);

        jdbc.update("DELETE FROM title_search_names WHERE franchise_id = ?", franchise);
        reconciler.reconcile();
        assertThat(jdbc.queryForObject("SELECT name FROM title_search_names WHERE franchise_id = ?",
                String.class, franchise)).isEqualTo(hiddenName);
        assertThat(searchIds(hiddenName)).isEmpty();
    }

    @Test
    void aReplacementWithoutTheContentTypeIsRejectedAndKeepsTheMembership() throws Exception {
        UUID franchise = franchise("Kept Membership Fixture", "DRAFT");
        UUID title = createTitle(titleInput("Grouped Part", ContentType.MOVIE, MovieStatus.DRAFT, franchise, 1));
        // Isolate the missing type from missing revision and genre preconditions.
        Map<String, Object> legacy = new LinkedHashMap<>();
        legacy.put("title", "Grouped Part");
        legacy.put("slug", "legacy-" + title);
        legacy.put("description", "An ordinary edit from an old page");
        legacy.put("genreIds", List.of(new CatalogInputs(jdbc).genre("Catalog admin 262 fixture")));
        legacy.put("people", List.of());
        legacy.put("status", "DRAFT");

        mvc.perform(put(TITLES + "/{id}", title).header("Authorization", admin)
                        .contentType("application/json").content(json(
                                new CatalogInputs(jdbc).bind(mapper.valueToTree(legacy).asObject(), title))))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("contentType"));
        mvc.perform(get(TITLES + "/{id}", title).header("Authorization", admin))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.franchise.id").value(franchise.toString()))
                .andExpect(jsonPath("$.franchise.order").value(1))
                .andExpect(jsonPath("$.description").value("Fixture synopsis"));
    }

    @Test
    void concurrentReordersCommitWholePermutationsAndRejectStaleMembership() throws Exception {
        UUID franchise = franchise("Order fixture", "DRAFT");
        UUID title = createTitle(titleInput("Series", ContentType.TV_SEASON, MovieStatus.DRAFT, franchise, 1));
        UUID secondTitle = createTitle(titleInput("Second", ContentType.MOVIE, MovieStatus.DRAFT, franchise, 2));
        UUID thirdTitle = createTitle(titleInput("Third", ContentType.MOVIE, MovieStatus.DRAFT, franchise, 3));
        List<UUID> franchiseA = List.of(thirdTitle, title, secondTitle);
        List<UUID> franchiseB = List.of(secondTitle, thirdTitle, title);

        UUID one = episode(title, "One", "PUBLISHED");
        UUID two = episode(title, "Two", "DRAFT");
        UUID three = episode(title, "Three", "ARCHIVED");
        List<UUID> episodesA = List.of(two, three, one);
        List<UUID> episodesB = List.of(three, one, two);

        raceForOneCommit("FRANCHISE_ORDER_CONFLICT", () -> franchiseService.reorder(franchise, franchiseA, "3"),
                () -> franchiseService.reorder(franchise, franchiseB, "3"));
        raceForOneCommit("EPISODE_ORDER_CONFLICT", () -> episodeService.reorder(title, episodesA, "3"),
                () -> episodeService.reorder(title, episodesB, "3"));
        assertThat(franchiseService.getAdmin(franchise, 0, 20, "4").items()
                .stream().map(item -> item.title().id()).toList()).isIn(franchiseA, franchiseB);
        assertThat(episodeService.list(title, 0, 20, "4").items().stream().map(item -> item.id()).toList())
                .isIn(episodesA, episodesB);
        var duplicated = json(Map.of("ids", List.of(title, title, thirdTitle), "expectedVersion", "4"));
        mvc.perform(put(FRANCHISES + "/{id}/titles/order", franchise).header("Authorization", admin)
                        .contentType("application/json").content(duplicated))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("FRANCHISE_ORDER_CONFLICT"));
        mvc.perform(put(TITLES + SERIES + "/order", title).header("Authorization", admin)
                        .contentType("application/json")
                        .content(json(Map.of("ids", List.of(two, one), "expectedVersion", "4"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        mvc.perform(put(TITLES + SERIES + "/order", title).header("Authorization", admin)
                        .contentType("application/json")
                        .content(json(Map.of("ids", episodesA, "expectedVersion", "4"))))
                .andExpect(status().isNoContent());
    }

    @Test
    void waitingEpisodeEditSeesTheCommittedArchiveAndKeepsEntityAndOrderIndependent() throws Exception {
        UUID series = createTitle(titleInput("Concurrent edit", ContentType.ONA, MovieStatus.DRAFT, null, null));
        UUID first = episode(series, "One", "DRAFT");
        UUID second = episode(series, "Two", "DRAFT");
        var write = new EpisodeAdminService.Upsert(null, "Edited", null, MovieStatus.DRAFT, "0", null);
        afterWriter(() -> episodeService.update(first, write),
                () -> mvc.perform(put(EPISODES + "/{id}", first).header("Authorization", admin)
                        .contentType("application/json").content(json(Map.of(
                                "status", "DRAFT", "name", "Overwritten", "expectedVersion", "0")))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        assertThat(episodeService.update(second, write).version()).isEqualTo("1");
        var same = new EpisodeAdminService.Upsert(null, " Edited ", null, MovieStatus.DRAFT, "1", null);
        var before = jdbc.queryForMap("select * from episodes where id=?", first);
        assertThat(episodeService.update(first, same).version()).isEqualTo("1");
        assertThat(jdbc.queryForMap("select * from episodes where id=?", first)).isEqualTo(before);

        afterWriter(() -> episodeService.archive(first, "1"),
                () -> mvc.perform(put(EPISODES + "/{id}", first).header("Authorization", admin)
                        .contentType("application/json").content(json(same))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        mvc.perform(delete(EPISODES + "/{id}", first).header("Authorization", admin).param("expectedVersion", "1"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        mvc.perform(delete(EPISODES + "/{id}", first).header("Authorization", admin).param("expectedVersion", "2"))
                .andExpect(status().isNoContent());
        var episodes = episodeService.list(series, 0, 2, "2");
        assertThat(episodes.items()).extracting(EpisodeAdminService.EpisodeData::version).containsExactly("2", "1");
        assertThat(episodes.items().getFirst().status()).isEqualTo(MovieStatus.ARCHIVED);
        assertThat(new CatalogInputs(jdbc).version(series)).isEqualTo("0");
    }

    @Test
    void waitingFranchiseEditCannotOverwriteOrArchiveAChangedRowAndNoOpKeepsItsTimestamp() throws Exception {
        UUID group = franchise("Original", "DRAFT");
        String slug = "edit-" + group;
        var first = new FranchiseService.Upsert("Changed", slug, null, MovieStatus.DRAFT, "0");
        afterWriter(() -> franchiseService.update(group, first),
                () -> mvc.perform(put(FRANCHISES + "/{id}", group).header("Authorization", admin)
                        .contentType("application/json").content(json(franchiseEdit("Lost", slug, "DRAFT", "0")))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        var before = jdbc.queryForMap("select * from franchises where id=?", group);
        mvc.perform(put(FRANCHISES + "/{id}", group).header("Authorization", admin)
                        .contentType("application/json").content(json(franchiseEdit(" Changed ", slug, "DRAFT", "1"))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.version").value("1"));
        assertThat(jdbc.queryForMap("select * from franchises where id=?", group)).isEqualTo(before);
        mvc.perform(delete(FRANCHISES + "/{id}", group).header("Authorization", admin).param("expectedVersion", "0"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("CATALOG_VERSION_CONFLICT"));
        franchiseService.archive(group, "1");
        franchiseService.archive(group, "2");
        mvc.perform(get(FRANCHISES + "/{id}", group).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.franchise.version").value("2"))
                .andExpect(jsonPath("$.franchise.name").value("Changed"))
                .andExpect(jsonPath("$.franchise.status").value("ARCHIVED"))
                .andExpect(jsonPath("$.items").isEmpty()).andExpect(jsonPath("$.orderVersion").value("0"));
    }

    @Test
    void episodePagesAndAppendsRejectStaleVersionsEvenAfterReturningToTheOriginalOrder() throws Exception {
        UUID series = createTitle(titleInput("Pages", ContentType.OVA, MovieStatus.DRAFT, null, null));
        mvc.perform(get(TITLES + SERIES, series).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.orderVersion").value("0"));
        bulk(series, admin, batch(100)).andExpect(status().isCreated());
        mvc.perform(get(TITLES + SERIES, series).header("Authorization", admin).param("size", "100"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.orderVersion").value("1"))
                .andExpect(jsonPath("$.items.length()").value(100));
        UUID extra = episode(series, "Next", "DRAFT");
        mvc.perform(get(TITLES + SERIES, series).header("Authorization", admin).param("size", "100")
                        .param("page", "1").param("expectedOrderVersion", "1"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        mvc.perform(get(TITLES + SERIES, series).header("Authorization", admin).param("size", "100")
                        .param("page", "1").param("expectedOrderVersion", "2"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value(extra.toString()));
        bulk(series, admin, labelsAt("1", "unique")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        mvc.perform(post(TITLES + SERIES, series).header("Authorization", admin).contentType("application/json")
                        .content(json(Map.of("status", "DRAFT", "expectedOrderVersion", "1"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        List<UUID> ids = jdbc.queryForList("select id from episodes where title_id=? order by ordinal",
                UUID.class, series);
        assertThat(ids).hasSize(101);
        episodeService.reorder(series, ids, "2");
        episodeService.reorder(series, ids.reversed(), "2");
        episodeService.reorder(series, ids, "3");
        mvc.perform(put(TITLES + SERIES + "/order", series).header("Authorization", admin)
                        .contentType("application/json").content(json(Map.of("ids", ids, "expectedVersion", "2"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        assertThat(episodeService.list(series, 1, 100, "4").items()).singleElement()
                .satisfies(item -> assertThat(item.version()).isEqualTo("0"));
    }

    @Test
    void franchiseOrderChecksPositionsAndMembershipAcrossPagesWithoutChangingTitleVersions() throws Exception {
        UUID group = franchise("Parts", "PUBLISHED");
        UUID first = createTitle(titleInput("First", ContentType.OVA, MovieStatus.PUBLISHED, group, 2));
        UUID second = createTitle(titleInput("Hidden", ContentType.OVA, MovieStatus.ARCHIVED, group, 4));
        mvc.perform(get(FRANCHISES + "/{id}", group).header("Authorization", admin).param("size", "1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].version").value("1"))
                .andExpect(jsonPath("$.items[0].franchise.order").value(2))
                .andExpect(jsonPath("$.orderVersion").value("2"));
        franchiseService.reorder(group, List.of(first, second), "2");
        franchiseService.reorder(group, List.of(first, second), "3");
        mvc.perform(get(FRANCHISES + "/{id}", group).header("Authorization", admin).param("size", "1")
                        .param("page", "1").param("expectedOrderVersion", "2"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("FRANCHISE_ORDER_CONFLICT"));
        mvc.perform(get(FRANCHISES + "/{id}", group).header("Authorization", admin).param("size", "1")
                        .param("page", "1").param("expectedOrderVersion", "3"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].franchise.order").value(2))
                .andExpect(jsonPath("$.items[0].version").value("0"))
                .andExpect(jsonPath("$.franchise.version").value("0"));
        mvc.perform(get("/api/v1/franchises/{id}", group).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.orderVersion").doesNotHaveJsonPath())
                .andExpect(jsonPath("$.franchise.version").doesNotHaveJsonPath())
                .andExpect(jsonPath("$.items[0].franchise.orderVersion").doesNotHaveJsonPath())
                .andExpect(jsonPath("$.items[0].version").doesNotHaveJsonPath());
    }

    @Test
    void conditionsRejectRepeatedQueryValuesAndMalformedVersionsBeforeMutation() throws Exception {
        UUID series = createTitle(titleInput("Malformed", ContentType.OVA, MovieStatus.DRAFT, null, null));
        UUID episode = episode(series, "One", "DRAFT");
        mvc.perform(delete(EPISODES + "/{id}", episode).header("Authorization", admin))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        mvc.perform(delete(EPISODES + "/{id}", episode).header("Authorization", admin)
                        .param("expectedVersion", "0", "0"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        mvc.perform(get(TITLES + SERIES, series).header("Authorization", admin).param("expectedOrderVersion", "1", "1"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        for (String invalid : List.of("", "-1", "+1", "00", " 0", "1.0", "9223372036854775808")) {
            mvc.perform(put(EPISODES + "/{id}", episode).header("Authorization", admin)
                            .contentType("application/json").content(json(Map.of(
                                    "status", "ARCHIVED", "expectedVersion", invalid))))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        for (Object wrong : List.of(1, 1.0, false, List.of("0"), Map.of())) {
            mvc.perform(post(TITLES + SERIES, series).header("Authorization", admin)
                            .contentType("application/json").content(json(Map.of(
                                    "status", "DRAFT", "expectedOrderVersion", wrong))))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
        bulk(series, admin, "{\"episodes\":[{\"displayLabel\":\"two\"}]}").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("expectedOrderVersion"));
        assertThat(episodeService.get(episode).version()).isEqualTo("0");
        assertThat(count(series)).isOne();
    }

    @Test
    void viewerPagesProjectDurationsWithoutProgressOrPerEpisodeLoads() throws Exception {
        UUID series = createTitle(titleInput("Durations", ContentType.TV_SEASON, MovieStatus.PUBLISHED, null, null));
        seedReady(episode(series, "First", "DRAFT"));
        bulk(series, admin, batchAt("1", 100)).andExpect(status().isCreated());
        jdbc.queryForList("select id from episodes where title_id=? and ordinal>1", UUID.class, series)
                .forEach(this::seedReady);
        jdbc.update("UPDATE episodes SET status='PUBLISHED' WHERE title_id=?", series);
        var statistics = entities.unwrap(SessionFactory.class).getStatistics();
        boolean previous = statistics.isStatisticsEnabled();
        statistics.setStatisticsEnabled(true);
        try {
            Long small = null;
            for (int size : List.of(1, 24, 100)) {
                var recorder = new JdbcStatementRecorder();
                var client = JdbcClient.create(recorder.wrap(jdbc.getDataSource()));
                var service = new ViewerEpisodes(viewerEpisodes, movieService, client,
                        new com.vodplatform.catalog.service.ImageCatalog(client));
                long before = statistics.getPrepareStatementCount();
                service.list(series, UUID.randomUUID(), 0, size);
                long statements = statistics.getPrepareStatementCount() - before;
                assertThat(recorder.transactions()).singleElement().satisfies(sql -> assertThat(sql).hasSize(1));
                var page = body(mvc.perform(get("/api/v1/titles/{id}/episodes", series)
                                .param("size", Integer.toString(size)).header("Authorization", viewer))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(size))
                        .andExpect(jsonPath("$.items[0].durationSeconds").value(60))
                        .andExpect(jsonPath("$.items[0].progress").isEmpty()));
                if (small == null) {
                    small = statements;
                } else {
                    assertThat(statements).isEqualTo(small);
                    assertThat(page.path("items").get(1).path("durationSeconds").asInt()).isEqualTo(60);
                }
            }
        } finally {
            statistics.setStatisticsEnabled(previous);
        }
    }

    @Test
    void franchiseAndEpisodePageStatementCountsDoNotGrowWithMoreRows() throws Exception {
        UUID franchise = franchise("Paging fixture", "PUBLISHED");
        UUID series = createTitle(titleInput("Hidden Series", ContentType.TV_SEASON, MovieStatus.DRAFT, null, null));
        for (int position = 1; position <= 4; position++) {
            createTitle(titleInput("Part " + position, ContentType.MOVIE, MovieStatus.PUBLISHED, franchise, position));
            episode(series, "Episode " + position, "PUBLISHED");
        }
        var statistics = entities.unwrap(SessionFactory.class).getStatistics();
        boolean previous = statistics.isStatisticsEnabled();
        statistics.setStatisticsEnabled(true);
        try {
            long start = statistics.getPrepareStatementCount();
            franchiseService.get(franchise, 0, 1, "viewing");
            long small = statistics.getPrepareStatementCount() - start;
            start = statistics.getPrepareStatementCount();
            franchiseService.get(franchise, 0, 3, "viewing");
            assertThat(statistics.getPrepareStatementCount() - start).isEqualTo(small);
            assertThat(small).isBetween(5L, 6L);

            start = statistics.getPrepareStatementCount();
            episodeService.list(series, 0, 1, null);
            small = statistics.getPrepareStatementCount() - start;
            start = statistics.getPrepareStatementCount();
            episodeService.list(series, 0, 3, null);
            assertThat(statistics.getPrepareStatementCount() - start).isEqualTo(small);
            assertThat(small).isEqualTo(4);
        } finally {
            statistics.setStatisticsEnabled(previous);
        }
    }

    @Test
    void wrongRoleJsonTypesAreMalformedOnBothAdminWrites() throws Exception {
        UUID franchise = franchise("Role types", "DRAFT");
        var input = titleInput("Role input", ContentType.OVA, MovieStatus.DRAFT, franchise, 1);
        UUID title = createTitle(input);
        var payload = mapper.valueToTree(input).asObject();
        for (String wrongType : List.of("1", "true", "[]", "{}")) {
            payload.set("franchiseRole", mapper.readTree(wrongType));
            mvc.perform(post(TITLES).header("Authorization", admin)
                            .contentType("application/json").content(json(payload)))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
            putMember(title, payload).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
        putMember(title, payload.put("franchiseRole", "OTHER")).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("franchiseRole"));
        assertThat(rawRole(title)).isNull();
    }

    @Test
    void roleIsPresenceAwareAndVisibleOnlyOnPartAndAdminDetail() throws Exception {
        UUID franchise = franchise("Role series", "PUBLISHED");
        var input = titleInput("Member", ContentType.MOVIE, MovieStatus.PUBLISHED, franchise, 1);
        UUID member = createTitle(input);
        UUID hidden = createTitle(titleInput("Hidden", ContentType.OVA, MovieStatus.ARCHIVED, franchise, 2));
        var payload = mapper.valueToTree(input).asObject();
        payload.remove("franchiseRole");
        putMember(member, payload).andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").value("MAIN"));
        assertThat(rawRole(member)).isNull();
        for (String role : List.of("MAIN", "SIDE_STORY", "SPIN_OFF", "SPECIAL", "RECAP", "ALTERNATIVE")) {
            payload.put("franchiseRole", role);
            putMember(member, payload).andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").value(role));
            payload.remove("franchiseRole");
            putMember(member, payload).andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").value(role));
            assertThat(rawRole(member)).isEqualTo(role);
        }
        var roleUpdate = new CatalogInputs(jdbc).bind(
                mapper.treeToValue(payload.put("franchiseRole", "ALTERNATIVE"), UpsertMovieRequest.class), member);
        race(() -> franchiseService.reorder(franchise, List.of(hidden, member), "2"), () -> {
            try {
                movieService.update(member, roleUpdate);
            } catch (com.vodplatform.shared.error.ApiException conflict) {
                assertThat(conflict.getCode()).isEqualTo("FRANCHISE_ORDER_CONFLICT");
            }
        });
        assertThat(rawRole(member)).isEqualTo("ALTERNATIVE");
        payload.put("franchiseOrder", 2);
        for (String bearer : List.of(admin, viewer)) {
            mvc.perform(get("/api/v1/franchises/{id}", franchise).header("Authorization", bearer))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(1))
                    .andExpect(jsonPath("$.items[0].franchiseRole").value("ALTERNATIVE"))
                    .andExpect(jsonPath("$.items[0].franchise.order").value(2));
            mvc.perform(get("/api/v1/titles/{id}", member).header("Authorization", bearer))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").doesNotHaveJsonPath())
                    .andExpect(jsonPath("$.franchise.franchiseRole").doesNotHaveJsonPath());
        }
        mvc.perform(delete(FRANCHISES + "/{id}", franchise).param("expectedVersion", "0")
                        .header("Authorization", admin))
                .andExpect(status().isNoContent());
        mvc.perform(get(FRANCHISES + "/{id}", franchise).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(2))
                .andExpect(jsonPath("$.items[0].franchiseRole").value("MAIN"))
                .andExpect(jsonPath("$.items[1].franchiseRole").value("ALTERNATIVE"));
        mvc.perform(get(TITLES + "/{id}", member).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").value("ALTERNATIVE"));
        mvc.perform(get("/api/v1/titles/{id}", member).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.franchise").doesNotHaveJsonPath())
                .andExpect(jsonPath("$.franchiseRole").doesNotHaveJsonPath());
        payload.putNull("franchiseRole");
        putMember(member, payload).andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").value("MAIN"));
        assertThat(rawRole(member)).isNull();
        putMember(member, payload.put("franchiseRole", "SPECIAL")).andExpect(status().isOk());
        payload.put("franchiseId", franchise("New", "DRAFT").toString());
        payload.remove("franchiseRole");
        putMember(member, payload).andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").value("MAIN"));
        assertThat(rawRole(member)).isNull();
        putMember(member, payload.put("franchiseRole", "RECAP")).andExpect(status().isOk());
        payload.putNull("franchiseId").putNull("franchiseOrder");
        putMember(member, payload).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("franchiseRole"));
        assertThat(rawRole(member)).isEqualTo("RECAP");
        payload.remove("franchiseRole");
        putMember(member, payload).andExpect(status().isOk()).andExpect(jsonPath("$.franchiseRole").isEmpty());
        assertThat(rawRole(member)).isNull();
    }

    private ResultActions putMember(UUID id, JsonNode payload) throws Exception {
        return mvc.perform(put(TITLES + "/{id}", id).header("Authorization", admin)
                .contentType("application/json").content(json(new CatalogInputs(jdbc).bind(payload.asObject(), id))));
    }

    private String rawRole(UUID id) {
        return jdbc.queryForObject("SELECT franchise_role FROM titles WHERE id = ?", String.class, id);
    }

    @Test
    void bulkAuthorizesBeforeParsingAndValidatesTheWholeRequest() throws Exception {
        UUID series = createTitle(titleInput("Bulk", ContentType.ONA, MovieStatus.DRAFT, null, null));
        mvc.perform(post(TITLES + SERIES + "/bulk", series).contentType("application/json").content("{"))
                .andExpect(status().isUnauthorized());
        bulk(series, viewer, "{").andExpect(status().isForbidden());
        bulk(UUID.randomUUID(), admin, batch(1)).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
        UUID movie = createTitle(titleInput("Film", ContentType.MOVIE, MovieStatus.DRAFT, null, null));
        bulk(movie, admin, batch(1)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TITLE_CONTENT_TYPE_CONFLICT"));
        for (String invalid : List.of("{", "[]", "{\"episodes\":1}", "{\"episodes\":[true]}",
                "{\"episodes\":[{\"displayLabel\":1}]}", "{\"episodes\":[{\"name\":false}]}")) {
            bulk(series, admin, invalid).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
        for (String invalid : List.of("{}", batch(0), batch(201), "{\"episodes\":[null]}",
                "{\"episodes\":[{\"displayLabel\":\"a\",\"ordinal\":1}]}",
                "{\"status\":null,\"episodes\":[{\"displayLabel\":\"a\"}]}",
                labels("a", "a"), labels("a", " a　"), labels(" "), labels("x\t"), labels(" " + "🎬".repeat(50)),
                json(Map.of("episodes", List.of(Map.of("displayLabel", "ok", "name", " ")))))) {
            bulk(series, admin, invalid).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        bulk(series, admin, labels("good", " ")).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("episodes[1].displayLabel"));
        assertThat(count(series)).isZero();
    }

    @Test
    void appendsTwoHundredDraftsAfterArchiveAndRejectsReplayAndOverflow() throws Exception {
        UUID series = createTitle(titleInput("Bulk", ContentType.TV_SEASON, MovieStatus.ARCHIVED, null, null));
        episode(series, "Fallback", "ARCHIVED");
        var result = bulk(series, admin, batchAt("1", 200)).andExpect(status().isCreated());
        assertThat(result.andReturn().getResponse().getHeader("Location")).isNull();
        var drafts = body(result).path("items");
        assertThat(drafts.size()).isEqualTo(200);
        for (int i = 0; i < 200; i++) {
            var draft = drafts.get(i);
            assertThat(draft.path("ordinal").asInt()).isEqualTo(i + 2);
            assertThat(draft.path("displayLabel").asString()).isEqualTo("SP" + i);
            assertThat(draft.path("status").asString()).isEqualTo("DRAFT");
            assertThat(draft.path("videoStatus").isNull()).isTrue();
            assertThat(draft.path("version").asString()).isEqualTo("0");
        }
        assertThat(episodeService.list(series, 0, 1, null).orderVersion()).isEqualTo("2");
        episodeService.archive(id(drafts.get(0)), "0");
        bulk(series, admin, batchAt("1", 200)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.fieldErrors.length()").value(200));
        bulk(series, admin, labels(" 1", "new", "SP0 ")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EPISODE_LABEL_CONFLICT"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("episodes[0].displayLabel"))
                .andExpect(jsonPath("$.fieldErrors[1].field").value("episodes[2].displayLabel"));
        assertThat(count(series)).isEqualTo(201);
        bulk(series, admin, labelsAt("2", " sp0 ", "S P0", "S  P0", "🎬".repeat(50))).andExpect(status().isCreated())
                .andExpect(jsonPath("$.items[0].displayLabel").value("sp0"));
        jdbc.update("UPDATE episodes SET ordinal = 2147483646 WHERE id = ?", id(drafts.get(0)));
        bulk(series, admin, labelsAt("3", "second", "overflow")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EPISODE_ORDER_CONFLICT"));
        assertThat(count(series)).isEqualTo(205);
    }

    @Test
    void databaseFailureOnSecondInsertRollsBackAndAllowsManualRetry() throws Exception {
        UUID series = createTitle(titleInput("Rollback", ContentType.SPECIAL, MovieStatus.DRAFT, null, null));
        var request = mapper.readValue(batch(3), BulkEpisodeCreateRequest.class);
        jdbc.execute("ALTER TABLE episodes ADD CONSTRAINT test_abort_second CHECK (title_id <> '"
                + series + "' OR ordinal <> 2)");
        try {
            assertThatThrownBy(() -> episodeService.bulkCreate(series, request))
                    .hasStackTraceContaining("test_abort_second");
            assertThat(count(series)).isZero();
            assertThat(episodeService.list(series, 0, 1, null).orderVersion()).isEqualTo("0");
        } finally {
            jdbc.execute("ALTER TABLE episodes DROP CONSTRAINT test_abort_second");
        }
        bulk(series, admin, batch(3)).andExpect(status().isCreated());
        assertThat(count(series)).isEqualTo(3);
    }

    @Test
    void waitingBulkSeesTheCommittedBulkAndEveryKindOfSingleEpisodeWrite() throws Exception {
        UUID series = createTitle(titleInput("Waiting", ContentType.OVA, MovieStatus.DRAFT, null, null));
        var request = mapper.readValue(batch(2), BulkEpisodeCreateRequest.class);
        afterWriter(series, () -> episodeService.bulkCreate(series, request), batch(2))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.fieldErrors.length()").value(2));
        assertThat(count(series)).isEqualTo(2);
        var first = episodeService.list(series, 0, 2, "1").items().getFirst();
        var single = new EpisodeAdminService.Upsert(null, null, null, MovieStatus.DRAFT, null, "1");
        afterWriter(series, () -> episodeService.create(series, single), labels("3"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_LABEL_CONFLICT"));
        afterWriter(series, () -> episodeService.update(first.id(),
                new EpisodeAdminService.Upsert("edited", null, null, MovieStatus.DRAFT, "0", null)),
                labelsAt("2", "edited"))
                .andExpect(status().isConflict());
        afterWriter(series, () -> episodeService.archive(first.id(), "1"), labelsAt("2", "SP0"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.items[0].ordinal").value(4));
        var ids = episodeService.list(series, 0, 4, "3").items().reversed().stream().map(item -> item.id()).toList();
        afterWriter(series, () -> episodeService.reorder(series, ids, "3"), labelsAt("3", "2"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EPISODE_LABEL_CONFLICT"));
        assertThat(count(series)).isEqualTo(4);
        // A single edit keeps its original rules, even when that creates a duplicate.
        episodeService.update(first.id(),
                new EpisodeAdminService.Upsert("SP0", null, null, MovieStatus.ARCHIVED, "2", null));
        assertThat(count(series)).isEqualTo(4);
    }

    @Test
    void waitingBulkRechecksTheTypeAfterACommittedChangeToMovie() throws Exception {
        var input = titleInput("Switch", ContentType.OVA, MovieStatus.DRAFT, null, null);
        UUID title = createTitle(input);
        episode(title, "Only", "PUBLISHED");
        afterWriter(title, () -> convert(title), batchAt("1", 1))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TITLE_CONTENT_TYPE_CONFLICT"));
        assertThat(count(title)).isOne();
    }

    // Keep the writer open until PostgreSQL itself reports the competing transaction waiting on it.
    private ResultActions afterWriter(UUID title, Runnable writer, String payload) throws Exception {
        return afterWriter(writer, () -> bulk(title, admin, payload));
    }

    private ResultActions afterWriter(Runnable writer, Callable<ResultActions> competing) throws Exception {
        try (var tasks = Executors.newVirtualThreadPerTaskExecutor()) {
            var pending = new AtomicReference<java.util.concurrent.Future<ResultActions>>();
            new TransactionTemplate(transactions).executeWithoutResult(transaction -> {
                writer.run();
                pending.set(tasks.submit(competing));
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
                do {
                    if (Boolean.TRUE.equals(jdbc.queryForObject("""
                            SELECT EXISTS (SELECT FROM pg_locks
                                WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))
                            """, Boolean.class))) {
                        return;
                    }
                    java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(20));
                } while (!pending.get().isDone() && System.nanoTime() < deadline);
                throw new AssertionError("The competing request did not wait on the writer");
            });
            return pending.get().get(10, TimeUnit.SECONDS);
        }
    }

    private int count(UUID id) {
        return jdbc.queryForObject("SELECT count(*) FROM episodes WHERE title_id = ?", Integer.class, id);
    }

    private String batch(int size) {
        return batchAt("0", size);
    }

    private String batchAt(String version, int size) {
        return labelsAt(version, IntStream.range(0, size).mapToObj(i -> "SP" + i).toArray(String[]::new));
    }

    private String labels(String... labels) {
        return labelsAt("0", labels);
    }

    private String labelsAt(String version, String... labels) {
        return json(Map.of("expectedOrderVersion", version, "episodes", java.util.Arrays.stream(labels)
                .map(label -> Map.of("displayLabel", label)).toList()));
    }

    private ResultActions bulk(UUID id, String bearer, String payload) throws Exception {
        return mvc.perform(post(TITLES + SERIES + "/bulk", id).header("Authorization", bearer)
                .contentType("application/json").content(payload));
    }

    private UUID franchise(String name, String state) throws Exception {
        var body = franchiseInput(name, "franchise-" + UUID.randomUUID(), state);
        UUID result = id(body(mvc.perform(post(FRANCHISES).header("Authorization", admin)
                .contentType("application/json").content(json(body))).andExpect(status().isCreated())));
        franchises.add(result);
        return result;
    }

    private static Map<String, String> franchiseInput(String name, String slug, String state) {
        return Map.of("name", name, "slug", slug, "status", state);
    }

    private static Map<String, String> franchiseEdit(String name, String slug, String state, String version) {
        return Map.of("name", name, "slug", slug, "status", state, "expectedVersion", version);
    }

    private UpsertMovieRequest titleInput(String name, ContentType type, MovieStatus state, UUID franchise,
                                          Integer order) {
        var genre = new CatalogInputs(jdbc).genre("Catalog admin 262 fixture");
        return new UpsertMovieRequest(name, "fixture-" + UUID.randomUUID(), "Fixture synopsis", 2026,
                null, List.of(genre), List.of(), state, type, null, franchise, order);
    }

    private UUID createTitle(UpsertMovieRequest input) throws Exception {
        if (input.status() == MovieStatus.PUBLISHED) {
            UUID title = createTitle(new UpsertMovieRequest(input.title(), input.slug(), input.description(),
                    input.releaseYear(), input.maturityRating(), input.genreIds(), input.people(), MovieStatus.DRAFT,
                    input.contentType(), input.partLabel(), input.franchiseId(), input.franchiseOrder()));
            if (input.contentType() == ContentType.MOVIE) seedReady(EpisodeFixtures.episode(jdbc, title));
            publish(title, null).andExpect(status().isOk());
            return title;
        }
        UUID id = id(body(mvc.perform(post(TITLES).header("Authorization", admin)
                .contentType("application/json").content(json(new CatalogInputs(jdbc).bind(input, null))))
                .andExpect(status().isCreated())));
        titles.add(id);
        return id;
    }

    private ResultActions replaceTitle(UUID title, UpsertMovieRequest input, ContentType type, MovieStatus state)
            throws Exception {
        var replacement = new UpsertMovieRequest(input.title(), input.slug(), input.description(), input.releaseYear(),
                input.maturityRating(), input.genreIds(), input.people(), state, type, input.partLabel(),
                input.franchiseId(), input.franchiseOrder());
        return mvc.perform(put(TITLES + "/{id}", title).header("Authorization", admin)
                .contentType("application/json").content(json(new CatalogInputs(jdbc).bind(replacement, title))));
    }

    private void archiveTitle(UUID title) throws Exception {
        mvc.perform(delete(TITLES + "/{id}", title).header("Authorization", admin)
                        .param("expectedVersion", new CatalogInputs(jdbc).version(title)))
                .andExpect(status().isNoContent());
    }

    private UUID episode(UUID title, String name, String state) throws Exception {
        var version = episodeService.list(title, 0, 1, null).orderVersion();
        UUID id = id(body(mvc.perform(post(TITLES + SERIES, title).header("Authorization", admin)
                .contentType("application/json")
                .content(json(Map.of("name", name, "status", "DRAFT", "expectedOrderVersion", version))))
                .andExpect(status().isCreated())));
        // Legacy private parents can already contain PUBLISHED children. Only the isolated fixture seeds that state.
        if (!state.equals("DRAFT")) jdbc.update("update episodes set status=? where id=?", state, id);
        return id;
    }

    private ResultActions publish(UUID title, UUID episode) throws Exception {
        String path = TITLES + "/" + title;
        String scope = episode == null ? "TITLE" : "EPISODE";
        var request = get(path + "/publication").param("scope", scope).header("Authorization", admin);
        if (episode != null) request.param("episodeId", episode.toString());
        var plan = body(mvc.perform(request).andExpect(status().isOk()));
        var confirmation = mapper.createObjectNode().put("scope", scope).put("expectedStatus", "DRAFT")
                .put("expectedTitleVersion", plan.get("titleVersion").asString())
                .put("expectedOrderVersion", plan.get("orderVersion").asString())
                .put("publicationSnapshot", plan.get("publicationSnapshot").asString());
        if (episode != null || "MOVIE".equals(plan.get("type").asString())) {
            var row = plan.get("episodes").get(0).asObject();
            for (String name : List.of("reviewStatus", "mode", "eligible", "reasons")) row.remove(name);
            confirmation.set("episode", row);
        }
        return mvc.perform(post(path + "/publish").header("Authorization", admin)
                .contentType("application/json").content(json(confirmation)));
    }

    private void convert(UUID title) {
        try {
            var child = episodeService.list(title, 0, 1, null).items().getFirst();
            var input = Map.of("confirmed", true, "expectedTitleVersion", new CatalogInputs(jdbc).version(title),
                    "expectedOrderVersion", episodeService.list(title, 0, 1, null).orderVersion(),
                    "episodeId", child.id(), "expectedEpisodeVersion", child.version(), "expectedEpisodeStatus", child.status());
            mvc.perform(post(TITLES + "/{id}/convert-to-movie", title).header("Authorization", admin)
                    .contentType("application/json").content(json(input))).andExpect(status().isNoContent());
        } catch (Exception error) {
            throw new AssertionError(error);
        }
    }

    private List<UUID> searchIds(String query) throws Exception {
        var result = body(mvc.perform(post("/api/v1/search").header("Authorization", viewer)
                        .contentType("application/json").content(json(Map.of("q", query))))
                .andExpect(status().isOk()));
        List<UUID> ids = new ArrayList<>();
        result.path("items").forEach(hit -> ids.add(id(hit.path("title"))));
        return ids;
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder suggest(
            String query, String bearer) {
        return post("/api/v1/search/suggestions").header("Authorization", bearer)
                .contentType("application/json").content(json(Map.of("q", query)));
    }

    private JsonNode body(ResultActions actions) throws Exception {
        return mapper.readTree(actions.andReturn().getResponse().getContentAsByteArray());
    }

    private String json(Object value) {
        return mapper.writeValueAsString(value);
    }

    private static UUID id(JsonNode body) {
        return UUID.fromString(body.path("id").asString());
    }

    private static void raceForOneCommit(String code, Runnable first, Runnable second) throws Exception {
        var conflicts = new AtomicInteger();
        race(() -> recordConflict(first, code, conflicts), () -> recordConflict(second, code, conflicts));
        assertThat(conflicts.get()).isOne();
    }

    private static void recordConflict(Runnable write, String expected, AtomicInteger conflicts) {
        try {
            write.run();
        } catch (ApiException conflict) {
            assertThat(conflict.getCode()).isEqualTo(expected);
            conflicts.incrementAndGet();
        }
    }

    private static void race(Runnable first, Runnable second) throws Exception {
        var start = new CyclicBarrier(2);
        try (var tasks = Executors.newVirtualThreadPerTaskExecutor()) {
            var left = tasks.submit(() -> {
                start.await(10, TimeUnit.SECONDS);
                first.run();
                return null;
            });
            var right = tasks.submit(() -> {
                start.await(10, TimeUnit.SECONDS);
                second.run();
                return null;
            });
            left.get(15, TimeUnit.SECONDS);
            right.get(15, TimeUnit.SECONDS);
        }
    }
}
