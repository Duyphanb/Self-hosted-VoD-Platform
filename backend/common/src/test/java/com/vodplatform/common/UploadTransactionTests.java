package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.encoding.messaging.EncodingJobMessage;
import com.vodplatform.encoding.messaging.EncodingJobPublisher;
import com.vodplatform.encoding.messaging.PublishOutcome;
import com.vodplatform.encoding.service.EncodingJobService;
import com.vodplatform.encoding.service.EncodingRelay;
import com.vodplatform.shared.storage.ObjectStorage;
import com.vodplatform.upload.UploadReservation;
import com.vodplatform.upload.VideoUploadService;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.InputStream;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@SpringBootTest(properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes"})
class UploadTransactionTests implements PostgresTestDatabase {
    final UploadReservation reservation = org.mockito.Mockito.mock(UploadReservation.class);

    @Autowired VideoUploadService upload;

    @Autowired EncodingJobService service;

    @MockitoBean(name = "appClock")
    Clock clock;

    @Autowired EncodingRelay relay;

    @Autowired JdbcTemplate jdbc;

    @MockitoBean ObjectStorage storage;

    @MockitoBean EncodingJobPublisher publisher;

    final List<UUID> movies = new ArrayList<>();

    @BeforeEach
    void configure() throws Exception {
        when(clock.instant()).thenReturn(Instant.parse("2026-11-01T00:00:00Z"));
        when(clock.getZone()).thenReturn(ZoneOffset.UTC);

        when(publisher.confirmTimeout()).thenReturn(Duration.ofSeconds(5));
        when(publisher.publish(any(), any()))
                .thenAnswer(
                        call -> {
                            assertThat(
                                            TransactionSynchronizationManager
                                                    .isActualTransactionActive())
                                    .isFalse();
                            return new PublishOutcome.Confirmed();
                        });
        doAnswer(
                        call -> {
                            assertThat(
                                            TransactionSynchronizationManager
                                                    .isActualTransactionActive())
                                    .isFalse();
                            assertThat(((InputStream) call.getArgument(2)).readAllBytes())
                                    .hasSize(8);
                            return null;
                        })
                .when(storage)
                .put(anyString(), anyString(), any(), eq(8L), eq("video/mp4"));
    }

    UUID movie(String status) {
        UUID id = UUID.randomUUID();
        DatabaseFixtures.insertTitle(jdbc, id, "Upload fixture", "upload-" + id, "fixture",
                status, "MOVIE", null, Timestamp.from(Instant.now()), Timestamp.from(Instant.now()));
        movies.add(id);
        return EpisodeFixtures.addFilmEpisode(jdbc, id);
    }

    MockMultipartFile file() {
        return new MockMultipartFile(
                "file", "untrusted.mov", "video/mp4", new byte[] {0, 0, 0, 8, 'f', 't', 'y', 'p'});
    }

    @AfterEach
    void clean() {
        for (UUID id : movies) {
            EpisodeFixtures.removeTitle(jdbc, id);
        }
    }

    @Autowired jakarta.servlet.MultipartConfigElement multipart;

    @Autowired
    org.springframework.boot.servlet.autoconfigure.MultipartProperties multipartProperties;

    @Test
    void defaultMultipartConfigurationMatchesFrozenLimitsAndParsesLazily() {
        assertThat(multipart.getMaxFileSize()).isEqualTo(2048L * 1024 * 1024);
        assertThat(multipart.getMaxRequestSize()).isEqualTo(multipart.getMaxFileSize());
        assertThat(multipart.getFileSizeThreshold()).isZero();
        assertThat(multipartProperties.isResolveLazily()).isTrue();
    }

    @Test
    void draftPairCommitsBeforeSendAndConfirmedOnlyMarksPublication()
            throws Exception {
        UUID archived = movie("ARCHIVED");
        assertThatThrownBy(() -> upload.upload(archived, file(), Optional.empty(), reservation))
                .isInstanceOf(com.vodplatform.shared.error.ApiException.class)
                .hasMessage("Withdraw before changing video");
        {
            UUID id = movie("DRAFT");
            doAnswer(
                            call -> {
                                EncodingJobMessage message = call.getArgument(0);
                                assertThat(
                                                TransactionSynchronizationManager
                                                        .isActualTransactionActive())
                                        .isFalse();
                                assertThat(
                                                jdbc.queryForObject(
                                                        "select status from encoding_jobs where"
                                                                + " id=?",
                                                        String.class,
                                                        message.encodingJobId()))
                                        .isEqualTo("QUEUED");
                                return new PublishOutcome.Confirmed();
                            })
                    .when(publisher)
                    .publish(any(), any());
            var result = upload.upload(id, file(), Optional.empty(), reservation);
            assertThat(result.status()).isEqualTo("QUEUED");
            assertThat(
                            jdbc.queryForObject(
                                    "select published_at from encoding_jobs where video_asset_id=?",
                                    Timestamp.class,
                                    result.videoAssetId()))
                    .isNotNull();
        }
        verify(storage, never()).delete(anyString(), anyString());
    }

    @Test
    void allNonConfirmedOutcomesKeepRawAndPendingJob() throws Exception {
        for (PublishOutcome outcome :
                List.of(
                        new PublishOutcome.Returned(312, "NO_ROUTE"),
                        new PublishOutcome.Nacked(null),
                        new PublishOutcome.TimedOut(),
                        new PublishOutcome.Failed(PublishOutcome.Kind.UNAVAILABLE))) {
            when(publisher.publish(any(), any())).thenReturn(outcome);
            var result = upload.upload(movie("DRAFT"), file(), Optional.empty(), reservation);
            assertThat(result.status()).isEqualTo("QUEUED");
            assertThat(
                            jdbc.queryForObject(
                                    "select published_at from encoding_jobs where video_asset_id=?",
                                    Timestamp.class,
                                    result.videoAssetId()))
                    .isNull();
            verify(publisher).publish(any(), any());
            org.mockito.Mockito.clearInvocations(publisher);
            jdbc.update("UPDATE encoding_queue_control SET dispatch_at=clock_timestamp() - interval '11 seconds'");
        }
        verify(storage, never()).delete(anyString(), anyString());
    }

    @Test
    void conflictAndDatabaseRollbackNeverPublishAndCompensate() throws Exception {
        UUID id = movie("DRAFT");
        doAnswer(
                        call -> {
                            jdbc.update("delete from episodes where id=?", id);
                            return null;
                        })
                .when(storage)
                .put(anyString(), anyString(), any(), anyLong(), anyString());
        assertThatThrownBy(() -> upload.upload(id, file(), Optional.empty(), reservation))
                .isInstanceOf(com.vodplatform.catalog.exception.EpisodeNotFoundException.class);
        verify(publisher, never()).publish(any(), any());
        verify(storage).delete(anyString(), anyString());
    }

    void requireOnlyOwnedPendingJobs() {
        List<UUID> owners =
                jdbc.queryForList(
                        "select distinct e.title_id from encoding_jobs j"
                            + " join video_assets a on a.id=j.video_asset_id"
                            + " join episodes e on e.id=a.episode_id"
                            + " where j.status='QUEUED' and j.published_at is null",
                        UUID.class);
        assertThat(movies)
                .as("relay fixtures must own every pending job before running the global relay")
                .containsAll(owners);
    }

    @Test
    void relayHonorsGraceRecoversCrashAndNeverOverwritesFastWorker() {
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.TimedOut());
        var result = upload.upload(movie("DRAFT"), file(), Optional.empty(), reservation);
        reset(publisher);
        when(publisher.confirmTimeout()).thenReturn(Duration.ofSeconds(5));
        jdbc.update("UPDATE encoding_queue_control SET dispatch_at=clock_timestamp() - interval '1 second'");
        requireOnlyOwnedPendingJobs();
        relay.relayOnce();
        verify(publisher, never()).publish(any(), any());
        jdbc.update("UPDATE encoding_queue_control SET dispatch_at=clock_timestamp() - interval '11 seconds'");
        when(publisher.publish(any(), any()))
                .thenAnswer(
                        call -> {
                            EncodingJobMessage message = call.getArgument(0);
                            jdbc.update(
                                    "update encoding_jobs set status='READY' where id=?",
                                    message.encodingJobId());
                            jdbc.update(
                                    "update video_assets set status='READY' where id=?",
                                    message.videoAssetId());
                            return new PublishOutcome.Confirmed();
                        });
        relay.relayOnce();
        assertThat(
                        jdbc.queryForObject(
                                "select status from encoding_jobs where video_asset_id=?",
                                String.class,
                                result.videoAssetId()))
                .isEqualTo("READY");
        assertThat(
                        jdbc.queryForObject(
                                "select published_at from encoding_jobs where video_asset_id=?",
                                Timestamp.class,
                                result.videoAssetId()))
                .isNotNull();
        requireOnlyOwnedPendingJobs();
        relay.relayOnce();
        verify(publisher, times(1)).publish(any(), any());
    }

    @Test
    void relayNominatesOnlyTheOldestOfFiftyFiveUntilTheWorkerClaimsIt() {
        List<UUID> pending = new ArrayList<>();
        for (int index = 0; index < 55; index++) {
            UUID episode = movie("DRAFT");
            UUID asset = UUID.randomUUID();
            UUID job = UUID.randomUUID();
            var at = Timestamp.from(clock.instant().minusSeconds(200 - index));
            DatabaseFixtures.insertAsset(jdbc, asset, episode, "QUEUED", null,
                    "vod-raw", asset.toString(), null, null, at, at);
            jdbc.update("""
                    INSERT INTO encoding_jobs (id,video_asset_id,status,attempt,queued_at)
                    VALUES (?,?,'QUEUED',1,?)
                    """, job, asset, at);
            pending.add(job);
        }
        requireOnlyOwnedPendingJobs();
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.TimedOut());
        relay.relayOnce();
        verify(publisher).publish(argThat(message -> message.encodingJobId().equals(pending.getFirst())), any());
        jdbc.update("UPDATE encoding_queue_control SET dispatch_at=clock_timestamp() - interval '11 seconds'");
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.Confirmed());
        relay.relayOnce();
        relay.relayOnce();
        verify(publisher, times(2)).publish(any(), any());
        assertThat(jdbc.queryForList("""
                SELECT id FROM encoding_jobs WHERE status='QUEUED' AND published_at IS NOT NULL
                """, UUID.class)).containsExactly(pending.getFirst());
        jdbc.update("UPDATE encoding_jobs SET base_priority=2 WHERE id=?", pending.get(7));
        relay.relayOnce();
        verify(publisher).publish(argThat(message -> message.encodingJobId().equals(pending.get(7))), any());
        assertThat(jdbc.queryForList("""
                SELECT id FROM encoding_jobs WHERE status='QUEUED' AND published_at IS NOT NULL
                """, UUID.class)).containsExactly(pending.get(7));
    }

    @Test
    void relayNeverPublishesOldNonQueuedJobs() {
        List<UUID> fixtureJobs = new ArrayList<>();
        for (String state : List.of("PROCESSING", "READY", "FAILED")) {
            var result = upload.upload(movie("DRAFT"), file(), Optional.empty(), reservation);
            UUID job =
                    jdbc.queryForObject(
                            "select id from encoding_jobs where video_asset_id=?",
                            UUID.class,
                            result.videoAssetId());
            fixtureJobs.add(job);
            jdbc.update(
                    "update encoding_jobs set status=?,published_at=null,queued_at=? where id=?",
                    state,
                    Timestamp.from(clock.instant().minusSeconds(60)),
                    job);
        }
        reset(publisher);
        when(publisher.confirmTimeout()).thenReturn(Duration.ofSeconds(5));
        requireOnlyOwnedPendingJobs();
        relay.relayOnce();
        verify(publisher, never())
                .publish(argThat(message -> fixtureJobs.contains(message.encodingJobId())), any());
    }

    @Test
    void lateConfirmsPreserveProcessingAndFailedAssetAndJobRows() {
        for (String state : List.of("FAILED", "PROCESSING")) {
            doAnswer(
                            call -> {
                                EncodingJobMessage message = call.getArgument(0);
                                jdbc.update(
                                        "update encoding_jobs set status=? where id=?",
                                        state,
                                        message.encodingJobId());
                                jdbc.update(
                                        "update video_assets set status=? where id=?",
                                        state,
                                        message.videoAssetId());
                                return new PublishOutcome.Confirmed();
                            })
                    .when(publisher)
                    .publish(any(), any());
            var result = upload.upload(movie("DRAFT"), file(), Optional.empty(), reservation);
            assertThat(result.status()).isEqualTo("QUEUED");
            assertThat(
                            jdbc.queryForObject(
                                    "select status from video_assets where id=?",
                                    String.class,
                                    result.videoAssetId()))
                    .isEqualTo(state);
            assertThat(
                            jdbc.queryForObject(
                                    "select status from encoding_jobs where video_asset_id=?",
                                    String.class,
                                    result.videoAssetId()))
                    .isEqualTo(state);
            assertThat(
                            jdbc.queryForObject(
                                    "select published_at from encoding_jobs where video_asset_id=?",
                                    Timestamp.class,
                                    result.videoAssetId()))
                    .isNotNull();
        }
    }
}
