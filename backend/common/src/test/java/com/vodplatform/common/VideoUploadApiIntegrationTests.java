package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.web.UploadFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.encoding.exception.UploadCommitUnknownException;
import com.vodplatform.encoding.exception.UploadDatabaseException;
import com.vodplatform.encoding.messaging.EncodingJobPublisher;
import com.vodplatform.encoding.messaging.PublishOutcome;
import com.vodplatform.encoding.service.EncodingJobService;
import com.vodplatform.shared.storage.ObjectStorage;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockPart;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import java.io.IOException;
import java.io.InputStream;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The upload operation through the assembled application (bearer chain, route gate, controller,
 * service and the test PostgreSQL), with storage and the broker mocked. Every response is checked
 * against the API contract by the auto-configured MockMvc.
 */
@SpringBootTest(properties = {"auth.tokens.secret=test-only-secret-with-at-least-32-bytes"})
@AutoConfigureMockMvc
class VideoUploadApiIntegrationTests implements PostgresTestDatabase, UploadFixture {

    private static final byte[] MP4 = {0, 0, 0, 8, 'f', 't', 'y', 'p'};

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Autowired com.vodplatform.catalog.service.EpisodeAdminService episodes;

    @RegisterExtension
    final BearerSessionFixture bearerSessions = new BearerSessionFixture();

    @MockitoBean ObjectStorage storage;

    @MockitoBean EncodingJobPublisher publisher;

    @MockitoSpyBean EncodingJobService jobs;

    private final List<UUID> movies = new ArrayList<>();

