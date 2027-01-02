package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.encoding.admin.EncodingRetry;
import com.vodplatform.encoding.messaging.EncodingJobMessage;
import com.vodplatform.encoding.messaging.EncodingJobPublisher;
import com.vodplatform.encoding.messaging.PublishOutcome;
import com.vodplatform.encoding.service.EncodingJobService;
import com.vodplatform.shared.error.ApiException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes"})
@AutoConfigureMockMvc
class VideoAssetAdminIntegrationTests implements PostgresTestDatabase {
    private static final String ASSETS = "/api/v1/admin/video-assets";
    private static final Timestamp AT = Timestamp.from(Instant.parse("2026-01-01T00:00:00Z"));
    private static final UUID OLDER = UUID.fromString("70000000-0000-0000-0000-000000000000");
    private static final UUID NEWER = UUID.fromString("80000000-0000-0000-0000-000000000000");
    private final UUID title = UUID.randomUUID();
    private final UUID episode = UUID.randomUUID();
    private final UUID second = UUID.randomUUID();

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired EncodingRetry retries;
    @Autowired EncodingJobService jobs;
    @Autowired PlatformTransactionManager manager;
    @MockitoBean EncodingJobPublisher publisher;

    @RegisterExtension final BearerSessionFixture sessions = new BearerSessionFixture();
    private String admin;

    @BeforeEach
    void setUp() {
        admin = "Bearer " + sessions.token("ROLE_ADMIN");
        DatabaseFixtures.insertTitle(jdbc, title, "Asset history", "asset-" + title, "Fixture",
                "DRAFT", "TV_SEASON", 2026, AT, AT);
        EpisodeFixtures.insertEpisode(jdbc, episode, title, 1, "SP1", "DRAFT", AT);
        EpisodeFixtures.insertEpisode(jdbc, second, title, 2, null, "DRAFT", AT);
    }

    @AfterEach
    void clean() {
        EpisodeFixtures.removeTitle(jdbc, title);
    }

    private void asset(UUID id, UUID target, String state) {
        DatabaseFixtures.insertAsset(jdbc, id, target, state, 70, AT, AT);
        jdbc.update("""
                INSERT INTO encoding_jobs(id, video_asset_id, status, attempt, queued_at, published_at, finished_at)
                VALUES (?, ?, ?, 1, ?, ?, ?)
                """, UUID.randomUUID(), id, state, AT, AT, AT);
    }

    private UUID waiting(UUID target, UUID assetId) {
        asset(assetId, target, "QUEUED");
        return jdbc.queryForObject("SELECT id FROM encoding_jobs WHERE video_asset_id=?", UUID.class, assetId);
    }

    private static final String QUEUE = "/api/v1/admin/encoding-queue";

    private ResultActions command(UUID job, String action, int revision) throws Exception {
        String json = "{\"action\":\"" + action + "\",\"revision\":" + revision + "}";
        return mvc.perform(put(QUEUE + "/jobs/{job}", job).contentType("application/json").content(json)
                .header("Authorization", admin));
    }

    private ResultActions queue(String view) throws Exception {
        return mvc.perform(get(QUEUE).param("view", view).param("titleId", title.toString())
                .header("Authorization", admin));
    }

