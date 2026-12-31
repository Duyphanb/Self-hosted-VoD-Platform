package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
    void onlyANewerReadySupersedesCurrentPlayback(String replacement) throws Exception {
        asset(OLDER, episode, "READY");
        asset(NEWER, episode, replacement);
        mvc.perform(get(ASSETS).param("episodeId", episode.toString()).param("page", "1").param("size", "1")
                        .header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(OLDER.toString()))
                .andExpect(jsonPath("$.items[0].superseded").value("READY".equals(replacement)));
    }

    @Test
    void requiresWithdrawalOfTheEpisodeEvenUnderADraftSeries() throws Exception {
        asset(OLDER, episode, "FAILED");
        jdbc.update("UPDATE episodes SET status='PUBLISHED' WHERE id=?", episode);
        retry(OLDER).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VIDEO_DRAFT_REQUIRED"));
        verifyNoInteractions(publisher);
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
    void independentEpisodeProceedsWhileUploadCommitOwnsTheFirstEpisode() throws Exception {
        asset(OLDER, episode, "FAILED");
        asset(NEWER, second, "FAILED");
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
    void attemptOverflowRollsBackTheClaimAndPublishesNothing() {
        asset(OLDER, episode, "FAILED");
        jdbc.update("UPDATE encoding_jobs SET attempt=? WHERE video_asset_id=?", Integer.MAX_VALUE, OLDER);
        assertThatThrownBy(() -> retries.retry(OLDER, Optional.empty())).isInstanceOf(ArithmeticException.class);
        assertThat(jdbc.queryForObject("SELECT status FROM video_assets WHERE id=?", String.class, OLDER))
                .isEqualTo("FAILED");
        verifyNoInteractions(publisher);
    }
}
