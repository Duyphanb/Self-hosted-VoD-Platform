package com.vodplatform.common;

import static org.assertj.core.api.Assertions.*;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.MovieVisibilityRule;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.library.LibraryPages;
import com.vodplatform.library.LibraryPages.LibrarySort;
import com.vodplatform.library.LibraryPages.LibraryView;
import com.vodplatform.progress.dto.ProgressRequest;
import com.vodplatform.progress.persistence.ProgressActionWrites;
import com.vodplatform.progress.persistence.WatchHistoryWriter;
import com.vodplatform.progress.service.ProgressReader;
import com.vodplatform.progress.service.ProgressService;
import com.vodplatform.progress.service.WatchHistoryPages;
import jakarta.persistence.EntityManagerFactory;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.atomic.AtomicInteger;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.*;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.test.context.bean.override.mockito.*;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.*;
import tools.jackson.databind.ObjectMapper;

/** Committed isolated fixtures, real PostgreSQL upserts and separate HTTP request transactions. */
@SpringBootTest(properties={"auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@AutoConfigureMockMvc(print=MockMvcPrint.NONE)
class ProgressApiIntegrationTests implements PostgresTestDatabase {
    private static final Instant T0=Instant.parse("2026-11-01T00:00:00.123456789Z");
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @RegisterExtension
    final BearerSessionFixture bearerSessions = new BearerSessionFixture();
    @Autowired ObjectMapper mapper;
    @Autowired MovieRepository movies;
    @Autowired ProgressService service;
    @Autowired LibraryPages libraryPages;
    @Autowired WatchHistoryPages historyPages;
    @Autowired EntityManagerFactory entityManagerFactory;
    @MockitoSpyBean JdbcClient jdbcClient;
    @MockitoBean Clock clock;
    @MockitoSpyBean WatchHistoryWriter history;
    @MockitoSpyBean ProgressActionWrites actions;
    @MockitoSpyBean ProgressReader progressReader;
    private final AtomicReference<Instant> now=new AtomicReference<>(T0);
    private final ThreadLocal<Instant> threadTime=new ThreadLocal<>();
    private final List<UUID> movieIds=new ArrayList<>(), userIds=new ArrayList<>();
    private UUID user, movie, asset;
    private String token;

    @BeforeEach void fixtures() {
        when(clock.instant()).thenAnswer(call -> threadTime.get()==null ? now.get() : threadTime.get());
        user = user();
        movie = movie();
        asset = asset(movie, "READY", 100, 0);
        token = token(user, "ROLE_USER");
    }
    @AfterEach void cleanup() {
        jdbc.update("delete from vietsub_history where reviewer=?", user);
        for (UUID id : userIds) DatabaseFixtures.removeUser(jdbc, id);
        for (UUID id : movieIds) EpisodeFixtures.removeTitle(jdbc, id);
    }

    @Test void exactEmptyAndSavedResponsesUseAssetDurationAndMicroseconds() throws Exception {
        mvc.perform(get(path(movie)).header("Authorization",token)).andExpect(status().isOk())
            .andExpect(content().json("""
                {"episodeId":"%s","currentSeconds":0,"durationSeconds":null,"finished":false,"lastPlayedAt":null}
                """.formatted(movie),JsonCompareMode.STRICT));
        var saved=save(movie,asset,40,false,token);
        saved.andExpect(status().isOk()).andExpect(content().json("""
                {"episodeId":"%s","currentSeconds":40,"durationSeconds":100,"finished":false,
                 "lastPlayedAt":"2026-11-01T00:00:00.123456Z"}
                """.formatted(movie),JsonCompareMode.STRICT));
        assertThat(progress(user,movie).get("duration_seconds")).isEqualTo(100);
        assertThat(time(progress(user,movie),"last_played_at")).isEqualTo(T0.truncatedTo(ChronoUnit.MICROS));
        assertThat(jdbc.queryForObject("select count(*) from watch_history where user_id=? and episode_id=?",Integer.class,user,movie)).isEqualTo(1);
    }

    @Test void validationAndAuthenticationPrecedeWrites() throws Exception {
        for(String body:List.of("{}", "{\"videoAssetId\":\""+asset+"\",\"finished\":false}",
            "{\"videoAssetId\":\""+asset+"\",\"currentSeconds\":1}",
            "{\"currentSeconds\":1,\"finished\":false}",
            "{\"videoAssetId\":\""+asset+"\",\"currentSeconds\":-1,\"finished\":false}")) {
            mvc.perform(put(path(movie)).header("Authorization",token).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        mvc.perform(put(path(movie)).header("Authorization",token).contentType(MediaType.APPLICATION_JSON)
            .content("{\"videoAssetId\":\"1-1-1-1-1\",\"currentSeconds\":1,\"finished\":false}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        for(String id:List.of("not-a-uuid","1-1-1-1-1")) {
            mvc.perform(get(path(id)).header("Authorization",token)).andExpect(status().isBadRequest());
            mvc.perform(put(path(id)).header("Authorization",token).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset,1,false))).andExpect(status().isBadRequest());
        }
        for(String auth:List.of("", "Bearer invalid")) {
            mvc.perform(get(path(movie)).header("Authorization",auth)).andExpect(status().isUnauthorized());
            mvc.perform(put(path(movie)).header("Authorization",auth).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset,1,false))).andExpect(status().isUnauthorized());
        }
        assertThat(progressCount()).isZero();
        assertThat(historyCount()).isZero();
    }

    @ParameterizedTest @ValueSource(strings={"ROLE_USER","ROLE_ADMIN"})
    void visibilityIsSharedForReadsAndWrites(String role) throws Exception {
        var f = new MovieVisibilityRule.Fixtures(title("DRAFT"), title("DRAFT"), title("ARCHIVED"), UUID.randomUUID());
        toPublish.add(EpisodeFixtures.episode(jdbc, f.published()));
        UUID visibleAsset=asset(f.published(),"READY",100,0);
        for(UUID hidden:f.hidden()) {
            asset(hidden,"READY",100,0);
            DatabaseFixtures.insertProgress(jdbc, user, EpisodeFixtures.episode(jdbc, hidden), 20, null, false,
                    Timestamp.from(T0), Timestamp.from(T0));
        }
        String auth=token(user,role);
        var before=jdbc.queryForList("select * from playback_progress where user_id=? order by episode_id",user);
        MovieVisibilityRule.assertHiddenEpisodeLikeMissing(f,id -> mvc.perform(get(path(id)).header("Authorization",auth)));
        MovieVisibilityRule.assertHiddenEpisodeLikeMissing(f,id -> save(id,visibleAsset,30,false,auth));
        assertThat(jdbc.queryForList("select * from playback_progress where user_id=? order by episode_id",user)).isEqualTo(before);
        assertThat(historyCount()).isZero();
        mvc.perform(get(path(f.published())).header("Authorization",auth)).andExpect(status().isOk());
        save(f.published(),visibleAsset,30,false,auth).andExpect(status().isOk());
    }

    @Test void nonCurrentAndNotReadyNeverWriteEitherTable() throws Exception {
        save(movie,asset,20,false,token).andExpect(status().isOk());
        var before = progress(user, movie);
        var historyBefore = history(user, movie);
        asset(movie,"READY",200,1);
        for(UUID wrong:List.of(asset,UUID.randomUUID())) save(movie,wrong,90,true,token)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VIDEO_ASSET_NOT_CURRENT"));
        assertThat(progress(user, movie)).isEqualTo(before);
        assertThat(history(user, movie)).isEqualTo(historyBefore);
        UUID empty=movie();
        asset(empty,"READY",100,0);
        DatabaseFixtures.removeAssets(jdbc, empty);
        for(String state:List.of("NONE","QUEUED","FAILED")) {
            if(!state.equals("NONE")) asset(empty,state,null,0);
            save(empty,UUID.randomUUID(),1,false,token).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VIDEO_NOT_READY"));
            mvc.perform(get(path(empty)).header("Authorization",token)).andExpect(status().isOk());
        }
        assertThat(progressCount()).isEqualTo(1);
        assertThat(historyCount()).isEqualTo(1);
    }

    @Test void completionHistoryAndOlderWriteAreForwardOnly() throws Exception {
        save(movie,asset,89,false,token).andExpect(jsonPath("$.finished").value(false));
        var first = history(user, movie);
        assertThat(first.get("completed_at")).isNull();
        now.set(T0.plusSeconds(1));
        save(movie, asset, 90, false, token).andExpect(jsonPath("$.finished").value(true));
        var completed=history(user,movie).get("completed_at");
        now.set(T0.plusSeconds(2));
        save(movie, asset, 20, false, token).andExpect(jsonPath("$.finished").value(false));
        now.set(T0.plusSeconds(3));
        save(movie, asset, 1, true, token).andExpect(jsonPath("$.currentSeconds").value(100));
        assertThat(history(user,movie).get("completed_at")).isEqualTo(completed);
        assertThat(history(user,movie).get("started_at")).isEqualTo(first.get("started_at"));
        assertThat(time(history(user,movie),"last_watched_at"))
            .isEqualTo(T0.plusSeconds(3).truncatedTo(ChronoUnit.MICROS));
        var progressBefore = progress(user, movie);
        var historyBefore = history(user, movie);
        now.set(T0);
        save(movie, asset, 2, false, token).andExpect(jsonPath("$.currentSeconds").value(100));
        assertThat(progress(user, movie)).isEqualTo(progressBefore);
        assertThat(history(user, movie)).isEqualTo(historyBefore);
        now.set(T0.plusSeconds(4));
        save(movie, asset, 999, false, token).andExpect(jsonPath("$.currentSeconds").value(100));
    }

    @Test void unknownDurationsAndShorterReplacementNormalizeEveryResponse() throws Exception {
        for(Integer d:Arrays.asList(null,-1)) {
            jdbc.update("update video_assets set duration_seconds=? where id=?",d,asset);
            save(movie,asset,500,false,token).andExpect(jsonPath("$.durationSeconds").isEmpty())
                .andExpect(jsonPath("$.currentSeconds").value(500)).andExpect(jsonPath("$.finished").value(false));
            now.set(now.get().plusSeconds(1));
            save(movie,asset,500,true,token).andExpect(jsonPath("$.currentSeconds").value(500));
        }
        asset=asset(movie,"READY",50,1);
        mvc.perform(get(path(movie)).header("Authorization",token)).andExpect(jsonPath("$.currentSeconds").value(50))
            .andExpect(jsonPath("$.durationSeconds").value(50));
        var putResult=mvc.perform(put(path(movie)).header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON).content(body(asset,999,false)
                        .replace("\"activationGeneration\":\"1\"", "\"activationGeneration\":\"2\"")))
                .andExpect(status().isOk()).andReturn();
        var getResult=mvc.perform(get(path(movie)).header("Authorization",token)).andReturn();
        assertThat(mapper.readTree(putResult.getResponse().getContentAsString()))
                .isEqualTo(mapper.readTree(getResult.getResponse().getContentAsString()));
        DatabaseFixtures.removeAssets(jdbc,movie);
        mvc.perform(get(path(movie)).header("Authorization",token)).andExpect(jsonPath("$.currentSeconds").value(50));
    }

    @Test void ownershipIsPerUserAndHistoryFailureRollsBackProgress() throws Exception {
        UUID other = user();
        String auth = token(other, "ROLE_USER");
        save(movie,asset,20,false,token).andExpect(status().isOk());
        save(movie,asset,60,false,auth).andExpect(status().isOk());
        mvc.perform(get(path(movie)).header("Authorization",token)).andExpect(jsonPath("$.currentSeconds").value(20));
        mvc.perform(get(path(movie)).header("Authorization",auth)).andExpect(jsonPath("$.currentSeconds").value(60));
        var progressBefore = progress(user, movie);
        var historyBefore = history(user, movie);
        var otherProgressBefore = progress(other, movie);
        var otherHistoryBefore = history(other, movie);
        doThrow(new DataIntegrityViolationException("injected history failure")).when(history).record(any(),any(),anyBoolean(),any());
        now.set(T0.plusSeconds(10));
        assertThatThrownBy(() -> service.save(user,movie,new ProgressRequest(asset, 99, null, false, 0L, "1")))
            .isInstanceOf(DataIntegrityViolationException.class);
        assertThat(progress(user, movie)).isEqualTo(progressBefore);
        assertThat(history(user, movie)).isEqualTo(historyBefore);
        assertThat(progress(other, movie)).isEqualTo(otherProgressBefore);
        assertThat(history(other, movie)).isEqualTo(otherHistoryBefore);
    }

    @Test
    void clientDurationIsNullableIgnoredAndValidatedWithoutWrites() throws Exception {
        for (String duration : List.of("", ",\"durationSeconds\":null", ",\"durationSeconds\":999")) {
            mvc.perform(put(path(movie)).header("Authorization",token).contentType(MediaType.APPLICATION_JSON)
                    .content("{\"videoAssetId\":\"" + asset + "\",\"currentSeconds\":40,\"finished\":false,\"activationGeneration\":\"1\",\"progressGeneration\":0" + duration + "}"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.durationSeconds").value(100));
        }
        var progressBefore = progress(user,movie);
        var historyBefore = history(user,movie);
        now.set(T0.plusSeconds(10));
        mvc.perform(put(path(movie)).header("Authorization",token).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset,95,true).replace("\"durationSeconds\":999", "\"durationSeconds\":-1")))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        assertThat(progress(user,movie)).isEqualTo(progressBefore);
        assertThat(history(user,movie)).isEqualTo(historyBefore);
        assertThat(progressCount()).isEqualTo(1);
        assertThat(historyCount()).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"null", "-1", "\"0\"", "0.0", "0e0", "9223372036854775808"})
    void progressGenerationMustBeANonNegativeJsonInteger(String invalid) throws Exception {
        mvc.perform(put(path(movie)).header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset, 20, false).replace("\"progressGeneration\":0", "\"progressGeneration\":" + invalid)))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        assertThat(progressCount()).isZero();
        assertThat(historyCount()).isZero();
    }

    @ParameterizedTest(name = "existing={0}, holderLater={1}")
    @CsvSource({"false,true", "false,false", "true,true", "true,false"})
    void contendingHttpWritesSerializeAndRejectOlderWaiter(boolean existing, boolean holderLater) throws Exception {
        if (existing) save(movie,asset,20,false,token).andExpect(status().isOk());
        Object originalHistoryId = existing ? history(user,movie).get("id") : null;
        Instant holderTime = T0.plusSeconds(holderLater ? 2 : 1).truncatedTo(ChronoUnit.MICROS);
        Instant waiterTime = T0.plusSeconds(holderLater ? 1 : 2).truncatedTo(ChronoUnit.MICROS);
        var holderEntered = new CountDownLatch(1);
        var releaseHolder = new CountDownLatch(1);
        var holderThread = new AtomicReference<Thread>();
        var holderPid = new AtomicInteger();
        doAnswer(call -> {
            if (Thread.currentThread() == holderThread.get()) {
                holderPid.set(jdbc.queryForObject("select pg_backend_pid()", Integer.class));
                holderEntered.countDown();
                if (!releaseHolder.await(20,TimeUnit.SECONDS)) throw new IllegalStateException("Holder release timed out");
            }
            return call.callRealMethod();
        }).when(history).record(any(),any(),anyBoolean(),any());

        var pool = Executors.newFixedThreadPool(2);
        try {
            Future<MvcResult> holder = pool.submit(() -> {
                holderThread.set(Thread.currentThread());
                return timedSave(holderTime,95);
            });
            assertThat(holderEntered.await(10,TimeUnit.SECONDS)).as("holder reached history inside its open transaction").isTrue();
            Future<MvcResult> waiter = pool.submit(() -> timedSave(waiterTime,40));
            String waitingQuery = existing ? "%INSERT INTO playback_progress%" : "%INSERT INTO progress_generations%";
            awaitLockWait(holderPid.get(), waitingQuery);
            releaseHolder.countDown();

            var holderBody = mapper.readTree(holder.get(20,TimeUnit.SECONDS).getResponse().getContentAsString());
            var waiterBody = mapper.readTree(waiter.get(20,TimeUnit.SECONDS).getResponse().getContentAsString());
            assertThat(holderBody).isEqualTo(mapper.readTree(progressJson(95,true,holderTime)));
            int finalPosition = holderLater ? 95 : 40;
            Instant finalTime = T0.plusSeconds(2).truncatedTo(ChronoUnit.MICROS);
            assertThat(waiterBody).isEqualTo(mapper.readTree(progressJson(finalPosition,holderLater,finalTime)));

            Instant created = existing ? T0.truncatedTo(ChronoUnit.MICROS) : holderTime;
            assertThat(progress(user,movie)).containsExactlyInAnyOrderEntriesOf(Map.of(
                    "user_id",user, "episode_id",movie, "current_seconds",finalPosition, "duration_seconds",100,
                    "finished",holderLater, "last_played_at",Timestamp.from(finalTime),
                    "created_at",Timestamp.from(created), "updated_at",Timestamp.from(finalTime),
                    "timeline_id",jdbc.queryForObject("select timeline_id from video_assets where id=?", UUID.class, asset)));
            var historyRow = history(user,movie);
            assertThat(historyRow.get("id")).isInstanceOf(UUID.class);
            if (existing) assertThat(historyRow.get("id")).isEqualTo(originalHistoryId);
            assertThat(historyRow).containsExactlyInAnyOrderEntriesOf(Map.of(
                    "id",historyRow.get("id"), "user_id",user, "episode_id",movie,
                    "started_at",Timestamp.from(created), "last_watched_at",Timestamp.from(finalTime),
                    "completed_at",Timestamp.from(holderTime)));
            verify(history,times((existing ? 1 : 0) + (holderLater ? 1 : 2))).record(any(),any(),anyBoolean(),any());
            if (holderLater) verify(history,never()).record(user,movie,false,waiterTime);
            assertThat(progressCount()).isEqualTo(1);
            assertThat(historyCount()).isEqualTo(1);
        } finally {
            releaseHolder.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10,TimeUnit.SECONDS)).as("request threads terminated").isTrue();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"episode", "title", "all", "restart", "unwatched"})
    void aDelayedEndedSaveCannotUndoAnExplicitAction(String action) throws Exception {
        UUID title = movieIds.getFirst();
        UUID other = user();
        String otherToken = token(other, "ROLE_USER");
        save(movie, asset, 50, false, otherToken).andExpect(status().isOk());
        var otherProgress = progress(other, movie);
        var otherHistory = history(other, movie);
        save(movie, asset, 100, true, token).andExpect(status().isOk());
        now.set(T0.plusSeconds(1));

        var request = switch (action) {
            case "episode" -> delete("/api/v1/me/history/episodes/{id}", movie);
            case "title" -> delete("/api/v1/me/history/titles/{id}", title);
            case "all" -> delete("/api/v1/me/history").param("scope", "ALL");
            case "restart" -> delete("/api/v1/titles/{id}/progress", title);
            case "unwatched" -> delete("/api/v1/episodes/{id}/watched", movie);
            default -> throw new AssertionError(action);
        };
        mvc.perform(request.header("Authorization", token)).andExpect(status().isNoContent())
                .andExpect(header().string("Cache-Control", containsString("no-store")));
        now.set(T0.plusSeconds(2));
        save(movie, asset, 100, true, token).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROGRESS_SUPERSEDED"));
        assertThat(progressCount()).isZero();
        switch (action) {
            case "restart" -> assertThat(history(user, movie).get("completed_at")).isNotNull();
            case "unwatched" -> assertThat(history(user, movie).get("completed_at")).isNull();
            default -> assertThat(historyCount()).isZero();
        }

        mvc.perform(put(path(movie)).header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset, 40, false, 1))).andExpect(status().isOk());
        assertThat(progress(user, movie)).containsEntry("current_seconds", 40);
        if ("unwatched".equals(action)) {
            assertThat(history(user, movie).get("completed_at")).isNull();
            now.set(T0.plusSeconds(3));
            saveWithGeneration(movie, asset, 100, true, 1, token).andExpect(status().isOk());
            assertThat(time(history(user, movie), "completed_at"))
                    .isEqualTo(T0.plusSeconds(3).truncatedTo(ChronoUnit.MICROS));
        }
        assertThat(progress(other, movie)).isEqualTo(otherProgress);
        assertThat(history(other, movie)).isEqualTo(otherHistory);
    }

    @Test
    void historyDeletionWaitsForAnInFlightSaveThenRemovesItsRows() throws Exception {
        var reached = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var holderPid = new AtomicInteger();
        doAnswer(call -> {
            holderPid.set(jdbc.queryForObject("select pg_backend_pid()", Integer.class));
            reached.countDown();
            assertThat(release.await(20, TimeUnit.SECONDS)).isTrue();
            return call.callRealMethod();
        }).when(history).record(eq(user), eq(movie), anyBoolean(), any());

        var pool = Executors.newFixedThreadPool(2);
        try {
            var inFlight = pool.submit(() -> save(movie, asset, 95, false, token).andExpect(status().isOk()));
            assertThat(reached.await(10, TimeUnit.SECONDS)).isTrue();
            var deletion = pool.submit(() -> mvc.perform(delete("/api/v1/me/history/episodes/{id}", movie)
                    .header("Authorization", token)).andExpect(status().isNoContent()));
            awaitLockWait(holderPid.get(), "%INSERT INTO progress_generations%");
            release.countDown();
            inFlight.get(20, TimeUnit.SECONDS);
            deletion.get(20, TimeUnit.SECONDS);
            assertThat(progressCount()).isZero();
            assertThat(historyCount()).isZero();
        } finally {
            release.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void delayedSaveWaitsForHistoryDeletionAndThenRejectsTheOldGeneration() throws Exception {
        save(movie, asset, 50, false, token).andExpect(status().isOk());
        var reached = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var holderPid = new AtomicInteger();
        doAnswer(call -> {
            holderPid.set(jdbc.queryForObject("select pg_backend_pid()", Integer.class));
            reached.countDown();
            assertThat(release.await(20, TimeUnit.SECONDS)).isTrue();
            return call.callRealMethod();
        }).when(actions).deleteEpisode(user, movie);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var deletion = pool.submit(() -> mvc.perform(delete("/api/v1/me/history/episodes/{id}", movie)
                    .header("Authorization", token)).andExpect(status().isNoContent()));
            assertThat(reached.await(10, TimeUnit.SECONDS)).isTrue();
            var delayed = pool.submit(() -> save(movie, asset, 100, true, token).andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("PROGRESS_SUPERSEDED")));
            awaitLockWait(holderPid.get(), "%progress_generations%");
            release.countDown();
            deletion.get(20, TimeUnit.SECONDS);
            delayed.get(20, TimeUnit.SECONDS);
            assertThat(progressCount()).isZero();
            assertThat(historyCount()).isZero();
        } finally {
            release.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void deletingEmptyHistoryLeavesGenerationAndAnotherViewerUnchanged() throws Exception {
        UUID other = user();
        String otherToken = token(other, "ROLE_USER");
        save(movie, asset, 50, false, otherToken).andExpect(status().isOk());
        mvc.perform(delete("/api/v1/me/history").header("Authorization", token))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        mvc.perform(delete("/api/v1/me/history").param("scope", "ALL").header("Authorization", token))
                .andExpect(status().isNoContent());
        save(movie, asset, 30, false, token).andExpect(status().isOk());
        assertThat(progress(other, movie)).containsEntry("current_seconds", 50);
        assertThat(history(other, movie)).containsEntry("completed_at", null);
    }

    @Test
    void planningUsesTheFirstAcceptedSaveAfterEntryEvenWhenHistoryAlreadyExists() throws Exception {
        UUID title = movieIds.getFirst();
        save(movie, asset, 40, false, token).andExpect(status().isOk());
        now.set(T0.plusSeconds(1));
        setStatus(title, "PLANNING", token).andExpect(jsonPath("$.status").value("PLANNING"));
        mvc.perform(get("/api/v1/episodes/{id}/playback", movie).header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.progressGeneration").value(1));
        var detail = get("/api/v1/titles/{id}", title).header("Authorization", token);
        mvc.perform(detail).andExpect(jsonPath("$.libraryStatus").value("PLANNING"));
        save(movie, asset, 35, false, token).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROGRESS_SUPERSEDED"));
        mvc.perform(detail).andExpect(jsonPath("$.libraryStatus").value("PLANNING"));

        now.set(T0.minusSeconds(1));
        saveWithGeneration(movie, asset, 20, false, 1, token).andExpect(status().isOk())
                .andExpect(jsonPath("$.currentSeconds").value(40));
        mvc.perform(detail).andExpect(jsonPath("$.libraryStatus").value("PLANNING"));

        now.set(T0.plusSeconds(2));
        mvc.perform(put(path(movie)).header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset, 100, true, 1))).andExpect(status().isOk());
        mvc.perform(detail).andExpect(jsonPath("$.libraryStatus").value("WATCHING"));
        mvc.perform(get("/api/v1/me/library").param("status", "PLANNING").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(0));
    }

    @Test
    void hidePreservesProgressAndHistoryAndNewPlaybackMakesTheTitleVisibleAgain() throws Exception {
        UUID title = movieIds.getFirst();
        UUID other = user();
        String otherToken = token(other, "ROLE_USER");
        save(movie, asset, 40, false, token).andExpect(status().isOk());
        save(movie, asset, 50, false, otherToken).andExpect(status().isOk());
        var before = progress(user, movie);
        var historyBefore = history(user, movie);
        now.set(T0.plusSeconds(1));

        var hide = put("/api/v1/me/continue-watching/{id}/hidden", title).header("Authorization", token);
        mvc.perform(hide).andExpect(status().isNoContent());
        mvc.perform(hide).andExpect(status().isNoContent());
        var continueWatching = "/api/v1/me/continue-watching";
        mvc.perform(get(continueWatching).header("Authorization", token)).andExpect(jsonPath("$.length()").value(0));
        mvc.perform(get(continueWatching).header("Authorization", otherToken))
                .andExpect(jsonPath("$[0].episode.id").value(movie.toString()));
        assertThat(progress(user, movie)).isEqualTo(before);
        assertThat(history(user, movie)).isEqualTo(historyBefore);

        now.set(T0.plusSeconds(2));
        mvc.perform(put(path(movie)).header("Authorization", token).contentType(MediaType.APPLICATION_JSON)
                .content(body(asset, 60, false, 1))).andExpect(status().isOk());
        mvc.perform(get(continueWatching).header("Authorization", token))
                .andExpect(jsonPath("$[0].episode.id").value(movie.toString()));
        assertThat(progress(other, movie)).containsEntry("current_seconds", 50);

        now.set(T0.plusSeconds(3));
        mvc.perform(hide).andExpect(status().isNoContent());
        mvc.perform(get(continueWatching).header("Authorization", token)).andExpect(jsonPath("$.length()").value(0));
        assertThat(generation(user)).isEqualTo(2);
        mvc.perform(hide).andExpect(status().isNoContent());
        assertThat(generation(user)).isEqualTo(2);
    }

    @Test
    void libraryAndHistoryPageTotalsFilterByOwnerBeforePagingAndReturnPrivateRatings() throws Exception {
        UUID title = movieIds.getFirst();
        UUID other = user();
        String otherToken = token(other, "ROLE_USER");
        jdbc.update("""
                INSERT INTO ratings (id, user_id, title_id, rating, created_at, updated_at)
                VALUES (?, ?, ?, 4, ?, ?)
                """, UUID.randomUUID(), user, title, Timestamp.from(T0), Timestamp.from(T0));
        setStatus(title, "PAUSED", token).andExpect(status().isOk());
        setStatus(title, "DROPPED", otherToken).andExpect(status().isOk());
        save(movie, asset, 100, true, token).andExpect(status().isOk());

        mvc.perform(get("/api/v1/me/library").param("view", "TRACKED").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("PAUSED"))
                .andExpect(jsonPath("$.items[0].userRating").value(4.0))
                .andExpect(jsonPath("$.items[0].watchedEpisodeCount").value(1));
        mvc.perform(get("/api/v1/me/library").header("Authorization", otherToken))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("DROPPED"))
                .andExpect(jsonPath("$.items[0].userRating").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[0].watchedEpisodeCount").value(0));
        mvc.perform(get("/api/v1/me/history").param("page", "1").param("size", "1").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(0))
                .andExpect(jsonPath("$.page.totalElements").value(1));
        mvc.perform(get("/api/v1/me/history").header("Authorization", otherToken))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(0));

        mvc.perform(delete("/api/v1/me/library/{id}", title).header("Authorization", token))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/v1/me/library").param("view", "TRACKED").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(0));
        mvc.perform(get("/api/v1/me/library").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(1));
        mvc.perform(get("/api/v1/me/library").header("Authorization", otherToken))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("DROPPED"));
    }

    @Test
    void markWatchedFencesOldSavesAndBringsBackAHiddenSeriesWithoutChangingItsStatus() throws Exception {
        UUID series = series();
        UUID first = seriesEpisode(series, 1);
        UUID next = seriesEpisode(series, 2);
        UUID firstAsset = asset(first, "READY", 100, 0);
        asset(next, "READY", 120, 0);
        UUID other = user();
        String otherToken = token(other, "ROLE_USER");
        save(first, firstAsset, 34, false, otherToken).andExpect(status().isOk());
        var otherProgress = progress(other, first);
        var otherHistory = history(other, first);

        save(first, firstAsset, 46, false, token).andExpect(status().isOk());
        now.set(T0.plusSeconds(1));
        setStatus(series, "PLANNING", token).andExpect(status().isOk());
        mvc.perform(put("/api/v1/me/continue-watching/{id}/hidden", series).header("Authorization", token))
                .andExpect(status().isNoContent());
        assertThat(generation(user)).isEqualTo(2);
        mvc.perform(get("/api/v1/me/continue-watching").header("Authorization", token))
                .andExpect(jsonPath("$.length()").value(0));

        now.set(T0.plusSeconds(2));
        markWatched(first).andExpect(status().isOk()).andExpect(content().json("""
                {"episodeId":"%s","currentSeconds":100,"durationSeconds":100,"finished":true,
                 "lastPlayedAt":"2026-11-01T00:00:02.123456Z"}
                """.formatted(first), JsonCompareMode.STRICT))
                .andExpect(header().string("Cache-Control", containsString("no-store")));
        assertThat(generation(user)).isEqualTo(3);
        var firstCompletion = time(history(user, first), "completed_at");
        assertThat(firstCompletion).isEqualTo(T0.plusSeconds(2).truncatedTo(ChronoUnit.MICROS));
        mvc.perform(get("/api/v1/me/history").header("Authorization", token))
                .andExpect(jsonPath("$.items[0].episode.id").value(first.toString()))
                .andExpect(jsonPath("$.items[0].completedAt").value(firstCompletion.toString()));
        mvc.perform(get("/api/v1/me/continue-watching").header("Authorization", token))
                .andExpect(jsonPath("$[0].kind").value("NEXT_EPISODE"))
                .andExpect(jsonPath("$[0].episode.id").value(next.toString()));
        assertLibraryStatus(series, "PLANNING");

        now.set(T0.plusSeconds(3));
        saveWithGeneration(first, firstAsset, 70, false, 2, token).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROGRESS_SUPERSEDED"));

        var finishedProgress = progress(user, first);
        var finishedHistory = history(user, first);
        DatabaseFixtures.removeRelease(jdbc, firstAsset);
        markWatched(first).andExpect(status().isOk()).andExpect(jsonPath("$.finished").value(true));
        assertThat(generation(user)).isEqualTo(3);
        assertThat(progress(user, first)).isEqualTo(finishedProgress);
        assertThat(history(user, first)).isEqualTo(finishedHistory);
        assertThat(generation(other)).isZero();
        assertThat(progress(other, first)).isEqualTo(otherProgress);
        assertThat(history(other, first)).isEqualTo(otherHistory);

        asset(first, "READY", 100, 0);
        mvc.perform(delete("/api/v1/titles/{id}/progress", series).header("Authorization", token))
                .andExpect(status().isNoContent());
        now.set(T0.plusSeconds(4));
        markWatched(first).andExpect(status().isOk());
        assertThat(time(history(user, first), "completed_at")).isEqualTo(firstCompletion);
        assertLibraryStatus(series, "PLANNING");
    }

    @Test
    void markWatchedWithoutACurrentAssetRefusesAnUnfinishedEpisodeWithoutWriting() throws Exception {
        save(movie, asset, 36, false, token).andExpect(status().isOk());
        var before = progress(user, movie);
        var historyBefore = history(user, movie);
        DatabaseFixtures.removeRelease(jdbc, asset);

        markWatched(movie).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VIDEO_NOT_READY"));

        assertThat(progress(user, movie)).isEqualTo(before);
        assertThat(history(user, movie)).isEqualTo(historyBefore);
        assertThat(generation(user)).isZero();
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 42})
    void markWatchedWithoutKnownDurationUsesTheStoredPositionOrZero(int position) throws Exception {
        jdbc.update("update video_assets set duration_seconds=null where id=?", asset);
        if (position > 0) save(movie, asset, position, false, token).andExpect(status().isOk());

        now.set(T0.plusSeconds(1));
        markWatched(movie).andExpect(status().isOk())
                .andExpect(jsonPath("$.currentSeconds").value(position))
                .andExpect(jsonPath("$.durationSeconds").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.finished").value(true));
        assertThat(generation(user)).isEqualTo(1);
        assertThat(history(user, movie).get("completed_at")).isNotNull();
    }

    @Test
    void markUnwatchedIsANoOpForAnEpisodeWithAnUnfinishedPositionAndNoCompletion() throws Exception {
        save(movie, asset, 42, false, token).andExpect(status().isOk());
        var before = progress(user, movie);
        var historyBefore = history(user, movie);

        now.set(T0.plusSeconds(1));
        mvc.perform(delete("/api/v1/episodes/{id}/watched", movie).header("Authorization", token))
                .andExpect(status().isNoContent());

        assertThat(progress(user, movie)).isEqualTo(before);
        assertThat(history(user, movie)).isEqualTo(historyBefore);
        assertThat(generation(user)).isZero();
    }

    @Test
    void watchedEpisodeCountExcludesAFinishedEpisodeWithoutACurrentAsset() throws Exception {
        save(movie, asset, 100, true, token).andExpect(status().isOk());
        mvc.perform(get("/api/v1/me/library").header("Authorization", token))
                .andExpect(jsonPath("$.items[0].watchedEpisodeCount").value(1));
        DatabaseFixtures.removeRelease(jdbc, asset);

        mvc.perform(get("/api/v1/me/library").header("Authorization", token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].watchedEpisodeCount").value(0))
                .andExpect(jsonPath("$.items[0].title.playableEpisodeCount").value(0));
        assertThat(progress(user, movie)).containsEntry("finished", true);
    }

    @Test
    void historyPagesUseDescendingEpisodeIdToBreakTimestampTies() throws Exception {
        UUID otherEpisode = movie();
        UUID otherAsset = asset(otherEpisode, "READY", 100, 0);
        save(movie, asset, 20, false, token).andExpect(status().isOk());
        save(otherEpisode, otherAsset, 30, false, token).andExpect(status().isOk());
        var expected = java.util.stream.Stream.of(movie, otherEpisode).map(UUID::toString)
                .sorted(Comparator.reverseOrder()).toList();

        for (int page = 0; page < expected.size(); page++) {
            mvc.perform(get("/api/v1/me/history").param("size", "1").param("page", Integer.toString(page))
                            .header("Authorization", token))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(1))
                    .andExpect(jsonPath("$.items[0].episode.id").value(expected.get(page)))
                    .andExpect(jsonPath("$.page.totalElements").value(2));
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"view", "sort", "status"})
    void libraryRejectsAnUnsupportedListParameter(String parameter) throws Exception {
        mvc.perform(get("/api/v1/me/library").param(parameter, "unsupported").header("Authorization", token))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value(parameter));
    }

    @Test
    void librarySortsByTitleNameWhenRequested() throws Exception {
        UUID zulu = movieIds.getFirst();
        asset(movie(),"READY",100,0);
        UUID alpha = movieIds.getLast();
        jdbc.update("update titles set title='Zulu' where id=?", zulu);
        jdbc.update("update titles set title='alpha' where id=?", alpha);

        setStatus(alpha, "PAUSED", token).andExpect(status().isOk());
        now.set(T0.plusSeconds(1));
        setStatus(zulu, "PAUSED", token).andExpect(status().isOk());
        mvc.perform(get("/api/v1/me/library").header("Authorization", token))
                .andExpect(jsonPath("$.items[0].title.id").value(zulu.toString()));
        mvc.perform(get("/api/v1/me/library").param("sort", "title").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].title.id").value(alpha.toString()))
                .andExpect(jsonPath("$.items[1].title.id").value(zulu.toString()));
    }

    @Test
    void concurrentAddsAndALaterRepeatKeepOneEntryAndOneGenerationBump() throws Exception {
        UUID title = movieIds.getFirst();
        var results = runTogether(List.of(
                () -> setStatus(title, "PLANNING", token).andExpect(status().isOk()).andReturn(),
                () -> setStatus(title, "PLANNING", token).andExpect(status().isOk()).andReturn()));
        var first = mapper.readTree(results.getFirst().getResponse().getContentAsString());
        assertThat(mapper.readTree(results.getLast().getResponse().getContentAsString())).isEqualTo(first);
        now.set(T0.plusSeconds(1));
        var repeat = setStatus(title, "PLANNING", token).andExpect(status().isOk()).andReturn();

        assertThat(mapper.readTree(repeat.getResponse().getContentAsString())).isEqualTo(first);
        assertThat(jdbc.queryForObject("select count(*) from library_entries where user_id=? and title_id=?",
                Integer.class, user, title)).isEqualTo(1);
        assertThat(generation(user)).isEqualTo(1);
    }

    @Test
    void parallelSavesOfDifferentEpisodesAndARestartFinishWithoutDeadlockOrRestoredProgress() throws Exception {
        UUID series = series();
        UUID first = seriesEpisode(series, 1);
        UUID second = seriesEpisode(series, 2);
        UUID firstAsset = asset(first, "READY", 100, 0);
        UUID secondAsset = asset(second, "READY", 100, 0);
        save(first, firstAsset, 30, false, token).andExpect(status().isOk());
        now.set(T0.plusSeconds(1));

        var results = runTogether(List.of(
                () -> saveWithGeneration(first, firstAsset, 40, false, 0, token).andReturn(),
                () -> saveWithGeneration(second, secondAsset, 50, false, 0, token).andReturn(),
                () -> mvc.perform(delete("/api/v1/titles/{id}/progress", series).header("Authorization", token))
                        .andExpect(status().isNoContent()).andReturn()));

        for (MvcResult save : results.subList(0, 2)) {
            int responseStatus = save.getResponse().getStatus();
            assertThat(responseStatus).isIn(200, 409);
            if (responseStatus == 409) {
                assertThat(mapper.readTree(save.getResponse().getContentAsString()).path("code").asString())
                        .isEqualTo("PROGRESS_SUPERSEDED");
            }
        }
        assertThat(progressCount()).isZero();
        assertThat(generation(user)).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"episode", "title", "all", "restart"})
    void repeatedActionLeavesAnotherPlayerInTheSameGeneration(String action) throws Exception {
        UUID title = movieIds.getFirst();
        UUID otherEpisode = movie();
        UUID otherAsset = asset(otherEpisode, "READY", 100, 0);
        save(movie, asset, 30, false, token).andExpect(status().isOk());
        setStatus(title, "PLANNING", token).andExpect(status().isOk());
        var request = switch (action) {
            case "episode" -> delete("/api/v1/me/history/episodes/{id}", movie);
            case "title" -> delete("/api/v1/me/history/titles/{id}", title);
            case "all" -> delete("/api/v1/me/history").param("scope", "ALL");
            case "restart" -> delete("/api/v1/titles/{id}/progress", title);
            default -> throw new AssertionError(action);
        };
        request.header("Authorization", token);
        mvc.perform(request).andExpect(status().isNoContent());
        assertThat(generation(user)).isEqualTo(2);
        mvc.perform(get("/api/v1/episodes/{id}/playback", otherEpisode).header("Authorization", token))
                .andExpect(jsonPath("$.progressGeneration").value(2));
        mvc.perform(request).andExpect(status().isNoContent());

        assertThat(generation(user)).isEqualTo(2);
        assertLibraryStatus(title, "PLANNING");
        now.set(T0.plusSeconds(1));
        saveWithGeneration(otherEpisode, otherAsset, 35, false, 2, token).andExpect(status().isOk());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void firstAcceptedSavePromotesPlanningWithoutHistory(boolean migratedEntry) throws Exception {
        UUID title = movieIds.getFirst();
        if (migratedEntry) {
            // V12's populated upgrade rehearsal proves that this is the copied watchlist state.
            jdbc.update("""
                    insert into library_entries (user_id, title_id, status, created_at, updated_at)
                    values (?, ?, 'PLANNING', ?, ?)
                    """, user, title, Timestamp.from(T0), Timestamp.from(T0));
        } else {
            setStatus(title, "PLANNING", token).andExpect(status().isOk());
        }
        assertThat(historyCount()).isZero();
        var playback = mvc.perform(get("/api/v1/episodes/{id}/playback", movie).header("Authorization", token))
                .andExpect(status().isOk()).andReturn();
        long generation = mapper.readTree(playback.getResponse().getContentAsString())
                .path("progressGeneration").asLong();
        assertLibraryStatus(title, "PLANNING");
        assertThat(historyCount()).isZero();

        now.set(T0.plusSeconds(1));
        saveWithGeneration(movie, asset, 100, true, generation, token).andExpect(status().isOk());
        assertLibraryStatus(title, "WATCHING");
    }

    @ParameterizedTest
    @ValueSource(strings = {"WATCHING", "COMPLETED", "PAUSED", "DROPPED", "REWATCHING"})
    void acceptedSavesNeverChangeOtherLibraryStatuses(String explicitStatus) throws Exception {
        UUID title = movieIds.getFirst();
        setStatus(title, explicitStatus, token).andExpect(status().isOk());
        now.set(T0.plusSeconds(1));

        save(movie, asset, 100, true, token).andExpect(status().isOk());

        assertLibraryStatus(title, explicitStatus);
    }

    private List<MvcResult> runTogether(List<Callable<MvcResult>> requests) throws Exception {
        var ready = new CyclicBarrier(requests.size());
        var pool = Executors.newFixedThreadPool(requests.size());
        try {
            var futures = requests.stream().map(request -> pool.submit(() -> {
                ready.await(10, TimeUnit.SECONDS);
                return request.call();
            })).toList();
            var results = new ArrayList<MvcResult>();
            for (var future : futures) results.add(future.get(20, TimeUnit.SECONDS));
            return results;
        } finally {
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }



    @ParameterizedTest
    @ValueSource(strings = {"ROLE_USER", "ROLE_ADMIN"})
    void ratingWritesRequireVisibleTitles(String role) throws Exception {
        var fixture = new MovieVisibilityRule.Fixtures(movieIds.getFirst(), title("DRAFT"), title("ARCHIVED"),
                UUID.randomUUID());
        String auth = token(user, role);
        for (UUID id : List.of(fixture.draft(), fixture.archived(), UUID.randomUUID())) {
            String path = "/api/v1/titles/{id}/rating";
            for (var request : List.of(put(path, id).contentType(MediaType.APPLICATION_JSON).content("{\"rating\":8}"),
                    delete(path, id))) {
                mvc.perform(request.header("Authorization", auth)).andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
            }
        }
    }

    @Test
    void parallelRatingWritesKeepOneRowAndAnEmptyPageRetainsTotals() throws Exception {
        UUID title = movieIds.getFirst();
        mvc.perform(put("/api/v1/titles/{id}/rating", title).header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var holder = new AtomicReference<Thread>();
        var pid = new AtomicInteger();
        doAnswer(call -> {
            String sql = call.getArgument(0);
            if (Thread.currentThread() == holder.get() && sql.contains("updated_at AS rated_at FROM ratings")) {
                pid.set(jdbc.queryForObject("select pg_backend_pid()", Integer.class));
                entered.countDown();
                if (!release.await(20, TimeUnit.SECONDS)) throw new IllegalStateException("Timed out");
            }
            return call.callRealMethod();
        }).when(jdbcClient).sql(org.mockito.ArgumentMatchers.anyString());
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> {
                holder.set(Thread.currentThread());
                return rate(title, "1").andExpect(status().isOk());
            });
            assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
            var second = pool.submit(() -> rate(title, "10").andExpect(status().isOk()));
            awaitLockWait(pid.get(), "%INSERT INTO ratings%");
            release.countDown();
            first.get(20, TimeUnit.SECONDS).andExpect(jsonPath("$.rating").value(1.0));
            second.get(20, TimeUnit.SECONDS).andExpect(jsonPath("$.rating").value(10.0));
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        stats(token).andExpect(jsonPath("$.ratings.meanRating").value(10.0));
        mvc.perform(get("/api/v1/me/ratings?page=1&size=1").header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items").isEmpty())
                .andExpect(jsonPath("$.page.totalElements").value(1));
    }

    @Test
    void genreCountsUseDistinctVisibleTitlesAndFiveQueriesRegardlessOfVolume() throws Exception {
        UUID title = series();
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        try {
            for (UUID genre : List.of(a, b)) {
                jdbc.update("insert into genres(id,name,slug) values(?,?,?)", genre, "Genre " + genre, "g-" + genre);
                jdbc.update("insert into title_genres(title_id,genre_id) values(?,?)", title, genre);
            }
            for (int i = 1; i <= 2; i++) {
                UUID episode = seriesEpisode(title, i);
                asset(episode, "READY", 90, 0);
                markWatched(episode).andExpect(status().isOk());
            }
            clearInvocations(jdbcClient);
            stats(token).andExpect(jsonPath("$.topGenres.length()").value(2))
                    .andExpect(jsonPath("$.topGenres[0].titleCount").value(1))
                    .andExpect(jsonPath("$.topGenres[1].titleCount").value(1));
            assertThat(mockingDetails(jdbcClient).getInvocations().stream()
                    .filter(invocation -> invocation.getMethod().getName().equals("sql"))).hasSize(5);
            stats(token(user(), "ROLE_USER")).andExpect(jsonPath("$.completedEpisodeCount").value(0));
            jdbc.update("update titles set status='ARCHIVED' where id=?", title);
            stats(token).andExpect(jsonPath("$.topGenres").isEmpty())
                    .andExpect(jsonPath("$.completedEpisodeCount").value(0));
        } finally {
            jdbc.update("delete from title_genres where title_id=?", title);
            jdbc.update("delete from genres where id in (?,?)", a, b);
        }
    }

    private ResultActions rate(UUID title, String value) throws Exception {
        return mvc.perform(put("/api/v1/titles/{id}/rating", title).header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"rating\":" + value + "}"));
    }

    private ResultActions stats(String auth) throws Exception {
        return mvc.perform(get("/api/v1/me/stats").header("Authorization", auth))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", containsString("no-store")));
    }

    @Test
    void exactNumericTokenIsValidatedBeforePostgresCanRound() throws Exception {
        UUID title = movieIds.getFirst();
        var first = rate(title, "8.7").andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", containsString("no-store")))
                .andReturn().getResponse().getContentAsString();
        assertThat(first).contains("\"rating\":8.7");
        now.set(T0.plusSeconds(3));
        for (String invalid : List.of("null", "0.9", "10.1", "8.55", "8.01", "9.95", "8.70000000000000001",
                "1e2147483647", "1e-2147483647")) {
            rate(title, invalid).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        for (String invalid : List.of("\"8.7\"", "true", "[]", "{}", "1e2147483648")) {
            var response = rate(title, invalid).andExpect(status().isBadRequest()).andReturn().getResponse();
            assertThat(response.getContentAsString()).as("invalid token %s", invalid).contains("MALFORMED_REQUEST");
        }
        assertThat(rate(title, "8.70").andReturn().getResponse().getContentAsString()).isEqualTo(first);
        for (String valid : List.of("1", "8", "8.0", "1e1")) {
            rate(title, valid).andExpect(status().isOk()).andExpect(jsonPath("$.rating").value(Double.valueOf(valid)));
        }
        mvc.perform(get("/api/v1/titles/{id}", title).header("Authorization", token))
                .andExpect(jsonPath("$.userRating").value(10.0)).andExpect(jsonPath("$.averageRating").doesNotHaveJsonPath());
        assertThat(generation(user)).isZero();
        assertThat(progressCount()).isZero();
        stats(token).andExpect(jsonPath("$.ratings.distribution[9].count").value(1));
        stats(token(user(), "ROLE_ADMIN")).andExpect(jsonPath("$.ratings.ratedTitleCount").value(0))
                .andExpect(jsonPath("$.ratings.meanRating").isEmpty());
    }

    @Test
    void ratingsOrderBeforePagingAndLeaveUnratedLast() throws Exception {
        UUID first = movieIds.getFirst();
        UUID second = series();
        UUID third = series();
        for (UUID title : movieIds) setStatus(title, "PLANNING", token).andExpect(status().isOk());
        rate(first, "8.9").andExpect(status().isOk());
        now.set(T0.plusSeconds(1));
        rate(second, "8.0").andExpect(status().isOk());
        for (String sort : List.of("recent", "rating_asc", "rating_desc")) {
            mvc.perform(get("/api/v1/me/ratings").param("sort", sort).param("size", "1").header("Authorization", token))
                    .andExpect(status().isOk()).andExpect(header().string("Cache-Control", containsString("no-store")))
                    .andExpect(jsonPath("$.items[0].rating").value(sort.equals("rating_desc") ? 8.9 : 8.0));
        }
        for (int i = 0; i < 3; i++) {
            mvc.perform(get("/api/v1/me/library?sort=rating_desc&size=1&page=" + i).header("Authorization", token))
                    .andExpect(jsonPath("$.items[0].title.id").value(List.of(first, second, third).get(i).toString()));
        }
        stats(token).andExpect(jsonPath("$.ratings.meanRating").value(8.5))
                .andExpect(jsonPath("$.ratings.distribution[7].count").value(2));
        jdbc.update("update titles set status='ARCHIVED' where id=?", first);
        stats(token).andExpect(jsonPath("$.ratings.ratedTitleCount").value(1));
        rate(first, "1").andExpect(status().isNotFound());
        jdbc.update("update titles set status='PUBLISHED' where id=?", first);
        for (int i = 0; i < 2; i++) {
            mvc.perform(delete("/api/v1/titles/{id}/rating", second).header("Authorization", token))
                    .andExpect(status().isNoContent()).andExpect(header().string("Cache-Control", containsString("no-store")));
        }
        stats(token).andExpect(jsonPath("$.ratings.meanRating").value(8.9));
    }

    @Test
    void ratingsBreakTiesByTitleIdAcrossPages() throws Exception {
        // PostgreSQL orders UUIDs by unsigned bytes. Java UUID.compareTo uses signed longs.
        var ids = List.of(movieIds.getFirst(), series(), series(), series()).stream()
                .sorted(Comparator.comparing(UUID::toString)).toList();
        UUID firstId = ids.get(0);
        UUID secondId = ids.get(1);
        UUID thirdId = ids.get(2);
        UUID fourthId = ids.get(3);
        // All four ratings share the same clock instant. Insert the tied scores out of ID order.
        rate(thirdId, "8.7").andExpect(status().isOk());
        rate(firstId, "8.7").andExpect(status().isOk());
        rate(fourthId, "8.7").andExpect(status().isOk());
        rate(secondId, "9.1").andExpect(status().isOk());

        assertRatingPages("recent", List.of(fourthId, thirdId, secondId, firstId));
        assertRatingPages("rating_desc", List.of(secondId, fourthId, thirdId, firstId));
        assertRatingPages("rating_asc", List.of(firstId, thirdId, fourthId, secondId));

        // The library uses a separate query and also returns tracked titles without ratings.
        var libraryOrder = List.of(fourthId, thirdId, firstId, series());
        for (UUID title : libraryOrder) {
            setStatus(title, "PLANNING", token).andExpect(status().isOk());
        }
        for (int page = 0; page < libraryOrder.size(); page++) {
            mvc.perform(get("/api/v1/me/library?sort=rating_desc&size=1&page=" + page).header("Authorization", token))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.items[0].title.id").value(libraryOrder.get(page).toString()));
        }
    }

    private void assertRatingPages(String sort, List<UUID> expected) throws Exception {
        for (int page = 0; page < expected.size(); page++) {
            mvc.perform(get("/api/v1/me/ratings").param("sort", sort).param("size", "1")
                            .param("page", Integer.toString(page)).header("Authorization", token))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.items.length()").value(1))
                    .andExpect(jsonPath("$.items[0].title.id").value(expected.get(page).toString()));
        }
    }

    @Test
    void ratingDistributionSeparatesAdjacentBoundaryValues() throws Exception {
        rate(series(), "1.9").andExpect(status().isOk());
        rate(series(), "9.9").andExpect(status().isOk());
        stats(token).andExpect(jsonPath("$.ratings.distribution[0].count").value(1))
                .andExpect(jsonPath("$.ratings.distribution[1].count").value(0))
                .andExpect(jsonPath("$.ratings.distribution[8].count").value(1))
                .andExpect(jsonPath("$.ratings.distribution[9].count").value(0));

        rate(series(), "2.0").andExpect(status().isOk());
        rate(series(), "10.0").andExpect(status().isOk());
        var result = stats(token).andExpect(jsonPath("$.ratings.ratedTitleCount").value(4));
        for (int i = 0; i < 10; i++) {
            int expected = i < 2 || i >= 8 ? 1 : 0;
            result.andExpect(jsonPath("$.ratings.distribution[" + i + "].count").value(expected));
        }
    }

    @Test
    void ratingsOnlyMeanRoundsOnceAndIncludesAllZeroBuckets() throws Exception {
        for (int i = 0; i < 19; i++) rate(series(), "8.2").andExpect(status().isOk());
        rate(series(), "9.1").andExpect(status().isOk());
        var result = stats(token).andExpect(jsonPath("$.ratings.meanRating").value(8.2))
                .andExpect(jsonPath("$.ratings.ratedTitleCount").value(20))
                .andExpect(jsonPath("$.ratings.distribution.length()").value(10));
        for (int i = 0; i < 10; i++) {
            String path = "$.ratings.distribution[" + i + "]";
            result.andExpect(jsonPath(path + ".min").value(i + 1.0))
                    .andExpect(jsonPath(path + ".max").value(i == 9 ? 10.0 : i + 1.9))
                    .andExpect(jsonPath(path + ".count").value(i == 7 ? 19 : i == 8 ? 1 : 0));
        }
    }

    @Test
    void statisticsSeparateHistoryFromCurrentPlayableProgress() throws Exception {
        UUID title = series();
        UUID one = seriesEpisode(title, 1);
        asset(one, "READY", 45, 0);
        stats(token).andExpect(jsonPath("$.statusCounts.length()").value(6))
                .andExpect(jsonPath("$.statusCounts.PLANNING").value(0));
        markWatched(one).andExpect(status().is2xxSuccessful());
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(1))
                .andExpect(jsonPath("$.completedEpisodeDuration.estimatedSeconds").value(45));
        UUID two = seriesEpisode(title, 2);
        asset(two, "READY", null, 0);
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(0));
        markWatched(two).andExpect(status().is2xxSuccessful());
        jdbc.update("update episodes set status='ARCHIVED' where id=?", two);
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(1))
                .andExpect(jsonPath("$.completedEpisodeCount").value(1));
        jdbc.update("update episodes set status='PUBLISHED' where id=?", two);
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(1))
                .andExpect(jsonPath("$.completedEpisodeCount").value(2));
        mvc.perform(delete("/api/v1/episodes/{id}/watched", two).header("Authorization", token))
                .andExpect(status().isNoContent());
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(0))
                .andExpect(jsonPath("$.completedEpisodeCount").value(1));
        markWatched(two).andExpect(status().is2xxSuccessful());
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(1))
                .andExpect(jsonPath("$.completedEpisodeCount").value(2));

        mvc.perform(delete("/api/v1/titles/{id}/progress", title).header("Authorization", token))
                .andExpect(status().is2xxSuccessful());
        stats(token).andExpect(jsonPath("$.allAvailableWatchedTitleCount").value(0))
                .andExpect(jsonPath("$.completedEpisodeCount").value(2));
        mvc.perform(delete("/api/v1/episodes/{id}/watched", two).header("Authorization", token))
                .andExpect(status().is2xxSuccessful());
        DatabaseFixtures.removeAssets(jdbc, one);
        stats(token).andExpect(jsonPath("$.completedEpisodeCount").value(1))
                .andExpect(jsonPath("$.completedEpisodeDuration.unknownEpisodeCount").value(1));
    }

    private ResultActions markWatched(UUID episode) throws Exception {
        return mvc.perform(put("/api/v1/episodes/{id}/watched", episode).header("Authorization", token));
    }

    private void assertLibraryStatus(UUID title, String expected) throws Exception {
        mvc.perform(get("/api/v1/titles/{id}", title).header("Authorization", token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.libraryStatus").value(expected));
    }

    private long generation(UUID viewer) {
        return jdbc.queryForObject("""
                select coalesce((select generation from progress_generations where user_id=?), 0)
                """, Long.class, viewer);
    }

    private UUID series() {
        UUID title = UUID.randomUUID();
        movieIds.add(title);
        DatabaseFixtures.insertTitle(jdbc, title, "Progress series", "progress-series-" + title, "Series fixture",
                "PUBLISHED", "TV_SEASON", null, Timestamp.from(T0), Timestamp.from(T0));
        return title;
    }

    private UUID seriesEpisode(UUID title, int ordinal) {
        UUID episode = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, episode, title, ordinal, Integer.toString(ordinal), "DRAFT", null);
        toPublish.add(episode);
        return episode;
    }

    private ResultActions saveWithGeneration(UUID episode, UUID video, int position, boolean finished,
            long generation, String auth) throws Exception {
        return mvc.perform(put(path(episode)).header("Authorization", auth).contentType(MediaType.APPLICATION_JSON)
                .content(body(video, position, finished, generation)));
    }

    private ResultActions setStatus(UUID title, String trackingStatus, String auth) throws Exception {
        return mvc.perform(put("/api/v1/me/library/{id}", title).header("Authorization", auth)
                .contentType(MediaType.APPLICATION_JSON).content("{\"status\":\"" + trackingStatus + "\"}"));
    }

    @Test
    void playbackInfoReadsResumeAndGenerationFromOneSnapshotDuringRestart() throws Exception {
        UUID title = movieIds.getFirst();
        save(movie, asset, 40, false, token).andExpect(status().isOk());
        var positionRead = new CountDownLatch(1);
        var restartFinished = new CountDownLatch(1);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            positionRead.countDown();
            assertThat(restartFinished.await(20, TimeUnit.SECONDS)).isTrue();
            return result;
        }).when(progressReader).find(user, movie);

        var pool = Executors.newSingleThreadExecutor();
        try {
            var oldSnapshot = pool.submit(() -> mvc.perform(get("/api/v1/episodes/{id}/playback", movie)
                    .header("Authorization", token)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.resumeSeconds").value(40))
                    .andExpect(jsonPath("$.progressGeneration").value(0)));
            assertThat(positionRead.await(10, TimeUnit.SECONDS)).isTrue();
            mvc.perform(delete("/api/v1/titles/{id}/progress", title).header("Authorization", token))
                    .andExpect(status().isNoContent());
            restartFinished.countDown();
            oldSnapshot.get(20, TimeUnit.SECONDS);

            mvc.perform(get("/api/v1/episodes/{id}/playback", movie).header("Authorization", token))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.resumeSeconds").value(0))
                    .andExpect(jsonPath("$.progressGeneration").value(1));
        } finally {
            restartFinished.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void libraryAndHistoryQueriesDoNotGrowWithPageSize() throws Exception {
        save(movie, asset, 20, false, token).andExpect(status().isOk());
        for (int index = 0; index < 3; index++) {
            UUID episode = movie();
            UUID ready = asset(episode, "READY", 100, 0);
            save(episode, ready, 30, false, token).andExpect(status().isOk());
        }
        var statistics = entityManagerFactory.unwrap(org.hibernate.SessionFactory.class).getStatistics();
        boolean wasEnabled = statistics.isStatisticsEnabled();
        statistics.setStatisticsEnabled(true);
        try {
            var librarySmall = pageStatementCount(statistics,
                    () -> assertThat(libraryPages.list(user, LibraryView.ALL, null, LibrarySort.RECENT, 0, 1)
                            .items()).hasSize(1));
            var libraryLarge = pageStatementCount(statistics,
                    () -> assertThat(libraryPages.list(user, LibraryView.ALL, null, LibrarySort.RECENT, 0, 20)
                            .items()).hasSize(4));
            assertThat(libraryLarge).isEqualTo(librarySmall);
            assertThat(librarySmall.jdbc()).isGreaterThanOrEqualTo(2);

            var historySmall = pageStatementCount(statistics,
                    () -> assertThat(historyPages.list(user, 0, 1).items()).hasSize(1));
            var historyLarge = pageStatementCount(statistics,
                    () -> assertThat(historyPages.list(user, 0, 20).items()).hasSize(4));
            assertThat(historyLarge).isEqualTo(historySmall);
            assertThat(historySmall.jdbc()).isGreaterThanOrEqualTo(3);
        } finally {
            statistics.setStatisticsEnabled(wasEnabled);
        }
    }

    private record StatementCount(long jdbc, long hibernate) {
    }

    private StatementCount pageStatementCount(Statistics statistics, Runnable read) {
        clearInvocations(jdbcClient);
        long before = statistics.getPrepareStatementCount();
        read.run();
        long jdbcCount = mockingDetails(jdbcClient).getInvocations().stream()
                .filter(invocation -> invocation.getMethod().getName().equals("sql")).count();
        return new StatementCount(jdbcCount, statistics.getPrepareStatementCount() - before);
    }

    private MvcResult timedSave(Instant time, int position) throws Exception {
        threadTime.set(time);
        try {
            return save(movie,asset,position,false,token).andExpect(status().isOk()).andReturn();
        } finally {
            threadTime.remove();
        }
    }

    /** The observer is a third connection; match the exact blocking holder, not an unrelated lock. */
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

    private String progressJson(int position, boolean finished, Instant time) {
        return """
                {"episodeId":"%s","currentSeconds":%d,"durationSeconds":100,"finished":%s,"lastPlayedAt":"%s"}
                """.formatted(movie,position,finished,time);
    }

    private ResultActions save(UUID id,UUID video,int position,boolean finished,String auth) throws Exception {
        return mvc.perform(put(path(id)).header("Authorization",auth).contentType(MediaType.APPLICATION_JSON).content(body(video,position,finished)));
    }
    private String body(UUID assetId, int position, boolean finished) {
        return body(assetId, position, finished, 0);
    }

    private String body(UUID assetId, int position, boolean finished, long generation) {
        return """
                {"videoAssetId":"%s","currentSeconds":%d,"durationSeconds":999,"finished":%s,"activationGeneration":"1","progressGeneration":%d}
                """.formatted(assetId, position, finished, generation);
    }
    private String path(Object id) {
        Object episode = id instanceof UUID uuid ? EpisodeFixtures.episode(jdbc, uuid) : id;
        return "/api/v1/episodes/" + episode + "/progress";
    }
    private Map<String, Object> progress(UUID user, UUID episode) {
        return jdbc.queryForMap("select * from playback_progress where user_id=? and episode_id=?", user, episode);
    }

    private Map<String, Object> history(UUID user, UUID episode) {
        return jdbc.queryForMap("select * from watch_history where user_id=? and episode_id=?", user, episode);
    }

    private Instant time(Map<String,Object> row,String col) {return ((Timestamp)row.get(col)).toInstant();}
    private int progressCount() {return jdbc.queryForObject("select count(*) from playback_progress where user_id=?",Integer.class,user);}
    private int historyCount() {return jdbc.queryForObject("select count(*) from watch_history where user_id=?",Integer.class,user);}
    private UUID user() {
        UUID id = UUID.randomUUID();
        userIds.add(id);
        DatabaseFixtures.insertUser(jdbc, id, id + "@example.test", "unused", "Progress fixture", Timestamp.from(T0));
        return id;
    }
    private final java.util.Set<UUID> toPublish = new java.util.HashSet<>();

    private UUID movie() {
        UUID episode = EpisodeFixtures.episode(jdbc, title("DRAFT"));
        toPublish.add(episode);
        return episode;
    }

    private UUID title(String status) {
        UUID id = UUID.randomUUID();
        movieIds.add(id);
        DatabaseFixtures.insertTitle(jdbc, id, "Progress fixture", "progress-" + id, "Progress fixture",
                status, "MOVIE", null, Timestamp.from(T0), Timestamp.from(T0));
        EpisodeFixtures.addFilmEpisode(jdbc, id);
        return id;
    }
    /**
     * Inserts an asset of an episode. {@code movie()} returns episode IDs; the visibility fixtures pass title IDs,
     * which resolve to the title's film episode.
     */
    private UUID asset(UUID episodeOrTitle, String state, Integer duration, int second) {
        UUID id = UUID.randomUUID();
        UUID episode = EpisodeFixtures.episode(jdbc, episodeOrTitle);
        if ("READY".equals(state)) {
            DatabaseFixtures.insertApproved(jdbc, id, episode, duration, Timestamp.from(T0.plusSeconds(second)), user);
            if (toPublish.remove(episode)) {
                jdbc.update("update episodes set status='PUBLISHED' where id=?", episode);
                jdbc.update("update titles set status='PUBLISHED' where id=(select title_id from episodes where id=?)",
                        episode);
            }
            return id;
        }
        DatabaseFixtures.insertAsset(jdbc, id, episode, state, duration,
                Timestamp.from(T0.plusSeconds(second)), Timestamp.from(T0));
        return id;
    }

    private String token(UUID user, String role) {
        return "Bearer " + bearerSessions.tokenFor(user, "progress@example.test", role);
    }
}