    @BeforeEach
    void configure() throws Exception {
        when(publisher.confirmTimeout()).thenReturn(Duration.ofSeconds(5));
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.Confirmed());
        doAnswer(call -> ((InputStream) call.getArgument(2)).readAllBytes())
                .when(storage)
                .put(anyString(), anyString(), any(), anyLong(), anyString());
    }

    @AfterEach
    void clean() {
        for (UUID id : movies) {
            EpisodeFixtures.removeTitle(jdbc, id);
            DatabaseFixtures.removeUser(jdbc, id);
        }
    }

    private UUID movie(String status) {
        UUID id = UUID.randomUUID();
        DatabaseFixtures.insertTitle(jdbc, id, "Upload API fixture", "upload-api-" + id, "fixture",
                "DRAFT", "MOVIE", null, Timestamp.from(Instant.now()), Timestamp.from(Instant.now()));
        UUID episode = EpisodeFixtures.addFilmEpisode(jdbc, id);
        movies.add(id);
        if ("PUBLISHED".equals(status)) {
            DatabaseFixtures.insertUser(jdbc, id, id + "@example.test", "unused", "Reviewer", null);
            DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), episode, 90, Timestamp.from(Instant.now()), id);
        }
        jdbc.update("update titles set status=? where id=?", status, id);
        return id;
    }

    private String admin() {
        return "Bearer " + bearerSessions.token("ROLE_ADMIN");
    }

    private ResultActions upload(UUID movieId, String declaredType, String requestId) throws Exception {
        var file = new MockPart("file", "untrusted-name.exe", MP4);
        file.getHeaders().setContentType(MediaType.parseMediaType(declaredType));
        var request =
                multipart("/api/v1/admin/episodes/{episodeId}/video", EpisodeFixtures.episode(jdbc, movieId))
                        .part(file)
                        .header("Authorization", admin());
        if (requestId != null) {
            request.header("X-Request-ID", requestId);
        }
        return mvc.perform(request);
    }

    private ResultActions reviewed(UUID episode, String... conditions) throws Exception {
        var file = new MockPart("file", "episode.mp4", MP4);
        file.getHeaders().setContentType(MediaType.parseMediaType("video/mp4"));
        return mvc.perform(multipart("/api/v1/admin/episodes/{episodeId}/video", episode).part(file)
                .header("Authorization", admin()).header("X-Video-Target-Revision", (Object[]) conditions));
    }

    private UUID draftEpisode() {
        UUID title = UUID.randomUUID();
        UUID episode = UUID.randomUUID();
        var now = Timestamp.from(Instant.now());
        DatabaseFixtures.insertTitle(jdbc, title, "Reviewed", "batch-" + title, "fixture",
                "DRAFT", "TV_SEASON", 2026, now, now);
        movies.add(title);
        EpisodeFixtures.insertEpisode(jdbc, episode, title, 1, "1", "DRAFT", now);
        return episode;
    }

    @Test
    void batchUsesTheRevisionShownOnTheListAndRejectsInvalidOrRepeatedHeaders() throws Exception {
        UUID episode = draftEpisode();
        var page = episodes.list(movies.getFirst(), 0, 20, null);
        var revision = page.items().getFirst().uploadTargetRevision();
        assertThat(revision).matches("[0-9a-f]{64}").isEqualTo(episodes.get(episode).uploadTargetRevision());
        reviewed(episode, "invalid").andExpect(status().isBadRequest());
        reviewed(episode, revision, revision).andExpect(status().isBadRequest());
        verify(storage, never()).put(anyString(), anyString(), any(), anyLong(), anyString());
        reviewed(episode, revision).andExpect(status().isAccepted()).andExpect(jsonPath("$.status").value("QUEUED"));
        var refreshed = episodes.list(movies.getFirst(), 0, 20, page.orderVersion());
        assertThat(refreshed.orderVersion()).isEqualTo(page.orderVersion());
        assertThat(refreshed.items().getFirst().version()).isEqualTo(page.items().getFirst().version());
        assertThat(refreshed.items().getFirst().uploadTargetRevision()).isNotEqualTo(revision);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void batchRejectsChangesAtAdmissionAndAgainAfterTheBodyIsStored(boolean duringPut) throws Exception {
        UUID episode = draftEpisode();
        String revision = episodes.get(episode).uploadTargetRevision();
        if (duringPut) {
            doAnswer(call -> {
                ((InputStream) call.getArgument(2)).readAllBytes();
                jdbc.update("UPDATE episodes SET display_label='2' WHERE id=?", episode);
                return null;
            }).when(storage).put(anyString(), anyString(), any(), anyLong(), anyString());
        } else {
            jdbc.update("UPDATE episodes SET ordinal=2 WHERE id=?", episode);
        }
        reviewed(episode, revision).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VIDEO_TARGET_CHANGED"));
        if (duringPut) {
            var key = ArgumentCaptor.forClass(String.class);
            verify(storage).put(eq("vod-raw"), key.capture(), any(), anyLong(), anyString());
            verify(storage).delete("vod-raw", key.getValue());
        } else {
            verify(storage, never()).put(anyString(), anyString(), any(), anyLong(), anyString());
        }
        verify(publisher, never()).publish(any(), any());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM video_assets WHERE episode_id=?",
                Long.class, episode)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM video_admissions WHERE episode_id=?",
                Long.class, episode)).isZero();
    }

    private long pendingJobs(UUID movieId) {
        Long count =
                jdbc.queryForObject(
                        "select count(*) from encoding_jobs j join video_assets a on a.id=j.video_asset_id"
                                + " where a.episode_id=? and j.status='QUEUED' and j.published_at is null",
                        Long.class,
                        EpisodeFixtures.episode(jdbc, movieId));
        return count == null ? 0 : count;
    }

    @ParameterizedTest
    @ValueSource(strings = {"DRAFT", "PUBLISHED", "ARCHIVED"})
    void onlyDraftAcceptsUploadEvenWhileBrokerPublicationIsPending(String movieStatus) throws Exception {
        when(publisher.publish(any(), any())).thenReturn(new PublishOutcome.TimedOut());
        UUID movieId = movie(movieStatus);
        if (!"DRAFT".equals(movieStatus)) {
            upload(movieId, "video/mp4", "upload.pending_1")
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("VIDEO_DRAFT_REQUIRED"));
            assertThat(pendingJobs(movieId)).isZero();
            verify(storage, never()).put(anyString(), anyString(), any(), anyLong(), anyString());
            return;
        }

        upload(movieId, "video/mp4", "upload.pending_1")
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.status").value("QUEUED"))
                .andExpect(jsonPath("$.videoAssetId").isString())
                .andExpect(jsonPath("$.requestId").doesNotExist());

        assertThat(pendingJobs(movieId)).isEqualTo(1);
        ArgumentCaptor<String> key = ArgumentCaptor.forClass(String.class);
        verify(storage).put(eq("vod-raw"), key.capture(), any(), eq(8L), eq("video/mp4"));
        assertThat(key.getValue()).startsWith(movieId + "/").endsWith(".mp4");
    }

    @Test
    void inFlightUploadIsConflictWithRequestIdAndNoSecondPut() throws Exception {
        UUID movieId = movie("DRAFT");
        upload(movieId, "video/mp4", null).andExpect(status().isAccepted());

        upload(movieId, "video/mp4", "upload.conflict_1")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VIDEO_UPLOAD_IN_PROGRESS"))
                .andExpect(jsonPath("$.requestId").value("upload.conflict_1"));

        verify(storage, times(1)).put(anyString(), anyString(), any(), anyLong(), anyString());
    }

    @Test
    void unsupportedDeclaredTypeIsRejectedBeforeStorage() throws Exception {
        upload(movie("DRAFT"), "text/plain", null)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("UNSUPPORTED_VIDEO_TYPE"))
                .andExpect(jsonPath("$.requestId").isString());

        verify(storage, never()).put(anyString(), anyString(), any(), anyLong(), anyString());
    }

    @Test
    void storageFailureIsUnavailableAndCompensatesThisKeyOnly() throws Exception {
        doThrow(new IOException("storage down"))
                .when(storage)
                .put(anyString(), anyString(), any(), anyLong(), anyString());
        UUID movieId = movie("DRAFT");

        String body =
                upload(movieId, "video/mp4", "upload.storage_1")
                        .andExpect(status().isServiceUnavailable())
                        .andExpect(jsonPath("$.code").value("UPLOAD_STORAGE_UNAVAILABLE"))
                        .andExpect(jsonPath("$.requestId").value("upload.storage_1"))
                        .andReturn()
                        .getResponse()
                        .getContentAsString();

        ArgumentCaptor<String> key = ArgumentCaptor.forClass(String.class);
        verify(storage).put(eq("vod-raw"), key.capture(), any(), anyLong(), anyString());
        verify(storage).delete("vod-raw", key.getValue());
        assertThat(pendingJobs(movieId)).isZero();
        assertThat(body).doesNotContain("vod-raw", key.getValue(), "storage down");
    }

    @Test
    void databaseFailureIsNotAcceptedAndCompensates() throws Exception {
        doThrow(new UploadDatabaseException()).when(jobs).commitNewUpload(any(), any(), any(), any(), any());
        UUID movieId = movie("DRAFT");

        upload(movieId, "video/mp4", null)
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("UPLOAD_DATABASE_ERROR"))
                .andExpect(jsonPath("$.requestId").isString());

        verify(storage).delete(eq("vod-raw"), anyString());
    }

    @Test
    void unconfirmedCommitIsUnknownAndRetainsRaw() throws Exception {
        doThrow(new UploadCommitUnknownException()).when(jobs).commitNewUpload(any(), any(), any(), any(), any());

        upload(movie("DRAFT"), "video/mp4", "upload.unknown_1")
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("UPLOAD_OUTCOME_UNKNOWN"))
                .andExpect(jsonPath("$.requestId").value("upload.unknown_1"));

        verify(storage, never()).delete(anyString(), anyString());
    }

    @Test
    void unexpectedFailureIsGenericInternalError() throws Exception {
        doThrow(new IllegalStateException("bug with vod-raw/key"))
                .when(jobs)
                .commitNewUpload(any(), any(), any(), any(), any());

        String body =
                upload(movie("DRAFT"), "video/mp4", null)
                        .andExpect(status().isInternalServerError())
                        .andExpect(jsonPath("$.code").value("INTERNAL_ERROR"))
                        .andExpect(jsonPath("$.requestId").isString())
                        .andReturn()
                        .getResponse()
                        .getContentAsString();

        assertThat(body).doesNotContain("bug", "vod-raw", "IllegalState");
    }

    @Test
    void unsafeRequestIdIsReplacedNotEchoed() throws Exception {
        String body =
                upload(UUID.randomUUID(), "video/mp4", "bad id/with space")
                        .andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.code").value("EPISODE_NOT_FOUND"))
                        .andReturn()
                        .getResponse()
                        .getContentAsString();

        assertThat(body).doesNotContain("bad id");
        assertThat(body).containsPattern("\"requestId\":\"[0-9a-f-]{36}\"");
    }
}
