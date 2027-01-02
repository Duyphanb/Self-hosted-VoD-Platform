package com.vodplatform.common.vietsub;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.vodplatform.auth.security.AccessTokenAuthenticationConverter.AdminSession;
import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.common.support.*;
import com.vodplatform.shared.storage.ObjectStorage;
import com.vodplatform.shared.storage.StoredObject;
import java.io.ByteArrayInputStream;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class ActivationIntegrationTests implements PostgresTestDatabase {
    @Autowired JdbcTemplate db;
    @Autowired MockMvc mvc;
    @Autowired ActivationService activation;
    @Autowired PublicationService publicationService;
    final UUID other = UUID.randomUUID();
    @MockitoBean ObjectStorage storage;
    @RegisterExtension final BearerSessionFixture sessions = new BearerSessionFixture();
    final UUID title = UUID.randomUUID(), id = UUID.randomUUID();
    final UUID adminId = UUID.randomUUID();
    String admin;
    UUID episode;

    @BeforeEach
    void setup() throws Exception {
        Timestamp now = Timestamp.from(Instant.now());
        DatabaseFixtures.insertTitle(db, title, "Vietsub", "vi-" + title, "test", "DRAFT", "MOVIE", null, now, now);
        episode = EpisodeFixtures.addFilmEpisode(db, title);
        String email = adminId + "@example.test";
        DatabaseFixtures.insertUser(db, adminId, email, "unused", "fixture", now);
        db.update("insert into user_roles select ?,id from roles where name='ROLE_ADMIN'", adminId);
        admin = "Bearer " + sessions.tokenFor(adminId, email, "ROLE_ADMIN");
        byte[] playlist = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.000,\nsegments/seg_00000.ts\n#EXT-X-ENDLIST\n".getBytes();
        when(storage.get(anyString(), anyString())).thenAnswer(call ->
                new StoredObject(new ByteArrayInputStream(playlist), playlist.length));
        for (var asset : List.of(id, other)) {
            DatabaseFixtures.insertAsset(db, asset, episode, "READY", 6, "fixture", asset.toString(), "vod-hls",
                    "video-assets/" + asset + "/attempt-1/master.m3u8", now, now);
            DatabaseFixtures.approveCandidate(db, asset, adminId, 1);
        }
    }

    @AfterEach
    void cleanup() {
        DatabaseFixtures.removeRelease(db, id);
        DatabaseFixtures.removeRelease(db, other);
        EpisodeFixtures.removeTitle(db, title);
        DatabaseFixtures.removeUser(db, adminId);
    }

    private String route(UUID asset) {
        return "/api/v1/admin/video-assets/" + asset + "/activation";
    }

    private String confirm(UUID asset, String cut) throws Exception {
        var result = mvc.perform(get(route(asset)).param("timeline", cut).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.reasons").isEmpty())
                .andReturn().getResponse();
        return SubtitleService.JSON.readTree(result.getContentAsByteArray()).get("confirmation").toString();
    }

    private org.springframework.test.web.servlet.ResultActions submit(UUID asset, String request) throws Exception {
        return mvc.perform(post(route(asset)).header("Authorization", admin)
                .contentType("application/json").content(request));
    }

    private String apply(UUID asset, String request, String generation) throws Exception {
        var result = submit(asset, request).andExpect(status().isOk())
                .andExpect(jsonPath("$.activeVideoAssetId").value(asset.toString()))
                .andExpect(jsonPath("$.episodeId").value(episode.toString()))
                .andExpect(jsonPath("$.activationGeneration").value(generation))
                .andReturn().getResponse();
        return SubtitleService.JSON.readTree(result.getContentAsByteArray()).get("timelineId").asString();
    }

    @Test
    void markerEditsKeepTheConfirmedSnapshotAndProtectAgainstStaleConfirmation() throws Exception {
        String path = "/api/v1/admin/video-assets/" + id + "/markers";
        mvc.perform(get(path).header("Authorization", admin))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.revision").value("0"))
                .andExpect(jsonPath("$.playableEndMs").value(6000))
                .andExpect(jsonPath("$.draft").doesNotExist())
                .andExpect(jsonPath("$.confirmed").doesNotExist());
        String draft = """
                {"attempt":"1","activationGeneration":"0","revision":"0","chapters":[]}
                """;
        mvc.perform(put(path).header("Authorization", admin).contentType("application/json").content(draft))
                .andExpect(status().isOk()).andExpect(jsonPath("$.draft.chapters").isEmpty())
                .andExpect(jsonPath("$.confirmed").doesNotExist()).andExpect(jsonPath("$.revision").value("1"));
        String confirmEmpty = """
                {"attempt":"1","activationGeneration":"0","revision":"1"}
                """;
        submitMarkers(path + "/confirm", confirmEmpty).andExpect(status().isOk())
                .andExpect(jsonPath("$.confirmed.chapters").isEmpty())
                .andExpect(jsonPath("$.draft").doesNotExist()).andExpect(jsonPath("$.revision").value("2"));
        String replacement = """
                {"attempt":"1","activationGeneration":"0","revision":"2","chapters":[{"timeMs":0,"label":"Mở đầu"}]}
                """;
        mvc.perform(put(path).header("Authorization", admin).contentType("application/json").content(replacement))
                .andExpect(status().isOk()).andExpect(jsonPath("$.confirmed.chapters").isEmpty())
                .andExpect(jsonPath("$.draft.chapters[0].label").value("Mở đầu"));
        submitMarkers(path + "/confirm", confirmEmpty).andExpect(status().isConflict());
        mvc.perform(get(path).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value("3"))
                .andExpect(jsonPath("$.confirmed.chapters").isEmpty());
    }

    private org.springframework.test.web.servlet.ResultActions submitMarkers(String path, String body)
            throws Exception {
        return mvc.perform(post(path).header("Authorization", admin).contentType("application/json").content(body));
    }


    private String markers(UUID asset) {
        return "/api/v1/admin/video-assets/" + asset + "/markers";
    }

    private String binding(int generation, int revision) {
        return """
                {"attempt":"1","activationGeneration":"%d","revision":"%d"}
                """.formatted(generation, revision).strip();
    }

    private void draft(UUID asset, int generation, int revision, String points) throws Exception {
        String body = binding(generation, revision).replace("}", ",\"chapters\":" + points + "}");
        mvc.perform(put(markers(asset)).contentType("application/json").header("Authorization", admin).content(body))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(Integer.toString(revision + 1)));
    }

    @Test
    void carriesTheConfirmedSetOnlyAndBlocksChangedBindingsAndTargetDrafts() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        String stale = confirm(other, "SAME");
        draft(id, 1, 0, "[{\"label\":\"Mở đầu\",\"timeMs\":5100}]");
        submit(other, stale).andExpect(status().isConflict());
        submitMarkers(markers(id) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        draft(id, 1, 2, "[]");
        String fresh = confirm(other, "SAME");
        assertThat(fresh).contains("\"expectedMarkerEffect\":\"COPY\"");
        apply(other, fresh, "2");
        mvc.perform(get(markers(other)).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.origin").value("CARRIED"))
                .andExpect(jsonPath("$.confirmed.chapters[0].timeMs").value(5100))
                .andExpect(jsonPath("$.draft").doesNotExist());
        mvc.perform(get(route(id)).param("timeline", "NEW").header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.reasons[0]").value("ACTIVATION_CONFLICT"));
        submitMarkers(markers(id) + "/discard", binding(1, 3)).andExpect(status().isConflict());
        submitMarkers(markers(id) + "/discard", binding(2, 3)).andExpect(status().isOk())
                .andExpect(jsonPath("$.revision").value("4")).andExpect(jsonPath("$.confirmed.revision").value("1"));
        apply(id, confirm(id, "NEW"), "3");
        String drop = confirm(other, "NEW");
        assertThat(drop).contains("\"expectedMarkerEffect\":\"DROP\"");
        apply(other, drop, "4");
        mvc.perform(get(markers(other)).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.confirmed").doesNotExist())
                .andExpect(jsonPath("$.confirmedRevision").value("2"));
        mvc.perform(get(markers(id)).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.origin").value("OWN"));
    }

    @Test
    void keepsExplicitEmptyOwnAndRejectsCarryBeyondVerifiedEndAtomically() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        draft(id, 1, 0, "[{\"timeMs\":5900,\"label\":\"Kết\"}]");
        submitMarkers(markers(id) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        String tooLong = confirm(other, "SAME");
        byte[] shortCut = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:5.899,\nsegments/a.ts\n#EXT-X-ENDLIST\n".getBytes();
        when(storage.get("vod-hls", "video-assets/" + other + "/attempt-1/master.m3u8"))
                .thenAnswer(call -> new StoredObject(new ByteArrayInputStream(shortCut), shortCut.length));
        submit(other, tooLong).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACTIVATION_CARRY_INVALID"));
        assertThat(db.queryForObject("SELECT active_video_asset_id FROM episodes WHERE id=?", UUID.class, episode))
                .isEqualTo(id);
        draft(other, 1, 0, "[]");
        submitMarkers(markers(other) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        String own = confirm(other, "SAME");
        assertThat(own).contains("\"expectedMarkerEffect\":\"KEEP\"");
        apply(other, own, "2");
        mvc.perform(get(markers(other)).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.confirmed.chapters").isEmpty())
                .andExpect(jsonPath("$.origin").value("OWN"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"SAME", "NEW"})
    void removesStaleCarryUnderAnExplicitOwnSetWithoutChangingItsPublicVersion(String choice) throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        draft(id, 1, 0, "[{\"timeMs\":100,\"label\":\"Nguồn\"}]");
        submitMarkers(markers(id) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        draft(other, 1, 0, "[]");
        submitMarkers(markers(other) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        db.update("""
                UPDATE video_marker_sets SET revision=revision+1,source_asset_id=?,source_revision=1,
                    source_attempt=1,carried=(SELECT own FROM video_marker_sets WHERE asset_id=?) WHERE asset_id=?
                """, id, id, other);
        String plan = confirm(other, choice);
        assertThat(plan).contains("\"expectedMarkerEffect\":\"DROP\"");
        apply(other, plan, "2");
        assertThat(db.queryForObject("""
                SELECT own='{"chapters":[]}'::jsonb AND carried IS NULL AND source_asset_id IS NULL
                   AND revision=4 AND confirmed_revision=1 FROM video_marker_sets WHERE asset_id=?
                """, Boolean.class, other)).isTrue();
    }

    @Test
    void readsEachReadyInventoryFromItsOwnAssetAndNeverTreatsTextAsExtracted() throws Exception {
        for (UUID asset : List.of(id, other)) {
            String codec = asset.equals(id) ? "subrip" : "mov_text";
            db.update("""
                    UPDATE video_assets SET source_streams=jsonb_build_array(jsonb_build_object(
                      'type','SUBTITLE','codec',?::text,'language','vie','index',3,
                      'reason','TEXT_SUBTITLE','outcome','DROPPED')) WHERE id=?
                    """, codec, asset);
        }
        apply(id, confirm(id, "NEW"), "1");
        for (UUID asset : List.of(id, other)) {
            mvc.perform(get(markers(asset)).header("Authorization", admin)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.sourceStreams[0].codec").value(asset.equals(id) ? "subrip" : "mov_text"))
                    .andExpect(jsonPath("$.sourceStreams[0].outcome").value("DROPPED"))
                    .andExpect(jsonPath("$.active").value(asset.equals(id)))
                    .andExpect(jsonPath("$.draft").doesNotExist())
                    .andExpect(jsonPath("$.confirmed").doesNotExist());
        }
    }

    @Test
    void previewsCopyWithoutWritingAndRejectsInvalidOffsetsAndReplay() throws Exception {
        draft(id, 0, 0, "[{\"timeMs\":100,\"label\":\"Đầu\"}]");
        submitMarkers(markers(id) + "/confirm", binding(0, 1)).andExpect(status().isOk());
        String identity = """
                {"videoAssetId":"%s","titleId":"%s","episodeId":"%s","orderVersion":"%s",
                 "attempt":"1","activationGeneration":"0","revision":"%s"}
                """;
        String order = db.queryForObject("SELECT episode_order_version::text FROM titles WHERE id=?", String.class, title);
        String body = """
                {"source":%s,"target":%s,"offsetMs":-100}
                """.formatted(identity.formatted(id, title, episode, order, 2),
                        identity.formatted(other, title, episode, order, 0));
        for (int offset : List.of(0, 5899)) {
            submitMarkers(markers(other) + "/copy-plan", body.replace("-100", Integer.toString(offset)))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.chapters[0].timeMs").value(offset + 100));
        }
        submitMarkers(markers(other) + "/copy-plan", body.replaceFirst(title.toString(), UUID.randomUUID().toString()))
                .andExpect(status().isBadRequest());
        submitMarkers(markers(other) + "/copy-plan", body.replace(title.toString(), UUID.randomUUID().toString()))
                .andExpect(status().isConflict());
        submitMarkers(markers(other) + "/copy-plan", body).andExpect(status().isOk())
                .andExpect(jsonPath("$.chapters[0].timeMs").value(0));
        for (String bad : List.of("-101", "5900", "9223372036854775807")) {
            submitMarkers(markers(other) + "/copy", body.replace("-100", bad)).andExpect(status().isBadRequest());
        }
        submitMarkers(markers(other) + "/copy", body).andExpect(status().isOk())
                .andExpect(jsonPath("$.draft.chapters[0].timeMs").value(0))
                .andExpect(jsonPath("$.confirmed").doesNotExist());
        submitMarkers(markers(other) + "/copy", body).andExpect(status().isConflict());
        String currentDraft = body.replace("\"revision\":\"0\"", "\"revision\":\"1\"");
        submitMarkers(markers(other) + "/copy-plan", currentDraft).andExpect(status().isConflict());
        submitMarkers(markers(other) + "/confirm", binding(0, 1)).andExpect(status().isOk());
        String own = body.replace("\"revision\":\"0\"", "\"revision\":\"2\"");
        submitMarkers(markers(other) + "/copy-plan", own).andExpect(status().isConflict());
        submitMarkers(markers(other) + "/copy", own).andExpect(status().isConflict());
        mvc.perform(get(markers(other)).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.origin").value("OWN")).andExpect(jsonPath("$.draft").doesNotExist());
    }

    @Test
    void unreadablePlaylistAllowsReadingAndDiscardingButNeverPublishingOrSavingTimes() throws Exception {
        draft(id, 0, 0, "[]");
        when(storage.get(anyString(), anyString())).thenThrow(new java.io.IOException());
        mvc.perform(get(markers(id)).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.playableEndMs").doesNotExist()).andExpect(jsonPath("$.draft").exists());
        submitMarkers(markers(id) + "/confirm", binding(0, 1)).andExpect(status().isConflict());
        String body = binding(0, 1).replace("}", ",\"chapters\":[]}");
        mvc.perform(put(markers(id)).header("Authorization", admin).contentType("application/json").content(body))
                .andExpect(status().isConflict());
        submitMarkers(markers(id) + "/discard", binding(0, 1)).andExpect(status().isOk())
                .andExpect(jsonPath("$.confirmed").doesNotExist()).andExpect(jsonPath("$.draft").doesNotExist());
    }

    @Test
    void validatesWholeInputAndRequiresCurrentAdminBeforeLookup() throws Exception {
        mvc.perform(get(markers(UUID.randomUUID()))).andExpect(status().isUnauthorized())
                .andExpect(header().string("Cache-Control", "no-store"));
        String good = binding(0, 0).replace("}", ",\"chapters\":[{\"timeMs\":0,\"label\":\"A\"}]}");
        for (String bad : List.of(good.replace("\"timeMs\":0", "\"timeMs\":0,\"timeMs\":1"),
                good.replace(":0,", ":0.0,"), good.replace(":0,", ":6000,"), good.replace(":0,", ":false,"),
                good.replace("\"A\"", "\"<b>\""), good + "{}", good.replace("chapters", "other"))) {
            mvc.perform(put(markers(id)).contentType("application/json").header("Authorization", admin).content(bad))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        mvc.perform(put(markers(id)).contentType("application/json").header("Authorization", admin)
                .content(new byte[262145])).andExpect(status().is(413));
        assertThat(db.queryForObject("SELECT count(*) FROM video_marker_sets WHERE asset_id=?", Integer.class, id))
                .isZero();
        db.update("DELETE FROM user_roles WHERE user_id=?", adminId);
        mvc.perform(get(markers(UUID.randomUUID())).header("Authorization", admin))
                .andExpect(status().isForbidden()).andExpect(header().string("Cache-Control", "no-store"));
    }

    @Test
    void firstSelectionAndPublicRoundTripProtectCutsAndBindEvenAnAbaSwitch() throws Exception {
        String first = confirm(id, "NEW");
        String timeline = apply(id, first, "1");
        assertThat(db.queryForObject("select status from titles where id=?", String.class, title)).isEqualTo("DRAFT");
        submit(id, first).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ACTIVATION_CONFLICT"));
        db.update("update titles set status='PUBLISHED' where id=?", title);
        assertThat(db.queryForObject("select asset_id from released_episode_assets where episode_id=?",
                UUID.class, episode)).isEqualTo(id);
        String replacement = confirm(other, "SAME");
        assertThat(apply(other, replacement, "2")).isEqualTo(timeline);
        assertThat(apply(id, confirm(id, "NEW"), "3")).isNotEqualTo(timeline);
        submit(other, replacement).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACTIVATION_CONFLICT"));
        assertThat(db.queryForObject("select asset_id from released_episode_assets where episode_id=?",
                UUID.class, episode)).isEqualTo(id);
    }

    @Test
    void viewerSeesOnlyTheConfirmedSnapshotOfTheReleasedAttempt() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        db.update("update titles set status='PUBLISHED' where id=?", title);
        String path = "/api/v1/episodes/" + episode + "/playback";
        draft(id, 1, 0, "[{\"label\":\"Only confirmed\",\"timeMs\":1500}]");
        mvc.perform(get(path).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.attempt").value("1")).andExpect(jsonPath("$.markerRevision").value("0"))
                .andExpect(jsonPath("$.markers").doesNotHaveJsonPath());
        submitMarkers(markers(id) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        draft(id, 1, 2, "[]");
        var response = mvc.perform(get(path).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.markers.revision").value("1"))
                .andExpect(jsonPath("$.markers.chapters[0].label").value("Only confirmed"))
                .andExpect(jsonPath("$.markers.opening").doesNotHaveJsonPath()).andReturn().getResponse();
        assertThat(response.getContentAsString()).doesNotContain("draft", "sourceAssetId", "chapterCandidates");
        apply(other, confirm(other, "SAME"), "2");
        mvc.perform(get(path).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.videoAssetId").value(other.toString()))
                .andExpect(jsonPath("$.markerRevision").value("1"))
                .andExpect(jsonPath("$.markers.chapters[0].timeMs").value(1500));
        submitMarkers(markers(id) + "/confirm", binding(2, 3)).andExpect(status().isOk());
        apply(id, confirm(id, "NEW"), "3");
        mvc.perform(get(path).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.activationGeneration").value("3"))
                .andExpect(jsonPath("$.markerRevision").value("2"))
                .andExpect(jsonPath("$.markers.revision").value("2"))
                .andExpect(jsonPath("$.markers.chapters").isEmpty());
    }

    @Test
    void positionFollowsCutButAStaleSaveCannotSurviveAba() throws Exception {
        String timeline = apply(id, confirm(id, "NEW"), "1");
        db.update("update titles set status='PUBLISHED' where id=?", title);
        String path = "/api/v1/episodes/" + episode;
        String body = """
                {"videoAssetId":"%s","currentSeconds":3,"finished":false,
                 "activationGeneration":"1","progressGeneration":0}
                """.formatted(id);
        mvc.perform(put(path + "/progress").header("Authorization", admin)
                .contentType("application/json").content(body)).andExpect(status().isOk());
        apply(other, confirm(other, "SAME"), "2");
        mvc.perform(get(path + "/playback").header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.timelineId").value(timeline))
                .andExpect(jsonPath("$.resumeSeconds").value(3)).andExpect(jsonPath("$.activationGeneration").value("2"));
        apply(id, confirm(id, "NEW"), "3");
        mvc.perform(get(path + "/playback").header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.resumeSeconds").value(0)).andExpect(jsonPath("$.progressGeneration").value(0));
        mvc.perform(put(path + "/progress").header("Authorization", admin)
                .contentType("application/json").content(body)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VIDEO_ASSET_NOT_CURRENT"));
        mvc.perform(put(path + "/progress").header("Authorization", admin).contentType("application/json")
                .content(body.replace("\"activationGeneration\":\"1\",", ""))).andExpect(status().isBadRequest());
        assertThat(db.queryForObject("select current_seconds from playback_progress where episode_id=?",
                Integer.class, episode)).isEqualTo(3);
        assertThat(db.queryForObject("select count(*) from watch_history where episode_id=?", Integer.class, episode))
                .isOne();
    }

    @Test
    void rejectsMissingChoiceMalformedBindingAndObsoleteContext() throws Exception {
        mvc.perform(get(route(id)).header("Authorization", admin)).andExpect(status().isBadRequest());
        mvc.perform(get(route(id)).param("timeline", "SAME").header("Authorization", admin))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reasons[0]").value("VIDEO_ASSET_NOT_ACTIVATABLE"));
        String first = confirm(id, "NEW");
        submit(id, first.replace("\"active\":null,", "")).andExpect(status().isBadRequest());
        submit(id, "{\"extra\":1," + first.substring(1)).andExpect(status().isBadRequest());
        submit(other, first).andExpect(status().isBadRequest());
        db.update("update titles set edit_version=edit_version+1 where id=?", title);
        submit(id, first).andExpect(status().isConflict());
        assertThat(db.queryForObject("select activation_generation from episodes where id=?", Long.class, episode))
                .isZero();
    }

    @Test
    void firstSelectionRequiresIndependentApprovalAndCurrentAdmin() throws Exception {
        String first = confirm(id, "NEW");
        DatabaseFixtures.removeRelease(db, id);
        submit(id, first).andExpect(status().isConflict());
        mvc.perform(get(route(id)).param("timeline", "NEW").header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.reasons[0]").value("VIETSUB_REQUIRED"));
        mvc.perform(get(route(UUID.randomUUID())).param("timeline", "NEW")).andExpect(status().isUnauthorized());
        db.update("delete from user_roles where user_id=?", adminId);
        submit(id, first).andExpect(status().isForbidden());
    }

    private String titleRoute() {
        return "/api/v1/admin/titles/" + title;
    }

    private Map<String,Object> publication(String scope, UUID child) throws Exception {
        var query = get(titleRoute() + "/publication").param("scope", scope).header("Authorization", admin);
        if (child != null) query.param("episodeId", child.toString());
        var response = mvc.perform(query).andExpect(status().isOk()).andReturn().getResponse();
        var plan = SubtitleService.JSON.readTree(response.getContentAsByteArray());
        var data = new LinkedHashMap<String,Object>();
        data.put("scope", scope);
        data.put("expectedTitleVersion", plan.get("titleVersion").asString());
        data.put("expectedOrderVersion", plan.get("orderVersion").asString());
        data.put("expectedStatus", "DRAFT");
        data.put("publicationSnapshot", plan.get("publicationSnapshot").asString());
        if (child != null || "MOVIE".equals(plan.get("type").asString())) {
            var row = plan.get("episodes").get(0);
            var binding = new LinkedHashMap<String,Object>();
            for (var field : List.of("episodeId", "ordinal", "episodeStatus", "episodeVersion", "activeVideoAssetId",
                    "activationGeneration", "attempt", "setRevision", "reviewRevision")) binding.put(field, row.get(field));
            data.put("episode", binding);
        }
        return data;
    }

    private org.springframework.test.web.servlet.ResultActions send(String route, Map<String,Object> input)
            throws Exception {
        return mvc.perform(post(titleRoute() + route).header("Authorization", admin)
                .contentType("application/json").content(SubtitleService.JSON.writeValueAsBytes(input)));
    }

    @Test
    void aMoviePublicationConfirmsExactlyOneSelectionAndCannotBeReplayed() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        var old = publication("TITLE", null);
        apply(other, confirm(other, "NEW"), "2");
        send("/publish", old).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PUBLICATION_CONFLICT"));
        var input = publication("TITLE", null);
        input.put("title", "must not update");
        send("/publish", input).andExpect(status().isBadRequest());
        input.remove("title");
        send("/publish", input).andExpect(status().isOk()).andExpect(jsonPath("$.version").value("1"))
                .andExpect(jsonPath("$.id").value(title.toString()));
        send("/publish", input).andExpect(status().isConflict());
        assertThat(db.queryForObject("select edit_version from titles where id=?", Long.class, title)).isOne();
    }

    private void draftSeries() {
        db.update("update titles set content_type='TV_SEASON',expected_episode_count=2 where id=?", title);
        db.update("update episodes set status='DRAFT' where id=?", episode);
    }

    @Test
    void openSeriesShellThenOneDraftWithoutPublishingItsSibling() throws Exception {
        draftSeries();
        UUID second = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(db, second, title, 2, "2", "DRAFT", null);
        apply(id, confirm(id, "NEW"), "1");
        var child = publication("EPISODE", episode);
        send("/publish", child).andExpect(status().isConflict());
        send("/publish", publication("TITLE", null)).andExpect(status().isOk());
        send("/publish", child).andExpect(status().isConflict());
        send("/publish", publication("EPISODE", episode)).andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(episode.toString()));
        assertThat(db.queryForObject("select status from episodes where id=?", String.class, second)).isEqualTo("DRAFT");
        assertThat(db.queryForObject("select first_playable_at is not null from episodes where id=?",
                Boolean.class, episode)).isTrue();
    }

    @Test
    void hiddenChildrenStayInTheConversionGuardAndNoVideoIsRequired() throws Exception {
        draftSeries();
        DatabaseFixtures.removeAssets(db, episode);
        Map<String,Object> input = Map.of("confirmed", true, "expectedTitleVersion", "0", "expectedOrderVersion", "0",
                "episodeId", episode, "expectedEpisodeVersion", "0", "expectedEpisodeStatus", "DRAFT");
        UUID hidden = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(db, hidden, title, 2, "2", "ARCHIVED", null);
        send("/convert-to-movie", input).andExpect(status().isConflict());
        db.update("delete from episodes where id=?", hidden);
        send("/convert-to-movie", input).andExpect(status().isNoContent());
        send("/convert-to-movie", input).andExpect(status().isConflict());
        assertThat(db.queryForObject("""
                select t.content_type='MOVIE' and t.status='DRAFT' and t.expected_episode_count is null
                    and e.status='PUBLISHED' and t.edit_version=1 and e.edit_version=1 and t.episode_order_version=0
                    and e.first_playable_at is null and t.first_playable_at is null and e.active_video_asset_id is null
                from titles t join episodes e on e.title_id=t.id where e.id=?
                """, Boolean.class, episode)).isTrue();
    }

    private UsernamePasswordAuthenticationToken actor() {
        var principal = new AuthenticatedUserPrincipal(adminId, adminId + "@example.test", List.of("ROLE_ADMIN"));
        var auth = UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of());
        auth.setDetails(new AdminSession(db.queryForObject(
                "select id from auth_sessions where user_id=?", UUID.class, adminId), 0));
        return auth;
    }

    // Hold the first lock until both independent requests are queued in the intended order.
    // The second backend may wait behind the first backend's tuple lock, not directly on us.
    private static void waitForQueue(Connection gate, int count) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(12);
        try (var statement = gate.createStatement()) {
            do {
                try (var result = statement.executeQuery("""
                        WITH RECURSIVE blocked(pid) AS (
                            SELECT pg_backend_pid()
                            UNION
                            SELECT l.pid FROM pg_locks l JOIN blocked b ON b.pid=ANY(pg_blocking_pids(l.pid))
                            WHERE NOT l.granted
                        ) SELECT count(*)-1 FROM blocked
                        """)) {
                    result.next();
                    if (result.getInt(1) >= count) return;
                }
                Thread.sleep(15);
            } while (System.nanoTime() < deadline);
        }
        fail("Expected " + count + " waiting database requests");
    }

    private static void lock(Connection gate, UUID key, boolean parent) throws SQLException {
        String table = parent ? "titles" : "episodes";
        try (var statement = gate.prepareStatement("select id from " + table + " where id=? for no key update")) {
            statement.setObject(1, key);
            assertThat(statement.executeQuery().next()).isTrue();
        }
    }

    private void race(boolean parent, Callable<Integer> first, Callable<Integer> second, int last) throws Exception {
        try (var pool = Executors.newFixedThreadPool(2); var gate = db.getDataSource().getConnection()) {
            gate.setAutoCommit(false);
            try {
                lock(gate, parent ? title : episode, parent);
                var a = pool.submit(first);
                waitForQueue(gate, 1);
                var b = pool.submit(second);
                waitForQueue(gate, 2);
                gate.commit();
                assertThat(a.get(15, TimeUnit.SECONDS)).isEqualTo(200);
                assertThat(b.get(15, TimeUnit.SECONDS)).isEqualTo(last);
            } finally {
                gate.rollback();
            }
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void publicationAndActivationSerializeInBothOrders(boolean publishFirst) throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        String replace = confirm(other, "NEW");
        var plan = publication("TITLE", null);
        Callable<Integer> publish = () -> send("/publish", plan).andReturn().getResponse().getStatus();
        Callable<Integer> activate = () -> submit(other, replace).andReturn().getResponse().getStatus();
        race(true, publishFirst ? publish : activate, publishFirst ? activate : publish, 409);
        var row = db.queryForMap("""
                select t.status, t.first_playable_source, e.first_playable_kind, e.active_video_asset_id
                from episodes e join titles t on t.id=e.title_id where e.id=?
                """, episode);
        assertThat(row.get("status")).isEqualTo(publishFirst ? "PUBLISHED" : "DRAFT");
        assertThat(row.get("active_video_asset_id")).isEqualTo(publishFirst ? id : other);
        assertThat(row.get("first_playable_source")).isEqualTo(publishFirst ? "LIVE" : null);
        assertThat(row.get("first_playable_kind")).isEqualTo(publishFirst ? "LAUNCH" : null);
        if (!publishFirst) send("/publish", publication("TITLE", null)).andExpect(status().isOk());
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2, 3})
    void progressAndActivationFenceFirstAndExistingRows(int scenario) throws Exception {
        boolean saveFirst = (scenario & 1) == 0;
        boolean existing = scenario >= 2;
        String original = apply(id, confirm(id, "NEW"), "1");
        send("/publish", publication("TITLE", null)).andExpect(status().isOk());
        String replace = confirm(other, "NEW");
        String path = "/api/v1/episodes/" + episode;
        String body = """
                {"videoAssetId":"%s","currentSeconds":3,"finished":false,
                 "activationGeneration":"1","progressGeneration":0}
                """.formatted(id);
        if (existing) mvc.perform(put(path + "/progress").header("Authorization", admin)
                .contentType("application/json").content(body.replace(":3,", ":1,"))).andExpect(status().isOk());
        Callable<Integer> save = () -> mvc.perform(put(path + "/progress").header("Authorization", admin)
                .contentType("application/json").content(body)).andReturn().getResponse().getStatus();
        Callable<Integer> activate = () -> submit(other, replace).andReturn().getResponse().getStatus();
        race(false, saveFirst ? save : activate, saveFirst ? activate : save, saveFirst ? 200 : 409);
        var position = db.queryForList("select current_seconds from playback_progress where episode_id=?",
                Integer.class, episode);
        assertThat(position).isEqualTo(saveFirst ? List.of(3) : existing ? List.of(1) : List.of());
        String cut = db.queryForObject("select timeline_id::text from video_assets where id=?", String.class, other);
        assertThat(cut).isNotEqualTo(original);
        assertThat(apply(id, confirm(id, "SAME"), "3")).isEqualTo(cut);
        mvc.perform(get(path + "/playback").header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.resumeSeconds").value(0));
        assertThat(save.call()).isEqualTo(409);
    }

    @Test
    void threeRealDeadlocksExhaustTheActivationBudgetWithoutAnUnconfirmedSwitch() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        var request = activation.plan(other, Activation.Timeline.NEW).confirmation();
        var adminActor = actor();
        try (var pool = Executors.newSingleThreadExecutor(); var gate = db.getDataSource().getConnection()) {
            gate.setAutoCommit(false);
            try (var statement = gate.createStatement()) {
                // Only the test peer delays its detector so the request discovers each real cycle.
                statement.execute("SET LOCAL deadlock_timeout='12s'");
                statement.execute("SET LOCAL lock_timeout='15s'");
                lock(gate, episode, false);
                var future = pool.submit(() -> activation.activate(other, request, adminActor));
                for (int attempt = 0; attempt < 3; attempt++) {
                    waitForQueue(gate, 1);
                    var savepoint = gate.setSavepoint();
                    lock(gate, title, true);
                    gate.rollback(savepoint);
                }
                assertThatThrownBy(() -> future.get(5, TimeUnit.SECONDS)).hasRootCauseInstanceOf(SQLException.class)
                        .rootCause().satisfies(t -> assertThat(((SQLException) t).getSQLState()).isEqualTo("40P01"));
            } finally {
                gate.rollback();
            }
        }
        assertThat(db.queryForObject("select activation_generation from episodes where id=?", Long.class, episode))
                .isOne();
        assertThat(db.queryForObject("select timeline_id from video_assets where id=?", UUID.class, other)).isNull();
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2, 3})
    void markerEditsAndSwitchSerializeAgainstBothBindings(int scenario) throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        boolean source = scenario < 2;
        boolean switchFirst = scenario % 2 == 0;
        if (source) draft(id, 1, 0, "[]");
        String plan = confirm(other, "SAME");
        Callable<Integer> activate = () -> submit(other, plan).andReturn().getResponse().getStatus();
        String body = binding(1, 0).replace("}", ",\"chapters\":[]}");
        Callable<Integer> edit = () -> (source ? submitMarkers(markers(id) + "/confirm", binding(1, 1))
                : mvc.perform(put(markers(other)).contentType("application/json")
                        .header("Authorization", admin).content(body))).andReturn().getResponse().getStatus();
        race(true, switchFirst ? activate : edit, switchFirst ? edit : activate, 409);
        assertThat(db.queryForObject("SELECT active_video_asset_id FROM episodes WHERE id=?", UUID.class, episode))
                .isEqualTo(switchFirst ? other : id);
        var actual = mvc.perform(get(markers(source ? id : other)).header("Authorization", admin))
                .andExpect(status().isOk());
        actual.andExpect(jsonPath("$.revision").value(Integer.toString((source ? 1 : 0) + (switchFirst ? 0 : 1))));
        if (source && switchFirst) actual.andExpect(jsonPath("$.draft.chapters").isEmpty());
        if (!source && !switchFirst) actual.andExpect(jsonPath("$.confirmed").doesNotExist());
    }

    @Test
    void doubleConfirmOnPublishedAssetKeepsPublicationAndReview() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        send("/publish", publication("TITLE", null)).andExpect(status().isOk());
        String history = "SELECT to_jsonb(h)::text FROM vietsub_history h WHERE asset_id=? ORDER BY revision";
        var before = db.queryForList(history, id);
        draft(id, 1, 0, "[]");
        Callable<Integer> approve = () -> submitMarkers(markers(id) + "/confirm", binding(1, 1))
                .andReturn().getResponse().getStatus();
        race(true, approve, approve, 409);
        mvc.perform(get(markers(id)).header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.confirmedRevision").value("1"))
                .andExpect(jsonPath("$.activationGeneration").value("1"));
        assertThat(db.queryForObject("SELECT status FROM titles WHERE id=?", String.class, title)).isEqualTo("PUBLISHED");
        assertThat(db.queryForList(history, id)).containsExactlyElementsOf(before);
    }

    @Test
    void abortAtCommitRestoresPublicationMarkersAndSelection() throws Exception {
        apply(id, confirm(id, "NEW"), "1");
        draft(id, 1, 0, "[]");
        submitMarkers(markers(id) + "/confirm", binding(1, 1)).andExpect(status().isOk());
        var adminActor = actor();
        var request = activation.plan(other, Activation.Timeline.SAME).confirmation();
        assertThat(request.expectedMarkerEffect().toString()).isEqualTo("COPY");
        var publish = SubtitleService.JSON.convertValue(publication("TITLE", null), PublicationService.Confirmation.class);
        db.execute("""
                create function fail_release_commit() returns trigger language plpgsql as $$
                begin raise exception 'test release rollback' using errcode='23514'; end $$
                """);
        try {
            db.execute("""
                    create constraint trigger fail_switch after update of active_video_asset_id on episodes
                    deferrable initially deferred for each row execute function fail_release_commit()
                    """);
            db.execute("""
                    create constraint trigger fail_publish after update of status on titles
                    deferrable initially deferred for each row execute function fail_release_commit()
                    """);
            assertThatThrownBy(() -> activation.activate(other, request, adminActor))
                    .hasStackTraceContaining("test release rollback");
            assertThatThrownBy(() -> publicationService.publish(title, publish, adminActor))
                    .hasStackTraceContaining("test release rollback");
        } finally {
            db.execute("drop trigger if exists fail_switch on episodes");
            db.execute("drop trigger if exists fail_publish on titles");
            db.execute("drop function fail_release_commit()");
        }
        assertThat(db.queryForObject("SELECT count(*) FROM video_marker_sets WHERE asset_id=?", Integer.class, other))
                .isZero();
        assertThat(db.queryForObject("""
                select t.status='DRAFT' and t.edit_version=0 and t.first_playable_at is null
                       and e.first_playable_at is null and e.active_video_asset_id=? and e.activation_generation=1
                       and a.timeline_id is null
                from titles t join episodes e on e.title_id=t.id join video_assets a on a.episode_id=e.id
                where t.id=? and a.id=?
                """, Boolean.class, id, title, other)).isTrue();
    }

    @Test
    void inventoryAndBothMediaRoutesKeepAnOlderSelectionSeparateFromACandidateAndRetirement() throws Exception {
        apply(other, confirm(other, "NEW"), "1");
        apply(id, confirm(id, "NEW"), "2");
        send("/publish", publication("TITLE", null)).andExpect(status().isOk());
        var back = confirm(other, "NEW");
        db.update("update video_assets set retired_at=clock_timestamp() where id=?", other);
        mvc.perform(get(markers(other)).header("Authorization", admin)).andExpect(status().isNotFound());
        UUID candidate = UUID.randomUUID();
        DatabaseFixtures.insertAsset(db, candidate, episode, "READY", 6, "fixture", candidate.toString(), "vod-hls",
                "video-assets/" + candidate + "/attempt-1/master.m3u8", null, null);
        DatabaseFixtures.readyJob(db, candidate, 1);
        var response = mvc.perform(get("/api/v1/admin/video-assets").param("episodeId", episode.toString())
                        .header("Authorization", admin)).andExpect(status().isOk())
                .andExpect(jsonPath("$.page.totalElements").value(3))
                .andExpect(jsonPath("$.items[0].id").value(candidate.toString())).andReturn().getResponse();
        for (var row : SubtitleService.JSON.readTree(response.getContentAsByteArray()).get("items")) {
            var asset = UUID.fromString(row.get("id").asString());
            assertThat(row.get("active").asBoolean()).isEqualTo(asset.equals(id));
            assertThat(row.get("candidate").asBoolean()).isEqualTo(asset.equals(candidate));
            assertThat(row.get("retired").asBoolean()).isEqualTo(asset.equals(other));
            assertThat(row.get("superseded").asBoolean()).isEqualTo(asset.equals(other));
        }
        submit(other, back).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VIDEO_ASSET_NOT_ACTIVATABLE"));
        mvc.perform(get("/api/v1/admin/video-assets/" + other + "/preview").header("Authorization", admin))
                .andExpect(status().isNotFound());
        mvc.perform(get("/hls/admin/video-assets/" + other + "/master.m3u8").header("Authorization", admin))
                .andExpect(status().isNotFound());
        for (UUID asset : List.of(other, candidate)) {
            mvc.perform(get("/hls/video-assets/" + asset + "/master.m3u8").header("Authorization", admin))
                    .andExpect(status().isNotFound());
        }
        mvc.perform(get("/api/v1/episodes/" + episode + "/playback").header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.videoAssetId").value(id.toString()));
    }
}