    @Test
    void queueRequiresAdminAndRechecksEveryRevisionIncludingHeldCancellation() throws Exception {
        UUID job = waiting(episode, OLDER);
        mvc.perform(get(QUEUE)).andExpect(status().isUnauthorized());
        mvc.perform(put(QUEUE + "/jobs/{job}", job).contentType("application/json")
                        .content("{\"revision\":0,\"action\":\"CANCEL\"}")
                        .header("Authorization", "Bearer " + sessions.token("ROLE_USER")))
                .andExpect(status().isForbidden());
        queue("NEXT").andExpect(status().isOk()).andExpect(jsonPath("$.items[0].jobId").value(job.toString()))
                .andExpect(jsonPath("$.items[0].rank").value(1))
                .andExpect(jsonPath("$.items[0].episodeLabel").value("SP1"))
                .andExpect(jsonPath("$.counts.QUEUED").value(1));
        command(job, "HOLD", 0).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1));
        command(job, "CANCEL", 0).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ENCODING_QUEUE_CONFLICT"));
        queue("NEXT").andExpect(status().isOk()).andExpect(jsonPath("$.items[0].held").value(true))
                .andExpect(jsonPath("$.items[0].rank").doesNotExist());
        command(job, "CANCEL", 1).andExpect(status().isOk()).andExpect(jsonPath("$.phase").value("CANCELLED"));
        queue("NEXT").andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(0));
        queue("HISTORY").andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("CANCELLED"))
                .andExpect(jsonPath("$.items[0].retryEligible").value(false));
        retry(OLDER).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT raw_object_key FROM video_assets WHERE id=?", String.class, OLDER))
                .isEqualTo(OLDER.toString());
    }

    @Test
    void priorityAndAccruedWaitDetermineRankIndependentlyOfHistory() throws Exception {
        UUID job = waiting(episode, OLDER);
        UUID later = waiting(second, NEWER);
        jdbc.update("UPDATE encoding_jobs SET queued_at=queued_at+interval '1 minute' WHERE id=?", later);
        mvc.perform(put(QUEUE + "/jobs/{job}", later).header("Authorization", admin).contentType("application/json")
                        .content("{\"action\":\"PRIORITY\",\"priority\":\"HIGH\",\"revision\":0}"))
                .andExpect(status().isOk());
        queue("NEXT").andExpect(status().isOk()).andExpect(jsonPath("$.items[0].jobId").value(later.toString()));
        jdbc.update("UPDATE encoding_jobs SET base_priority=0,eligible_ms=3600000 WHERE id=?", job);
        command(job, "HOLD", 0).andExpect(status().isOk());
        command(job, "RELEASE", 1).andExpect(status().isOk());
        queue("NEXT").andExpect(status().isOk()).andExpect(jsonPath("$.items[0].jobId").value(job.toString()))
                .andExpect(jsonPath("$.items[0].priority").value("LOW"))
                .andExpect(jsonPath("$.items[0].effectivePriority").value("HIGH"));
        queue("HISTORY").andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value(NEWER.toString()));
        command(UUID.randomUUID(), "HOLD", 0).andExpect(status().isNotFound());
        queue("bad").andExpect(status().isBadRequest());
    }

    @Test
    void pauseKeepsDurableIngressAndDoesNotClearDiskPause() throws Exception {
        long revision = jdbc.queryForObject("SELECT revision FROM encoding_queue_control", Long.class);
        try {
            String pause = "{\"paused\":true,\"revision\":" + revision + "}";
            mvc.perform(put(QUEUE).header("Authorization", admin).contentType("application/json").content(pause))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.phase").value("PAUSED"));
            mvc.perform(put(QUEUE).header("Authorization", admin).contentType("application/json").content(pause))
                    .andExpect(status().isConflict());
            asset(OLDER, episode, "FAILED");
            retry(OLDER).andExpect(status().isAccepted());
            verifyNoInteractions(publisher);
            jdbc.update("UPDATE disk_domains SET mode='PAUSED' WHERE name='media'");
            jdbc.update("UPDATE encoding_queue_control SET paused=false");
            queue("NEXT").andExpect(status().isOk()).andExpect(jsonPath("$.diskPaused").value(true))
                    .andExpect(jsonPath("$.paused").value(false))
                    .andExpect(jsonPath("$.items[0].reasons[0]").value("DISK_PAUSED"));
        } finally {
            jdbc.update("UPDATE disk_domains SET mode='OPEN' WHERE name='media'");
            jdbc.update("UPDATE encoding_queue_control SET paused=false WHERE paused");
        }
    }

    @Test
    void stoppingAnUnreachableWriterKeepsItsSlotAndExcludesRetry() throws Exception {
        asset(OLDER, episode, "PROCESSING");
        UUID job = jdbc.queryForObject("SELECT id FROM encoding_jobs WHERE video_asset_id=?", UUID.class, OLDER);
        command(job, "CANCEL", 0).andExpect(status().isAccepted())
                .andExpect(jsonPath("$.phase").value("STOPPING"));
        queue("HISTORY").andExpect(status().isOk()).andExpect(jsonPath("$.writerUnknown").value(true))
                .andExpect(jsonPath("$.items[0].phase").value("RECONCILING"))
                .andExpect(jsonPath("$.items[0].status").value("PROCESSING"));
        command(job, "HOLD", 1).andExpect(status().isConflict());
        retry(OLDER).andExpect(status().isConflict());
    }

    private ResultActions retry(Object id) throws Exception {
        return mvc.perform(post(ASSETS + "/{id}/retry", id).header("Authorization", admin));
    }

    @Test
    void rejectsAnonymousAndViewerBeforeLookingUpAssets() throws Exception {
        String viewer = "Bearer " + sessions.token("ROLE_USER");
        for (var request : List.of(get(ASSETS), post(ASSETS + "/{id}/retry", NEWER))) {
            mvc.perform(request).andExpect(status().isUnauthorized());
            mvc.perform(request.header("Authorization", viewer)).andExpect(status().isForbidden());
        }
        verifyNoInteractions(publisher);
    }

    @ParameterizedTest
    @ValueSource(strings = {"status=invalid", "status=", "page=-1", "page=10001", "size=0", "size=101",
            "page=NaN", "titleId=1-1-1-1-1", "episodeId=x", "size=2&size=5"})
    void rejectsInvalidParameters(String query) throws Exception {
        mvc.perform(get(ASSETS + "?" + query).header("Authorization", admin))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
    }

    @Test
    void filtersAndPagesCannotHideTheNewestAssetFromTheEligibilityCheck() throws Exception {
        asset(OLDER, episode, "FAILED");
        asset(NEWER, episode, "READY");
        asset(UUID.randomUUID(), second, "FAILED");
        jdbc.update("UPDATE video_assets SET failure_reason = 'untrusted-diagnostic' WHERE id = ?", OLDER);
        jdbc.update("""
                INSERT INTO encoding_jobs(id, video_asset_id, status, attempt, queued_at, started_at, finished_at)
                VALUES (?, ?, 'FAILED', 2, ?, ?, ?)
                """, UUID.randomUUID(), OLDER, AT, AT, AT);
        var result = mvc.perform(get(ASSETS).param("status", "FAILED").param("titleId", title.toString())
                        .param("episodeId", episode.toString()).param("size", "1").header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.page.totalElements").value(1))
                .andExpect(jsonPath("$.items[0].episodeLabel").value("SP1"))
                .andExpect(jsonPath("$.items[0].id").value(OLDER.toString()))
                .andExpect(jsonPath("$.items[0].superseded").value(true))
                .andExpect(jsonPath("$.items[0].retryEligible").value(false))
                .andExpect(jsonPath("$.items[0].failureCode").value("INTERNAL_ERROR"))
                .andExpect(jsonPath("$.items[0].latestAttempt").value(2))
                .andExpect(jsonPath("$.items[0].startedAt").value("2026-01-01T00:00:00Z")).andReturn();
        assertThat(result.getResponse().getContentAsString()).doesNotContain("untrusted-diagnostic", "rawBucket");
        mvc.perform(get(ASSETS).param("episodeId", episode.toString()).param("size", "1")
                        .header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(NEWER.toString()))
                .andExpect(jsonPath("$.items[0].superseded").value(false))
                .andExpect(jsonPath("$.page.totalPages").value(2));
        retry(OLDER).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VIDEO_ASSET_NOT_RETRYABLE"));
        retry(NEWER).andExpect(status().isConflict());
        retry(UUID.randomUUID()).andExpect(status().isNotFound());
        retry("bad-id").andExpect(status().isBadRequest());
    }

    @ParameterizedTest
    @ValueSource(strings = {"QUEUED", "PROCESSING", "FAILED", "READY"})
    void aNewerUploadDoesNotSupersedeACandidate(String replacement) throws Exception {
        asset(OLDER, episode, "READY");
        asset(NEWER, episode, replacement);
        mvc.perform(get(ASSETS).param("episodeId", episode.toString()).param("page", "1").param("size", "1")
                        .header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(OLDER.toString()))
                .andExpect(jsonPath("$.items[0].candidate").value(true))
                .andExpect(jsonPath("$.items[0].active").value(false))
                .andExpect(jsonPath("$.items[0].retired").value(false))
                .andExpect(jsonPath("$.items[0].superseded").value(false));
    }

    @Test
    void retryDoesNotRequireWithdrawingTheEpisode() throws Exception {
        asset(OLDER, episode, "FAILED");
        jdbc.update("UPDATE episodes SET status='PUBLISHED' WHERE id=?", episode);
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.Confirmed());
        retry(OLDER).andExpect(status().isAccepted());
        assertThat(jdbc.queryForObject("SELECT status FROM episodes WHERE id=?", String.class, episode))
                .isEqualTo("PUBLISHED");
    }

    @Test
    void onlyOneConcurrentRetryCreatesAndPublishesAnAttemptAfterCommit() throws Exception {
        asset(OLDER, episode, "FAILED");
        jdbc.update("UPDATE video_assets SET failure_reason='PROBE_FAILED' WHERE id=?", OLDER);
        when(publisher.publish(any(), any())).thenAnswer(call -> {
            EncodingJobMessage message = call.getArgument(0);
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
            assertThat(message.videoAssetId()).isEqualTo(OLDER);
            assertThat(message.attempt()).isEqualTo(2);
            assertThat(jdbc.queryForObject("SELECT status FROM encoding_jobs WHERE id=?", String.class,
                    message.encodingJobId())).isEqualTo("QUEUED");
            return new PublishOutcome.TimedOut();
        });
        var start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var requests = pool.submit(() -> {
                start.await();
                return retry(OLDER).andReturn().getResponse().getStatus();
            });
            start.countDown();
            int result = retry(OLDER).andReturn().getResponse().getStatus();
            assertThat(List.of(result, requests.get(10, TimeUnit.SECONDS))).containsExactlyInAnyOrder(202, 409);
        }
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM video_assets a JOIN encoding_jobs j ON j.video_asset_id=a.id
                WHERE a.id=? AND a.raw_object_key=? AND a.failure_reason IS NULL AND a.status='QUEUED'
                AND j.attempt=2 AND j.published_at IS NULL
                """, Integer.class, OLDER, OLDER.toString())).isOne();
        verify(publisher).publish(any(), any());
    }

    @Test
    void staleCancelCanLockTheAssetWhileRetryWaitsForQueueControl() throws Exception {
        asset(OLDER, episode, "FAILED");
        UUID job = jdbc.queryForObject("SELECT id FROM encoding_jobs WHERE video_asset_id=?", UUID.class, OLDER);
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.Confirmed());
        try (var pool = Executors.newSingleThreadExecutor()) {
            var result = new TransactionTemplate(manager).execute(tx -> {
                // Reproduce the stale tab's first lock, then let the retry run up to the same gate.
                jdbc.queryForList("SELECT singleton FROM encoding_queue_control WHERE singleton FOR UPDATE");
                var request = pool.submit(() -> retry(OLDER).andReturn().getResponse().getStatus());
                awaitBlockedQuery();
                // The old asset-first order would fail NOWAIT and deadlock a real CANCEL.
                assertThat(jdbc.queryForObject("SELECT status FROM video_assets WHERE id=? FOR UPDATE NOWAIT",
                        String.class, OLDER)).isEqualTo("FAILED");
                return request;
            });
            assertThat(result.get(10, TimeUnit.SECONDS)).isEqualTo(202);
        }
        command(job, "CANCEL", 0).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ENCODING_QUEUE_CONFLICT"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM encoding_jobs WHERE video_asset_id=? AND status='QUEUED'",
                Integer.class, OLDER)).isOne();
    }

    @Test
    void independentEpisodeProceedsWhileUploadCommitOwnsTheFirstEpisode() throws Exception {
        asset(OLDER, episode, "FAILED");
        asset(NEWER, second, "FAILED");
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.Confirmed());
        var held = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var upload = pool.submit(() -> new TransactionTemplate(manager).executeWithoutResult(tx -> {
                jdbc.queryForList("SELECT id FROM titles WHERE id=? FOR SHARE", title);
                jdbc.queryForList("SELECT id FROM episodes WHERE id=? FOR NO KEY UPDATE", episode);
                held.countDown();
                try {
                    assertThat(release.await(15, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException failure) {
                    throw new AssertionError(failure);
                }
                DatabaseFixtures.insertAsset(jdbc, UUID.randomUUID(), episode, "QUEUED", null, null, null);
            }));
            try {
                assertThat(held.await(5, TimeUnit.SECONDS)).isTrue();
                var waiting = pool.submit(() -> retries.retry(OLDER, Optional.empty()));
                retry(NEWER).andExpect(status().isAccepted()).andExpect(jsonPath("$.status").value("QUEUED"));
                release.countDown();
                upload.get(5, TimeUnit.SECONDS);
                assertThatThrownBy(() -> waiting.get(5, TimeUnit.SECONDS)).hasCauseInstanceOf(ApiException.class);
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void actualUploadAndManualRetryRaceForOneEpisodeWithoutLosingRaw() throws Exception {
        asset(OLDER, episode, "FAILED");
        var initial = jdbc.queryForObject("SELECT raw_object_key FROM video_assets WHERE id=?", String.class, OLDER);
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.Confirmed());
        var start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var upload = pool.submit(() -> {
                start.await();
                try {
                    jobs.commitNewUpload(episode, NEWER, UUID.randomUUID(), "vod-raw", "fixtures/" + NEWER);
                    return 202;
                } catch (com.vodplatform.encoding.exception.VideoUploadInProgressException expected) {
                    return 409;
                }
            });
            var retry = pool.submit(() -> {
                start.await();
                return retry(OLDER).andReturn().getResponse().getStatus();
            });
            start.countDown();
            assertThat(List.of(upload.get(10, TimeUnit.SECONDS), retry.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(202, 409);
        }
        assertThat(jdbc.queryForObject("SELECT raw_object_key FROM video_assets WHERE id=?", String.class, OLDER))
                .isEqualTo(initial);
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM video_assets a JOIN encoding_jobs j ON j.video_asset_id=a.id
                WHERE a.episode_id=? AND a.status='QUEUED' AND j.status='QUEUED'
                """, Integer.class, episode)).isOne();
    }

    @Test
    void pausedClockDoesNotAdvanceAndHeldTimeDoesNotAccumulateAcrossOverlappingGates() throws Exception {
        UUID job = waiting(episode, OLDER);
        try {
            jdbc.update("UPDATE encoding_jobs SET eligible_ms=1800000,base_priority=0 WHERE id=?", job);
            command(job, "HOLD", 0).andExpect(status().isOk());
            long elapsed = seconds(job);
            jdbc.update("UPDATE encoding_queue_control SET open_ms=open_ms+3600000");
            jdbc.update("UPDATE encoding_queue_control SET backup_blocked=true,paused=true");
            jdbc.update("UPDATE encoding_queue_control SET paused=false,changed_at=now()-interval '2 hours'");
            command(job, "RELEASE", 1).andExpect(status().isOk());
            jdbc.update("UPDATE encoding_queue_control SET changed_at=now()-interval '2 hours'");
            assertThat(seconds(job)).isEqualTo(elapsed);
            queue("NEXT").andExpect(jsonPath("$.backupBlocked").value(true))
                    .andExpect(jsonPath("$.items[0].effectivePriority").value("NORMAL"));
            assertThat(jdbc.queryForList("SELECT * FROM encoding_dispatch(10000,1800)")).isEmpty();
        } finally {
            jdbc.update("UPDATE encoding_queue_control SET paused=false,backup_blocked=false");
        }
    }

    @Test
    void cancellingAWaitingJobKeepsTheEligibleTimeAcrossOverlappingPauses() throws Exception {
        UUID job = waiting(episode, OLDER);
        try {
            jdbc.update("UPDATE encoding_queue_control SET open_ms=open_ms+1800000");
            jdbc.update("UPDATE encoding_queue_control SET paused=true,backup_blocked=true");
            jdbc.update("UPDATE encoding_queue_control SET paused=false,changed_at=now()-interval '2 hours'");
            long before = seconds(job);
            assertThat(before).isGreaterThanOrEqualTo(1800L);
            queue("NEXT").andExpect(jsonPath("$.items[0].eligibleSeconds").value(before));
            command(job, "CANCEL", 0).andExpect(status().isOk());
            queue("HISTORY").andExpect(jsonPath("$.items[0].status").value("CANCELLED"))
                    .andExpect(jsonPath("$.items[0].eligibleSeconds").value(before));
        } finally {
            jdbc.update("UPDATE encoding_queue_control SET paused=false,backup_blocked=false");
        }
    }

    private long seconds(UUID job) {
        return jdbc.queryForObject("SELECT eligible_seconds FROM encoding_waiting WHERE id=?", Long.class, job);
    }

    @Test
    void ranksThirtyFiveAcrossPagesAndAgedLowPrecedesEveryLaterHigh() throws Exception {
        UUID earliest = waiting(episode, OLDER);
        jdbc.update("""
                UPDATE encoding_jobs SET queued_at=timestamp '2025-12-30',eligible_ms=3600000,base_priority=0
                WHERE id=?
                """, earliest);
        for (int n = 3; n <= 36; n++) {
            UUID next = UUID.randomUUID();
            EpisodeFixtures.insertEpisode(jdbc, next, title, n, String.valueOf(n), "DRAFT", AT);
            UUID high = waiting(next, UUID.randomUUID());
            jdbc.update("UPDATE encoding_jobs SET base_priority=2 WHERE id=?", high);
        }
        queue("NEXT").andExpect(jsonPath("$.items[0].jobId").value(earliest.toString()))
                .andExpect(jsonPath("$.counts.QUEUED").value(35));
        mvc.perform(get(QUEUE).param("page", "1").param("titleId", title.toString()).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].rank").value(21))
                .andExpect(jsonPath("$.items[14].rank").value(35))
                .andExpect(jsonPath("$.page.totalPages").value(2));
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void rankUsesOneClockReadingAfterWaitingForTheGate(boolean claim) throws Exception {
        UUID low = waiting(episode, OLDER);
        UUID high = waiting(second, NEWER);
        jdbc.update("UPDATE encoding_jobs SET queued_at=timestamp '2025-12-30',base_priority=0 WHERE id=?", low);
        jdbc.update("UPDATE encoding_jobs SET base_priority=2 WHERE id=?", high);
        try (var pool = Executors.newSingleThreadExecutor()) {
            var result = new TransactionTemplate(manager).execute(tx -> {
                jdbc.update("UPDATE encoding_queue_control SET dispatch_job_id=?,dispatch_at=clock_timestamp()",
                        high);
                var request = pool.submit(() -> claim
                        ? jdbc.queryForObject("SELECT encoding_acquire(?,?,1,NULL,NULL,true)",
                                String.class, high, NEWER)
                        : jdbc.queryForObject("SELECT job_id::text FROM encoding_dispatch(1000,1800)", String.class));
                awaitBlockedQuery();
                // Cross the promotion boundary after the caller started and before it can read the locked gate.
                jdbc.update("""
                        UPDATE encoding_jobs SET eligible_since=encoding_elapsed(c,clock_timestamp()),
                            eligible_ms=3599999
                        FROM encoding_queue_control c WHERE id=?
                        """, low);
                jdbc.execute("SELECT pg_sleep(0.02)");
                return request;
            });
            assertThat(result.get(10, TimeUnit.SECONDS)).isEqualTo(claim ? "STALE" : low.toString());
        } finally {
            jdbc.update("UPDATE encoding_queue_control SET dispatch_job_id=NULL,dispatch_at=NULL");
        }
    }

    private void awaitBlockedQuery() {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (!Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted
                              AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))
                """, Boolean.class))) {
            assertThat(System.nanoTime()).isLessThan(deadline);
            jdbc.execute("SELECT pg_sleep(0.02)");
        }
    }

    @Test
    void attemptOverflowRollsBackTheClaimAndPublishesNothing() {
        asset(OLDER, episode, "FAILED");
        jdbc.update("UPDATE encoding_jobs SET attempt=? WHERE video_asset_id=?", Integer.MAX_VALUE, OLDER);
        assertThatThrownBy(() -> retries.retry(OLDER, Optional.empty())).isInstanceOf(ArithmeticException.class);
        assertThat(jdbc.queryForObject("SELECT status FROM video_assets WHERE id=?", String.class, OLDER))
                .isEqualTo("FAILED");
        verifyNoInteractions(publisher);
    }
}
