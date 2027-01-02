package com.vodplatform.common.vietsub;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.vodplatform.common.support.*;
import com.vodplatform.shared.storage.ObjectStorage;
import com.vodplatform.shared.storage.StoredObject;
import java.io.ByteArrayInputStream;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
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
class VietsubIntegrationTests implements PostgresTestDatabase {
    @Autowired JdbcTemplate db;
    @Autowired MockMvc mvc;
    @Autowired SubtitleService service;
    @Autowired ActivationService selections;
    @Autowired SubtitleController controller;
    @MockitoBean ObjectStorage storage;
    @RegisterExtension final BearerSessionFixture sessions = new BearerSessionFixture();
    final UUID title = UUID.randomUUID(), id = UUID.randomUUID();
    final String base = "/api/v1/admin/video-assets/" + id;
    @org.springframework.test.context.bean.override.mockito.MockitoSpyBean
    com.vodplatform.auth.service.SessionStateReader reader;
    final UUID adminId = UUID.randomUUID();
    String admin;
    org.springframework.security.core.Authentication adminSession;
    UUID episode;

    @BeforeEach
    void setup() throws Exception {
        Timestamp now = Timestamp.from(Instant.now());
        DatabaseFixtures.insertTitle(db, title, "Vietsub", "vi-" + title, "test", "DRAFT", "MOVIE", null, now, now);
        episode = EpisodeFixtures.addFilmEpisode(db, title);
        DatabaseFixtures.insertAsset(db, id, episode, "READY", 7, "vod-raw", id.toString(), "vod-hls",
                "video-assets/" + id + "/attempt-2/master.m3u8", now, now);
        DatabaseFixtures.readyJob(db, id, 2);
        String email = adminId + "@example.test";
        DatabaseFixtures.insertUser(db, adminId, email, "unused", "fixture", now);
        db.update("insert into user_roles select ?,id from roles where name='ROLE_ADMIN'", adminId);
        admin = "Bearer " + sessions.tokenFor(adminId, email, "ROLE_ADMIN");
        var principal = new com.vodplatform.auth.security.AuthenticatedUserPrincipal(adminId, email, List.of("ROLE_ADMIN"));
        var token = org.springframework.security.authentication.UsernamePasswordAuthenticationToken.authenticated(
                principal, null, List.of());
        token.setDetails(new com.vodplatform.auth.security.AccessTokenAuthenticationConverter.AdminSession(
                db.queryForObject("select id from auth_sessions where user_id=?", UUID.class, adminId), 0));
        adminSession = token;
        byte[] playlist = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.000,\nsegments/seg_00000.ts\n#EXT-X-ENDLIST\n".getBytes();
        String sample = System.getenv("P17_HLS_FIXTURE");
        when(storage.get(anyString(), anyString())).thenAnswer(call -> {
            String key = call.getArgument(1);
            byte[] bytes = sample == null ? playlist : java.nio.file.Files.readAllBytes(
                    java.nio.file.Path.of(sample, key.endsWith("master.m3u8") ? "master.m3u8" : "seg_00000.ts"));
            return new StoredObject(new ByteArrayInputStream(bytes), bytes.length);
        });
    }

    @AfterEach
    void cleanup() {
        for (String table : List.of("vietsub_history","subtitle_tracks","subtitle_sets"))
            db.update("delete from " + table + " where asset_id=?", id);
        EpisodeFixtures.removeTitle(db, title);
        DatabaseFixtures.removeUser(db, adminId);
    }

    Map<String,Object> binding() {
        return binding(id);
    }

    Map<String,Object> binding(UUID asset) {
        var data = new HashMap<>(service.snapshot(asset, "list"));
        data.remove("tracks");
        data.remove("hardCleanupRequired");
        data.remove("previewTrackIds");
        data.put("expectedActivationGeneration", data.remove("activationGeneration"));
        data.remove("videoAssetId");
        return data;
    }

    @Test
    void previewAndPublication() throws Exception {
        String user = "Bearer " + sessions.token("ROLE_USER");
        String hls = "/hls/admin/video-assets/" + id;
        for (String route : List.of(base + "/preview", hls + "/master.m3u8", hls + "/segments/seg_00000.ts")) {
            mvc.perform(get(route)).andExpect(status().isUnauthorized());
            mvc.perform(get(route).header("Authorization", user)).andExpect(status().isForbidden());
            mvc.perform(get(route).header("Authorization", admin)).andExpect(status().isOk())
                    .andExpect(header().string("Cache-Control", "no-store"));
        }
        assertThatThrownBy(this::publish).isInstanceOf(org.springframework.dao.DataAccessException.class);
        var fields = binding();
        fields.putAll(Map.of("label","vi","language","vi","default",true,"forced",false,
                "sourceFormat","SRT","rightsNote","test"));
        String body = "--abc\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n"
                + SubtitleService.JSON.writeValueAsString(fields)
                + "\r\n--abc\r\nContent-Disposition: form-data; name=\"file\"; filename=\"vi.srt\"\r\n\r\n"
                + "1\n00:00:01,000 --> 00:00:05,000\nChào\r\n--abc--\r\n";
        live(java.net.http.HttpClient.newHttpClient(), port, base+"/subtitles",admin,201,body.getBytes());
        String track = ids().getFirst().toString();
        mvc.perform(get(base + "/subtitles/preview/1/" + track).header("Authorization", admin))
                .andExpect(status().isOk());
        String url = "/api/v1/video-assets/" + id + "/subtitles/2/" + track;
        decide("SIDECAR");
        mvc.perform(get(url).header("Authorization", admin)).andExpect(status().isNotFound());
        publish();
        mvc.perform(get(url).header("Authorization", user)).andExpect(status().isOk());
        mvc.perform(get("/api/v1/episodes/" + episode + "/playback").header("Authorization", user))
                .andExpect(status().isOk()).andExpect(jsonPath("$.subtitles[0].path").value(url.substring(7)));
        revoke();
        mvc.perform(get(url).header("Authorization", user)).andExpect(status().isNotFound());
    }


    @Test
    void incompleteBodiesExpireAndReleaseBothSlots() throws Exception {
        try (var first = stalled(); var second = stalled()) {
            long limit = System.nanoTime() + 5_000_000_000L;
            while (controller.availableSlots() != 0 && System.nanoTime() < limit) Thread.sleep(20);
            assertThat(controller.availableSlots()).isZero();
            var client = java.net.http.HttpClient.newHttpClient();
            live(client, port, base+"/subtitles",admin,429,new byte[4]);
            for (var socket : List.of(first,second)) {
                var stream = new java.io.BufferedReader(new java.io.InputStreamReader(socket.getInputStream()));
                assertThat(stream.readLine()).startsWith("HTTP/1.1 400");
            }
            live(client, port, base+"/subtitles",admin,400,new byte[4]);
        }
    }

    private java.net.Socket stalled() throws Exception {
        var socket = new java.net.Socket("127.0.0.1",port);
        socket.setSoTimeout(19000);
        socket.getOutputStream().write(("POST " + base + "/subtitles HTTP/1.1\r\nHost: localhost\r\n"
                + "Authorization: " + admin + "\r\nContent-Type: multipart/form-data; boundary=abc\r\n"
                + "Content-Length: 100\r\nConnection: close\r\n\r\n--").getBytes());
        socket.getOutputStream().flush();
        return socket;
    }

    @Test
    void payloadLossWhileApprovalWaitsForTitleLockRejectsStaleDecision(
            @Autowired org.springframework.transaction.PlatformTransactionManager manager) throws Exception {
        uploadTrack(null, false);
        var prior = service.snapshot(id, "review");
        var fields = binding();
        fields.putAll(Map.of("mode", "SIDECAR", "decision", "APPROVE", "rightsReference", "fixture",
                "qaScope", "test", "cutIdentity", "attempt-2", "sourceMethods", List.of("HUMAN"),
                "flagDispositions", List.of(), "hardsubConfirmed", false,
                "samples", samples(0,6000), "checks", checks()));
        try (var pool = java.util.concurrent.Executors.newSingleThreadExecutor()) {
            var tx = new org.springframework.transaction.support.TransactionTemplate(manager);
            var approval = tx.execute(status -> {
                db.queryForObject("select id from titles where id=? for update", UUID.class, title);
                var result = pool.submit(() -> {
                    send(fields, 409);
                    return true;
                });
                long deadline = System.nanoTime() + java.time.Duration.ofSeconds(10).toNanos();
                while (!db.queryForObject("""
                        select exists(select from pg_locks where not granted
                          and pg_backend_pid() = any(pg_blocking_pids(pid)))
                        """, Boolean.class)) {
                    if (result.isDone() || System.nanoTime() >= deadline) fail("Approval did not wait for our lock");
                    java.util.concurrent.locks.LockSupport.parkNanos(10_000_000L);
                }
                assertThat(db.update("delete from subtitle_payloads where id=?", ids().getFirst())).isOne();
                return result;
            });
            assertThat(approval.get(15, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
        }
        assertThat(service.snapshot(id, "review")).isEqualTo(prior).containsEntry("status", "PENDING");
    }

    @Test
    void setChangedDuringPlaylistReadConflictsForApprovalAndOffset() throws Exception {
        uploadTrack(null, false);
        var track = ids().getFirst();
        var revision = binding();
        when(storage.get(anyString(), anyString())).thenAnswer(call -> {
            db.update("update subtitle_sets set revision=revision+1 where asset_id=?", id);
            byte[] playlist = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.000,\nsegments/seg_00000.ts\n#EXT-X-ENDLIST\n"
                    .getBytes();
            return new StoredObject(new ByteArrayInputStream(playlist), playlist.length);
        });
        var fields = new HashMap<>(revision);
        fields.putAll(Map.of("mode", "SIDECAR", "decision", "APPROVE", "rightsReference", "fixture",
                "qaScope", "test", "cutIdentity", "attempt-2", "sourceMethods", List.of("HUMAN"),
                "flagDispositions", List.of(), "hardsubConfirmed", false,
                "samples", samples(0,6000), "checks", checks()));
        send(fields, 409);
        shift(binding(), 100, 409);
        assertThat(binding()).containsEntry("setRevision", "3")
                .containsEntry("reviewRevision", revision.get("reviewRevision"));
        mvc.perform(get(base + "/subtitles/preview/1/" + track).header("Authorization", admin))
                .andExpect(status().isNotFound());
    }

    @Test
    void lossOfApprovedPayloadWithdrawsMovie() throws Exception {
        var fields = binding();
        fields.putAll(Map.of("label","vi","language","vi","default",true,"forced",false,
                "sourceFormat","SRT","rightsNote","test"));
        var input = new SubtitleUpload("vi.srt","1\n00:00:01,000 --> 00:00:02,000\nA\n".getBytes(),
                SubtitleService.JSON.writeValueAsString(fields));
        service.write(id,null,"upload",input.metadata(),input,adminSession);
        decide("SIDECAR");
        publish();
        db.update("delete from subtitle_payloads where id=?",ids().getFirst());
        assertThat(service.snapshot(id,"review")).containsEntry("status","REVOKED");
        assertThat(db.queryForObject("select status from titles where id=?",String.class,title)).isEqualTo("DRAFT");
        assertThat(db.queryForObject("select edit_version from titles where id=?", Long.class, title)).isOne();
    }


    @Test
    void publishAndFirstTrackCannotBothCommit() throws Exception {
        decide("HARD");
        DatabaseFixtures.selectApproved(db, id);
        var fields = binding();
        fields.putAll(Map.of("label","vi","language","vi","default",true,"forced",false,
                "sourceFormat","SRT","rightsNote","test"));
        var input = new SubtitleUpload("vi.srt","1\n00:00:01,000 --> 00:00:02,000\nA\n".getBytes(),
                SubtitleService.JSON.writeValueAsString(fields));
        var barrier = new java.util.concurrent.CyclicBarrier(2);
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var release = pool.submit(() -> {
                barrier.await(10, java.util.concurrent.TimeUnit.SECONDS);
                try {
                    publish();
                    return true;
                } catch (org.springframework.dao.DataAccessException denied) {
                    assertThat(denied).hasStackTraceContaining("VIETSUB_REQUIRED");
                    return false;
                }
            });
            var edit = pool.submit(() -> {
                barrier.await(10, java.util.concurrent.TimeUnit.SECONDS);
                try {
                    service.write(id,null,"upload",input.metadata(),input,adminSession);
                    return true;
                } catch (com.vodplatform.shared.error.ApiException stale) {
                    assertThat(stale.getStatus().value()).isEqualTo(409);
                    return false;
                }
            });
            assertThat(release.get()).isNotEqualTo(edit.get());
            assertThat(db.queryForObject("select first_playable_at is not null from titles where id=?",
                    Boolean.class,title)).isEqualTo(release.get());
            assertThat(ids().isEmpty()).isEqualTo(release.get());
        }
    }

    @Test
    void invalidAttemptBlocksReleaseButReplacementAdmissionDoesNotDisplaceTheSelection() throws Exception {
        decide("HARD");
        var stale = binding();
        stale.put("decision","REVOKE");
        stale.put("scope", "ASSET");
        stale.put("reason","stale");
        db.update("update video_assets set hls_master_object_key=? where id=?",
                "video-assets/"+id+"/attempt-3/master.m3u8",id);
        send(stale,409);
        assertThatThrownBy(this::publish).hasStackTraceContaining("VIETSUB_REQUIRED");
        db.update("update video_assets set hls_master_object_key=? where id=?",
                "video-assets/"+id+"/attempt-2/master.m3u8",id);
        UUID reservation = UUID.randomUUID();
        db.update("""
                insert into disk_reservations(id,domain,kind,holder_role,holder_incarnation,reserved_bytes,
                    materialized_bytes,created_at,updated_at)
                values(?,'media','UPLOAD_REQUEST','BACKEND',gen_random_uuid(),1,0,now(),now())
                """,reservation);
        try {
            db.update("insert into video_admissions values(?,?)", reservation,episode);
            publish();
            assertThat(db.queryForObject("select first_playable_at is not null from titles where id=?",
                    Boolean.class,title)).isTrue();
            assertThat(db.queryForObject("select asset_id from released_episode_assets where episode_id=?",
                    UUID.class, episode)).isEqualTo(id);
        } finally {
            db.update("delete from disk_reservations where id=?",reservation);
        }
        publish();
    }

    @Test
    void hard() throws Exception {
        decide("HARD");
        publish();
        revoke();
    }

    void publish() {
        if ("0".equals(binding().get("expectedActivationGeneration"))
                && "APPROVED".equals(service.snapshot(id, "review").get("status"))) {
            DatabaseFixtures.selectApproved(db, id);
        }
        db.update("update titles set status='PUBLISHED' where id=?", title);
    }

    static List<Map<String,Object>> checks() {
        return List.of(Map.of("point", "START", "sampleIndex", 0),
                Map.of("point", "MIDDLE", "sampleIndex", 1), Map.of("point", "END", "sampleIndex", 2),
                Map.of("point", "AFTER_OP", "notApplicableReason", "no opening"),
                Map.of("point", "AFTER_ED", "notApplicableReason", "no ending"));
    }

    static List<Map<String,Object>> samples(int start, int end) {
        return List.of(Map.of("startMs", start, "endMs", end, "disposition", "checked"),
                Map.of("startMs", 2000, "endMs", 3000, "disposition", "checked"),
                Map.of("startMs", 4000, "endMs", 5000, "disposition", "checked"));
    }

    void decide(String mode) throws Exception {
        var fields = binding();
        fields.putAll(Map.of("mode", mode, "decision","APPROVE","rightsReference","test","qaScope","test",
                "cutIdentity","test","sourceMethods",List.of("HUMAN"),"flagDispositions",List.of(),
                "hardsubConfirmed",mode.equals("HARD")));
        for (int[] range : List.of(new int[]{0,0}, new int[]{5000,1000}, new int[]{0,6001}, new int[]{0,6000})) {
            fields.put("samples", samples(range[0],range[1]));
            fields.put("checks", checks());
            send(fields, range[1] == 6000 ? 200 : 400);
        }
    }

    @Test
    void zeroOffsetRegeneratesTheSameCuesAndRequiresReview() throws Exception {
        uploadTrack(null, false);
        decide("SIDECAR");
        var old = ids().getFirst();
        byte[] original = service.bytes(id, "1", old, true);
        var previous = binding();
        shift(binding(), 0, 200);
        assertThat(binding()).containsEntry("setRevision", "2");
        assertThat(service.snapshot(id, "review")).containsEntry("status", "PENDING");
        var current = ids().getFirst();
        assertThat(current).isNotEqualTo(old);
        assertThat(service.bytes(id, "2", current, true)).isEqualTo(original);
        shift(previous, 0, 409);
    }

    @Test
    void bindingDistinguishesMalformedAndStaleIdsAndAcceptsEitherHexCase() throws Exception {
        var original = binding();
        var request = new HashMap<>(original);
        request.put("decision", "APPROVE");
        request.put("mode", "HARD");
        request.put("hardsubConfirmed", true);
        request.put("rightsReference", "fixture");
        request.put("cutIdentity", "attempt-2");
        request.put("qaScope", "test");
        request.put("sourceMethods", List.of("HUMAN"));
        request.put("flagDispositions", List.of());
        request.put("samples", samples(0,6000));
        request.put("checks", checks());
        for (var bad : List.of(Map.of("rightsReference", 123), Map.of("flagDispositions", List.of(false)),
                Map.of("samples", List.of(Map.of("startMs", 0, "endMs", 6000, "disposition", true))))) {
            var malformed = new HashMap<String, Object>(request);
            malformed.putAll(bad);
            mvc.perform(put(base + "/vietsub-review").header("Authorization",admin).contentType("application/json")
                    .content(SubtitleService.JSON.writeValueAsBytes(malformed)))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
            assertThat(binding()).isEqualTo(original);
        }
        for (String value : List.of("fixture", "checked")) {
            String raw = SubtitleService.JSON.writeValueAsString(request).replace(value, "\\ud800");
            mvc.perform(put(base + "/vietsub-review").header("Authorization", admin).contentType("application/json")
                    .content(raw)).andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                    .andExpect(jsonPath("$.fieldErrors[0].field").value(
                            value.equals("fixture") ? "rightsReference" : "samples[0].disposition"));
            assertThat(binding()).isEqualTo(original);
        }
        request.put("rightsReference", "fixture \uD83C\uDFAC");
        for (String key : List.of("titleId", "episodeId")) {
            request.put(key, "1-1-1-1-1");
            send(request, 400);
            request.put(key, UUID.randomUUID().toString());
            send(request, 409);
            assertThat(binding()).isEqualTo(original);
            request.put(key, original.get(key).toString().toUpperCase(Locale.ROOT));
        }
        send(request, 200);
        assertThat(binding()).containsEntry("reviewRevision", "1");
    }

    @Test
    void revocationAcceptsOptionalEvidenceWithoutRequiringNewQa() throws Exception {
        decide("HARD");
        var request = binding();
        request.put("decision", "REVOKE");
        request.put("scope", "ASSET");
        request.put("reason", "withdraw");
        request.put("mode", "HARD");
        request.put("qaScope", " ");
        send(request, 400);
        request.put("qaScope", "original sample");
        when(storage.get(anyString(), anyString())).thenThrow(new java.io.IOException());
        send(request, 200);
        assertThat(service.snapshot(id, "review")).containsEntry("status", "REVOKED");
    }

    @Test
    void revokingAnArchivedMovieDoesNotRestoreIt() throws Exception {
        decide("HARD");
        publish();
        db.update("update titles set status='ARCHIVED' where id=?", title);
        revokeReview();
        assertThat(db.queryForObject("select edit_version from titles where id=?", Long.class, title)).isZero();
        assertThat(db.queryForObject("select status from titles where id=?", String.class, title))
                .isEqualTo("ARCHIVED");
    }

    @Test
    void revokingAnArchivedSeriesEpisodeDoesNotRestoreIt() throws Exception {
        db.update("update titles set content_type='TV_SEASON' where id=?", title);
        db.update("update episodes set status='DRAFT' where id=?", episode);
        decide("HARD");
        DatabaseFixtures.selectApproved(db, id);
        db.update("update episodes set status='PUBLISHED' where id=?", episode);
        publish();
        db.update("update episodes set status='ARCHIVED' where id=?", episode);
        revokeReview();
        assertThat(db.queryForObject("select status from episodes where id=?", String.class, episode))
                .isEqualTo("ARCHIVED");
        assertThat(db.queryForObject("select status from titles where id=?", String.class, title))
                .isEqualTo("PUBLISHED");
    }

    @Test
    void withdrawingPublishedEpisodeInvalidatesOnlyItsEditor() throws Exception {
        db.update("update titles set content_type='TV_SEASON' where id=?", title);
        db.update("update episodes set status='DRAFT' where id=?", episode);
        decide("HARD");
        DatabaseFixtures.selectApproved(db, id);
        db.update("update episodes set status='PUBLISHED' where id=?", episode);
        publish();
        revokeReview();
        assertThat(db.queryForObject("select edit_version from episodes where id=?", Long.class, episode)).isOne();
        assertThat(db.queryForObject("select edit_version from titles where id=?", Long.class, title)).isZero();
        assertThat(db.queryForObject("select status from episodes where id=?", String.class, episode))
                .isEqualTo("DRAFT");
    }

    void revoke() throws Exception {
        revokeReview();
        assertThat(db.queryForObject("select edit_version from titles where id=?", Long.class, title)).isOne();
        assertThat(db.queryForObject("select status from titles where id=?", String.class, title)).isEqualTo("DRAFT");
    }

    void revokeReview() throws Exception {
        var fields = binding();
        fields.put("decision","REVOKE");
        fields.put("scope", "ASSET");
        fields.put("reason"," ");
        send(fields,400);
        fields.put("reason","withdraw");
        send(fields,200);
        assertThat(service.snapshot(id, "review")).containsEntry("status", "REVOKED");
    }

    void send(Map<String,Object> fields, int status) throws Exception {
        mvc.perform(put(base + "/vietsub-review").header("Authorization",admin).contentType("application/json")
                .content(SubtitleService.JSON.writeValueAsBytes(fields))).andExpect(status().is(status));
    }


    @Test
    void concurrentEditorsAndReorder() throws Exception {
        var fields = binding();
        fields.putAll(Map.of("label","vi","language","vi","default",true,"forced",false,
                "sourceFormat","SRT","rightsNote","test"));
        var actor = adminSession;
        var input = new SubtitleUpload("vi.srt", "1\n00:00:01,000 --> 00:00:02,000\nA\n".getBytes(),
                SubtitleService.JSON.writeValueAsString(fields));
        var barrier = new java.util.concurrent.CyclicBarrier(2);
        java.util.concurrent.Callable<Integer> edit = () -> {
            barrier.await(10, java.util.concurrent.TimeUnit.SECONDS);
            try {
                service.write(id,null,"upload",input.metadata(),input,actor);
                return 201;
            } catch (com.vodplatform.shared.error.ApiException stale) {
                return stale.getStatus().value();
            }
        };
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = pool.submit(edit);
            var second = pool.submit(edit);
            assertThat(List.of(first.get(),second.get())).containsExactlyInAnyOrder(201,409);
        }
        var offset = binding();
        offset.put("offsetMs",500);
        db.update("update episodes set ordinal=2 where id=?",episode);
        mvc.perform(put(base+"/subtitles/offset").header("Authorization",admin).contentType("application/json")
                .content(SubtitleService.JSON.writeValueAsBytes(offset))).andExpect(status().isConflict());
        assertThat(binding()).containsEntry("setRevision","1");
    }

    @org.springframework.boot.test.web.server.LocalServerPort int port;

    @Test
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named="P17_EDGE", matches="true")
    @org.junit.jupiter.api.extension.ExtendWith(org.springframework.boot.test.system.OutputCaptureExtension.class)
    void liveEdge(org.springframework.boot.test.system.CapturedOutput output) throws Exception {
        var config = java.nio.file.Path.of("../../deploy/nginx/nginx.conf").toAbsolutePath().normalize();
        var testConfig = java.nio.file.Path.of("target/p17-nginx.conf").toAbsolutePath();
        java.nio.file.Files.writeString(testConfig, java.nio.file.Files.readString(config)
                .replace("backend:8080 resolve", "host.docker.internal:" + port)
                .replace("frontend:80 resolve", "127.0.0.1:1"));
        var start = new ProcessBuilder("docker","run","--rm","-d","-p","127.0.0.1::80",
                "--add-host=host.docker.internal:host-gateway",
                "-v", testConfig + ":/etc/nginx/nginx.conf:ro","nginx:1.27-alpine").start();
        String container = new String(start.getInputStream().readAllBytes()).strip();
        assertThat(container).matches("[a-f0-9]{64}");
        try {
            var mapping = new ProcessBuilder("docker","port",container,"80/tcp").start();
            int proxy = Integer.parseInt(new String(mapping.getInputStream().readAllBytes()).strip().split(":")[1]);
            String user = "Bearer " + sessions.token("ROLE_USER");
            var client = java.net.http.HttpClient.newBuilder()
                    .version(java.net.http.HttpClient.Version.HTTP_1_1).build();
            String prefix = "/hls/admin/video-assets/" + id;
            var fields = binding();
            fields.putAll(Map.of("label","vi","language","vi","default",true,"forced",false,
                    "sourceFormat","VTT","rightsNote","test"));
            String body = "--abc\r\nContent-Disposition: form-data; name=\"file\"; filename=\"vi.vtt\"\r\n\r\n"
                    + "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nA\r\n--abc\r\n"
                    + "Content-Disposition: form-data; name=\"metadata\"\r\n\r\n"
                    + SubtitleService.JSON.writeValueAsString(fields) + "\r\n--abc--\r\n";
            var original = binding();
            for (String wrongName : List.of("FILE", "Metadata", "METADATA", "file")) {
                String malformed = body.replace("name=\"metadata\"", "name=\"" + wrongName + "\"");
                live(client, proxy, base + "/subtitles", admin, 400, malformed.getBytes());
                assertThat(binding()).isEqualTo(original);
                assertThat(ids()).isEmpty();
                assertThat(db.queryForObject("""
                        select count(*) from subtitle_payloads p join subtitle_tracks t on t.id=p.id
                        where t.asset_id=?
                        """, Long.class, id)).isZero();
            }
            live(client,proxy,base+"/subtitles",admin,201,body.getBytes());
            UUID track = db.queryForObject("select id from subtitle_tracks where asset_id=?",UUID.class,id);
            String collection = "http://127.0.0.1:" + proxy + base + "/subtitles";
            for (String method : List.of("GET", "DELETE", "PUT")) {
                String route = method.equals("GET") ? collection : collection + "/" + track;
                // The old binding is stale on replace. Non-upload methods retain the ordinary 1 MiB edge cap.
                byte[] payload = method.equals("PUT") ? body.getBytes() : new byte[1048577];
                var request = java.net.http.HttpRequest.newBuilder(java.net.URI.create(route))
                        .timeout(java.time.Duration.ofSeconds(20)).expectContinue(true)
                        .header("Authorization", admin).header("Content-Type", "multipart/form-data; boundary=abc")
                        .method(method, java.net.http.HttpRequest.BodyPublishers.ofByteArray(payload)).build();
                var result = client.send(request, java.net.http.HttpResponse.BodyHandlers.discarding());
                assertThat(result.statusCode()).as(method).isEqualTo(method.equals("PUT") ? 409 : 413);
            }
            for (String method : List.of("POST", "PUT")) {
                String malformed = "a".repeat(36);
                String route = method.equals("POST") ? collection.replace(id.toString(), malformed)
                        : collection + "/" + malformed;
                var request = java.net.http.HttpRequest.newBuilder(java.net.URI.create(route))
                        .timeout(java.time.Duration.ofSeconds(20)).expectContinue(true)
                        .method(method, java.net.http.HttpRequest.BodyPublishers.ofByteArray(new byte[1048577]))
                        .build();
                var result = client.send(request, java.net.http.HttpResponse.BodyHandlers.discarding());
                assertThat(result.statusCode()).as("invalid UUID on %s", method).isEqualTo(413);
            }
            List<String> paths = List.of(base+"/preview",prefix+"/master.m3u8",prefix+"/segments/seg_00000.ts",
                    base+"/subtitles/preview/1/"+track);
            // HTTP/1.1 requires Host. Nginx generates this 400 before dispatch to the backend.
            for (String path : paths) {
                try (var socket = new java.net.Socket("127.0.0.1", proxy)) {
                    socket.setSoTimeout(5000);
                    socket.getOutputStream().write(("GET " + path + " HTTP/1.1\r\nConnection: close\r\n\r\n")
                            .getBytes(java.nio.charset.StandardCharsets.US_ASCII));
                    var input = new java.io.BufferedReader(new java.io.InputStreamReader(
                            socket.getInputStream(), java.nio.charset.StandardCharsets.US_ASCII));
                    assertThat(input.readLine()).startsWith("HTTP/1.1 400 ");
                    List<String> headers = new ArrayList<>();
                    for (String line; (line = input.readLine()) != null && !line.isEmpty();) {
                        headers.add(line.toLowerCase(Locale.ROOT));
                    }
                    assertThat(headers).containsOnlyOnce("cache-control: no-store", "x-content-type-options: nosniff");
                }
            }
            for (int p : List.of(port,proxy)) {
                for (String path : paths) {
                    live(client,p,path,admin,200,null);
                    live(client,p,path,user,403,null);
                    live(client,p,path,null,401,null);
                }
                for (String path : paths) {
                    multipartPreview(client, p, path, null, 401);
                    multipartPreview(client, p, path, user, 403);
                    multipartPreview(client, p, path, admin, 400);
                }
                for (String route : List.of("preview-info", "preview-track", "preview-master", "preview-segment")) {
                    assertThat(output.getOut().lines().anyMatch(line -> line.contains("route=" + route)
                            && line.contains("status=403") && line.contains("assetId=" + id)
                            && line.contains("requestId="))).as(route).isTrue();
                }
                live(client,p,base+"/subtitles/preview/2/"+track,admin,404,null);
                live(client,p,"/api/v1/video-assets/"+id+"/subtitles/1/"+track,admin,404,null);
                live(client,p,"/api/v1/video-assets/"+id+"/subtitles/1/"+track,user,404,null);
                live(client,p,base+"/subtitles",admin,413,new byte[1114113]);
                live(client,p,base+"/subtitles",admin,413,new byte[1114114]);
                byte[] incomplete = ("--abc\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n"
                        + "x".repeat(8193)).getBytes();
                live(client, p, base + "/subtitles", admin, 413, incomplete);
                live(client,p,base+"/subtitles",user,403,new byte[4]);
                live(client,p,base+"/subtitles",null,401,new byte[4]);
                live(client,p,"/hls/video-assets/"+id+"/master.m3u8",admin,404,null);
            }
            var actor = adminId;
            db.update("delete from user_roles where user_id=?",actor);
            for (int p : List.of(port,proxy)) {
                for (String path : paths) {
                    live(client, p, path, admin, 403, null);
                    multipartPreview(client, p, path, admin, 403);
                }
            }
            db.update("update auth_sessions set revoked_at=now() where user_id=?",actor);
            for (int p : List.of(port,proxy)) {
                for (String path : paths) {
                    live(client, p, path, admin, 401, null);
                    multipartPreview(client, p, path, admin, 401);
                }
            }
            org.mockito.Mockito.doThrow(new com.vodplatform.auth.security.AuthStateUnavailableException(
                    new java.io.IOException())).when(reader).read(org.mockito.ArgumentMatchers.any(),
                    org.mockito.ArgumentMatchers.eq(true));
            for (int p : List.of(port,proxy)) {
                for (String path : paths) {
                    live(client, p, path, admin, 503, null);
                    multipartPreview(client, p, path, admin, 503);
                }
            }
        } finally {
            new ProcessBuilder("docker","stop","-t","1",container).start().waitFor();
        }
    }

    private void multipartPreview(java.net.http.HttpClient client, int port, String path, String auth, int expected)
            throws Exception {
        var request = java.net.http.HttpRequest.newBuilder(java.net.URI.create("http://127.0.0.1:" + port + path))
                .timeout(java.time.Duration.ofSeconds(20))
                .header("Content-Type", "multipart/form-data; boundary=abc").GET();
        if (auth != null) request.header("Authorization", auth);
        var result = client.send(request.build(), java.net.http.HttpResponse.BodyHandlers.discarding());
        assertThat(result.statusCode()).as("multipart preview on %d %s", port, path).isEqualTo(expected);
        assertThat(result.headers().firstValue("Cache-Control")).contains("no-store");
    }

    private void live(java.net.http.HttpClient client, int p, String path, String token, int expected, byte[] body)
            throws Exception {
        var request = java.net.http.HttpRequest.newBuilder(java.net.URI.create("http://127.0.0.1:"+p+path))
                .timeout(java.time.Duration.ofSeconds(20));
        if (token != null) request.header("Authorization",token);
        if (body != null) request.header("Content-Type","multipart/form-data; boundary=abc")
                .POST(body.length == 1114114
                        ? java.net.http.HttpRequest.BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(body))
                        : java.net.http.HttpRequest.BodyPublishers.ofByteArray(body));
        var result = client.send(request.build(),java.net.http.HttpResponse.BodyHandlers.discarding());
        assertThat(result.statusCode()).as("port %d path %s",p,path).isEqualTo(expected);
        assertThat(result.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(result.headers().firstValue("X-Content-Type-Options")).contains("nosniff");
    }

    @Test
    void offsetMovesBothTracksAndRejectsStaleUndoAndLateCorruption() throws Exception {
        for (boolean forced : List.of(false,true)) {
            var fields = binding();
            fields.putAll(Map.of("label","vi","language","vi","default",false,"forced",forced,
                    "sourceFormat","SRT","rightsNote","fixture"));
            var input = new SubtitleUpload("vi.srt","1\n00:00:01,000 --> 00:00:02,000\n<i>A</i>\n".getBytes(),
                    SubtitleService.JSON.writeValueAsString(fields));
            service.write(id,null,"upload",input.metadata(),input,adminSession);
        }
        String vod = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:5.000,\nsegments/intro-1.ts\n"
                + "#EXTINF:1.000000,closing title\nsegments/final.cut.ts\n#EXT-X-ENDLIST\n";
        byte[] titled = vod.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        assertThat(Evidence.end(titled, 7)).isEqualTo(6000);
        for (String invalid : List.of("intro-1.ts", "../other.ts", "file.ts?query")) {
            assertThatThrownBy(() -> Evidence.end(vod.replace("final.cut.ts", invalid).getBytes(), 7))
                    .isInstanceOf(com.vodplatform.shared.error.ApiException.class);
        }
        when(storage.get(anyString(),anyString())).thenAnswer(call ->
                new StoredObject(new ByteArrayInputStream(titled), titled.length));
        decide("SIDECAR");
        var old = ids();
        var stale = binding();
        shift(stale,500,200);
        assertThat(ids()).doesNotContainAnyElementsOf(old);
        assertThat(service.snapshot(id,"review")).containsEntry("status","PENDING");
        var saved = ids();
        shift(binding(),200,200);
        shift(binding(),-200,200);
        shift(stale,-500,409);
        shift(binding(),-1501,400);
        shift(binding(),3501,400);
        var before = ids();
        var revision = binding();
        var original = before.stream().map(track -> service.bytes(id,"5",track,true)).toList();
        byte[] longer = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:7.500,\nsegments/seg_00000.ts\n#EXT-X-ENDLIST\n"
                .getBytes();
        when(storage.get(anyString(),anyString())).thenAnswer(call ->
                new StoredObject(new ByteArrayInputStream(longer),longer.length));
        shift(binding(),4501,400);
        assertThat(binding()).isEqualTo(revision);
        assertThat(ids()).isEqualTo(before);
        for (int index = 0; index < before.size(); index++) {
            assertThat(service.bytes(id,"5",before.get(index),true)).isEqualTo(original.get(index));
        }
        var latest = ids();
        assertThat(latest).doesNotContainAnyElementsOf(saved);
        for (UUID track : latest) {
            byte[] vtt = service.bytes(id,"5",track,true);
            assertThat(new String(vtt)).contains("00:00:01.500 --> 00:00:02.500\n<i>A</i>");
        }
        var fields = binding();
        fields.putAll(Map.of("label","vi","language","vi","default",false,"forced",false,
                "sourceFormat","SRT","rightsNote","fixture"));
        var bad = new SubtitleUpload("vi.srt","1\n00:00:00,000 --> 00:00:01,000\nA\n\n2\nbroken".getBytes(),
                SubtitleService.JSON.writeValueAsString(fields));
        assertThatThrownBy(() -> service.write(id,latest.getFirst(),"upload",bad.metadata(),bad,adminSession))
                .isInstanceOf(com.vodplatform.shared.error.ApiException.class);
        assertThat(ids()).isEqualTo(latest);
        assertThat(binding()).containsEntry("setRevision","5");
    }

    private List<UUID> ids() {
        return db.queryForList("select id from subtitle_tracks where asset_id=? order by forced",UUID.class,id);
    }

    private void shift(Map<String,Object> binding, int ms, int expected) throws Exception {
        binding.put("offsetMs",ms);
        mvc.perform(put(base+"/subtitles/offset").header("Authorization",admin).contentType("application/json")
                .content(SubtitleService.JSON.writeValueAsBytes(binding))).andExpect(status().is(expected));
    }

    @Test
    void missingEndAndAiAttestationDoNotApprove() throws Exception {
        var fields = binding();
        fields.putAll(Map.of("mode","HARD","decision","APPROVE","rightsReference","test","qaScope","test",
                "cutIdentity","test","sourceMethods",List.of("AI"),"flagDispositions",List.of(),
                "hardsubConfirmed",true,"samples",samples(0,6000),"checks",checks()));
        send(fields,400);
        fields.put("aiAttested",true);
        fields.put("qaScope","  ");
        send(fields,400);
        fields.put("qaScope","verified");
        for (Object reason : List.of(" ", Map.of("value", "invalid"))) {
            fields.put("reason", reason);
            send(fields, 400);
            assertThat(binding()).containsEntry("reviewRevision", "0");
        }
        fields.put("reason", "Checked");
        when(storage.get(anyString(),anyString())).thenThrow(new java.io.IOException());
        send(fields,409);
        assertThat(binding()).containsEntry("reviewRevision","0");
    }

    @Test
    void oldSignsUrlIsDeniedAfterDialogueOnlyReplacement() throws Exception {
        uploadTrack(null, false);
        uploadTrack(null, true);
        decide("SIDECAR");
        publish();
        var tracks = ids();
        UUID signs = tracks.getLast();
        String url = "/api/v1/video-assets/" + id + "/subtitles/";
        String old = url + binding().get("reviewRevision") + "/" + signs;
        mvc.perform(get(old).header("Authorization", admin)).andExpect(status().isOk());
        db.update("update titles set status='DRAFT' where id=?", title);
        uploadTrack(tracks.getFirst(), false);
        assertThat(ids()).contains(signs).doesNotContain(tracks.getFirst());
        assertThatThrownBy(this::publish).hasStackTraceContaining("VIETSUB_REQUIRED");
        decide("SIDECAR");
        publish();
        mvc.perform(get(old).header("Authorization", admin)).andExpect(status().isNotFound());
        String current = url + binding().get("reviewRevision") + "/" + signs;
        mvc.perform(get(current).header("Authorization", admin)).andExpect(status().isOk());
        revoke();
        for (UUID track : ids()) {
            var request = delete(base + "/subtitles/" + track).header("Authorization", admin);
            binding().forEach((key,value) -> request.queryParam(key,value.toString()));
            mvc.perform(request).andExpect(status().isNoContent());
        }
        decide("HARD");
        publish();
        mvc.perform(get(current).header("Authorization", admin)).andExpect(status().isNotFound());
        mvc.perform(get("/api/v1/episodes/" + episode + "/playback").header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.subtitles").isEmpty())
                .andExpect(jsonPath("$.vietsubMode").value("HARD"));
    }

    private void uploadTrack(UUID previous, boolean forced) {
        var fields = binding();
        fields.putAll(Map.of("label","vi","language","vi","default",!forced,"forced",forced,
                "sourceFormat","SRT","rightsNote","test"));
        String text = previous == null ? "A" : "B";
        var input = new SubtitleUpload("vi.srt",("1\n00:00:01,000 --> 00:00:02,000\n" + text).getBytes(),
                SubtitleService.JSON.writeValueAsString(fields));
        service.write(id,previous,"upload",input.metadata(),input,adminSession);
    }

    @Test
    void thirdsRequireRealDistinctIndicesAndOnlyBoundaryChecksMayBeOmitted() throws Exception {
        var fields = binding();
        fields.putAll(Map.of("mode","HARD","decision","APPROVE","rightsReference","licensed","qaScope","whole",
                "cutIdentity","cut","sourceMethods",List.of("HUMAN"),"flagDispositions",List.of(),
                "hardsubConfirmed",true,"samples", samples(0, 6000)));
        send(fields,400);
        var checks = new ArrayList<>(checks());
        fields.put("checks", checks);
        for (var invalid : List.of(Map.<String,Object>of("point", "START", "notApplicableReason", "skip"),
                Map.<String,Object>of("point", "START", "sampleIndex", 1),
                Map.<String,Object>of("point", "MIDDLE", "sampleIndex", 0),
                Map.<String,Object>of("point", "START", "sampleIndex", -1))) {
            checks.set(0, invalid);
            send(fields,400);
        }
        checks.set(0, checks().getFirst());
        fields.put("samples", samples(2000, 6000));
        send(fields,400);
        fields.put("samples", samples(1999, 6000));
        checks.set(3, Map.of("point", "AFTER_OP", "notApplicableReason", " "));
        send(fields,400);
        checks.set(3, Map.of("point", "AFTER_OP", "boundaryMs", 2001, "sampleIndex", 1));
        send(fields,400);
        checks.set(3, Map.of("point", "AFTER_OP", "boundaryMs", 2000, "sampleIndex", 1,
                "notApplicableReason", "ambiguous"));
        send(fields,400);
        assertThat(binding()).containsEntry("reviewRevision","0");
        checks.set(3, Map.of("point", "AFTER_OP", "boundaryMs", 2000, "sampleIndex", 1));
        send(fields,200);
        assertThat(binding()).containsEntry("reviewRevision","1");
    }

    @Test
    void revokedDuringPlaylistReadCannotCommit() throws Exception {
        var input = binding();
        input.putAll(Map.of("mode","HARD","decision","APPROVE","rightsReference","licensed","qaScope","whole",
                "cutIdentity","cut","sourceMethods",List.of("HUMAN"),"flagDispositions",List.of(),
                "hardsubConfirmed",true,"samples", samples(0, 6000),"checks",checks()));
        when(storage.get(anyString(), anyString())).thenAnswer(call -> {
            db.update("delete from user_roles where user_id=?",adminId);
            byte[] bytes = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.000,\nsegments/seg_00000.ts\n#EXT-X-ENDLIST\n".getBytes();
            return new StoredObject(new ByteArrayInputStream(bytes), bytes.length);
        });
        send(input,403);
        assertThat(binding()).containsEntry("reviewRevision","0");
    }

    @Test
    void carriedIntoHardIsPrivateAndBlockedAcrossReloadsAndSharedWithdrawal() throws Exception {
        uploadTrack(null, false);
        decide("SIDECAR");
        DatabaseFixtures.selectApproved(db, id);
        UUID other = UUID.randomUUID();
        DatabaseFixtures.insertAsset(db, other, episode, "READY", 6, "fixture", other.toString(), "vod-hls",
                "video-assets/" + other + "/attempt-1/master.m3u8", null, null);
        DatabaseFixtures.approveCandidate(db, other, adminId, 1);
        String route = "/api/v1/admin/video-assets/" + other;
        var response = mvc.perform(get(route + "/activation").param("timeline", "SAME").header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.confirmation.expectedEffect").value("COPY"))
                .andExpect(jsonPath("$.hardCleanupRequired").value(true)).andReturn().getResponse();
        var input = SubtitleService.JSON.readTree(response.getContentAsByteArray()).get("confirmation");
        mvc.perform(post(route + "/activation").header("Authorization", admin).contentType("application/json")
                .content(input.toString())).andExpect(status().isOk());
        var row = db.queryForMap("select id, rights_root_id from subtitle_tracks where asset_id=?", other);
        var track = row.get("id");
        for (int i = 0; i < 2; i++) {
            mvc.perform(get(route + "/subtitles").header("Authorization",admin))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.tracks[0].blockedReason").value("HARD_OVERLAY"))
                    .andExpect(jsonPath("$.previewTrackIds").isEmpty()).andExpect(jsonPath("$.hardCleanupRequired").value(true));
            mvc.perform(get(route + "/preview").header("Authorization",admin))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.tracks").isEmpty());
            mvc.perform(get(route + "/subtitles/preview/1/" + track).header("Authorization",admin))
                    .andExpect(status().isNotFound());
        }
        var fields = binding();
        fields.putAll(Map.of("decision", "REVOKE", "scope", "SHARED_RIGHTS", "reason", "expired",
                "rightsRootIds", List.of(UUID.randomUUID())));
        send(fields,409);
        fields.put("rightsRootIds", List.of(row.get("rights_root_id")));
        send(fields,200);
        assertThat(service.snapshot(other,"review")).containsEntry("status","REVOKED").containsEntry("setRevision","1");
        mvc.perform(get(route + "/subtitles").header("Authorization",admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.tracks[0].blockedReason").value("RIGHTS_REVOKED"));
        mvc.perform(get(base + "/subtitles/preview/1/" + ids().getFirst()).header("Authorization",admin))
                .andExpect(status().isNotFound());
        var query = delete(route + "/subtitles/" + track).header("Authorization",admin);
        var mapping = new HashMap<>(service.snapshot(other, "list"));
        for (String key : List.of("titleId","episodeId","ordinal","attempt","setRevision","reviewRevision")) {
            query.param(key, mapping.get(key).toString());
        }
        query.param("expectedActivationGeneration", mapping.get("activationGeneration").toString());
        mvc.perform(query).andExpect(status().isNoContent());
        assertThat(service.snapshot(other,"list")).containsEntry("hardCleanupRequired", true);
        var reapprove = binding();
        reapprove.put("attempt","1");
        reapprove.put("setRevision","2");
        reapprove.put("reviewRevision","4");
        reapprove.putAll(Map.of("decision","APPROVE","mode","HARD","rightsReference","independent",
                "qaScope","whole","cutIdentity","B","sourceMethods",List.of("HUMAN"),"flagDispositions",List.of(),
                "hardsubConfirmed",true,"samples",samples(0,6000),"checks",checks()));
        mvc.perform(put(route + "/vietsub-review").header("Authorization",admin)
                .contentType("application/json").content(SubtitleService.JSON.writeValueAsBytes(reapprove)))
                .andExpect(status().isOk());
        assertThat(service.snapshot(other,"list")).containsEntry("hardCleanupRequired", false);
    }

    private UUID candidate(int seconds) {
        UUID asset = UUID.randomUUID();
        DatabaseFixtures.insertAsset(db, asset, episode, "READY", seconds, "fixture", asset.toString(), "vod-hls",
                "video-assets/" + asset + "/attempt-1/master.m3u8", null, null);
        DatabaseFixtures.readyJob(db, asset, 1);
        return asset;
    }

    private void switchTo(UUID asset, Activation.Timeline cut, Activation.Effect effect) {
        var plan = selections.plan(asset, cut);
        assertThat(plan.reasons()).isEmpty();
        assertThat(plan.confirmation().expectedEffect()).isEqualTo(effect);
        selections.activate(asset, plan.confirmation(), adminSession);
    }

    private void approveSidecar(UUID asset) {
        var fields = binding(asset);
        fields.putAll(Map.of("mode", "SIDECAR", "decision", "APPROVE", "rightsReference", "test", "qaScope", "test",
                "cutIdentity", "test", "sourceMethods", List.of("HUMAN"), "flagDispositions", List.of(),
                "hardsubConfirmed", false, "samples", samples(0,6000), "checks", checks()));
        service.write(asset, null, "review", SubtitleService.JSON.writeValueAsString(fields), null, adminSession);
    }

    @Test
    void unconfirmedOwnIsFencedOnBothCutsAndCandidateRejectionLeavesThePublicSelectionAlone() throws Exception {
        UUID live = candidate(6);
        DatabaseFixtures.approveHard(db, live, adminId, 1);
        publish();
        uploadTrack(null, false);
        for (var cut : Activation.Timeline.values()) {
            assertThat(selections.plan(id, cut).reasons()).contains(Activation.Block.ACTIVATION_CONFLICT);
        }
        var rejection = binding();
        rejection.putAll(Map.of("decision", "REVOKE", "scope", "ASSET", "reason", "fix dialogue timing"));
        send(rejection, 200);
        assertThat(db.queryForObject("select asset_id from released_episode_assets where episode_id=?",
                UUID.class, episode)).isEqualTo(live);
        assertThat(db.queryForObject("select status from titles where id=?", String.class, title)).isEqualTo("PUBLISHED");
        assertThat(db.queryForObject("select reason from vietsub_reviews where asset_id=?", String.class, id))
                .isEqualTo("fix dialogue timing");
        var own = ids();
        decide("SIDECAR");
        switchTo(id, Activation.Timeline.SAME, Activation.Effect.KEEP);
        assertThat(ids()).isEqualTo(own);
        switchTo(live, Activation.Timeline.NEW, Activation.Effect.KEEP);
        switchTo(id, Activation.Timeline.NEW, Activation.Effect.KEEP);
        assertThat(ids()).isEqualTo(own);
    }

    @Test
    void carryKeepsEqualTrackAndApprovalThenNewDropsOnlyInheritedTracks() throws Exception {
        uploadTrack(null, false);
        decide("SIDECAR");
        DatabaseFixtures.selectApproved(db, id);
        var same = Activation.Timeline.SAME;
        UUID target = candidate(6);
        UUID shorter = candidate(1);
        assertThat(selections.plan(shorter, same).reasons()).contains(Activation.Block.ACTIVATION_CARRY_INVALID);
        publish();
        assertThat(selections.plan(target, same).reasons()).contains(Activation.Block.VIETSUB_REQUIRED);
        db.update("update titles set status='DRAFT' where id=?", title);
        switchTo(target, same, Activation.Effect.COPY);
        approveSidecar(target);
        var copy = db.queryForMap("select id, rights_root_id, origin from subtitle_tracks where asset_id=?", target);
        assertThat(copy.get("origin")).isEqualTo("CARRIED");
        assertThat(copy.get("rights_root_id")).isEqualTo(ids().getFirst());
        var approved = service.snapshot(target, "review");
        switchTo(id, same, Activation.Effect.KEEP);
        switchTo(target, same, Activation.Effect.KEEP);
        assertThat(service.snapshot(target, "review")).containsEntry("status","APPROVED")
                .containsEntry("reviewRevision",approved.get("reviewRevision")).containsEntry("setRevision","1");
        assertThat(db.queryForObject("select id from subtitle_tracks where asset_id=?", UUID.class, target))
                .isEqualTo(copy.get("id"));
        switchTo(id, same, Activation.Effect.KEEP);
        switchTo(target, Activation.Timeline.NEW, Activation.Effect.DROP);
        assertThat(service.snapshot(target,"review")).containsEntry("setRevision","2").containsEntry("status","PENDING");
        assertThat(db.queryForObject("select count(*) from subtitle_tracks where asset_id=?", Integer.class, target))
                .isZero();
        assertThat(ids()).hasSize(1);
    }

    @Test
    void editedRightsSurviveTwoCopiesAndSharedRevocationEvenWithoutStorage() throws Exception {
        uploadTrack(null, false);
        decide("SIDECAR");
        DatabaseFixtures.selectApproved(db, id);
        UUID second = candidate(6);
        UUID third = candidate(6);
        switchTo(second, Activation.Timeline.SAME, Activation.Effect.COPY);
        var shift = binding(second);
        shift.put("offsetMs", 25);
        service.write(second, null, "offset", SubtitleService.JSON.writeValueAsString(shift), null, adminSession);
        assertThat(db.queryForObject("select origin from subtitle_tracks where asset_id=?", String.class, second))
                .isEqualTo("OWN");
        approveSidecar(second);
        switchTo(third, Activation.Timeline.SAME, Activation.Effect.COPY);
        approveSidecar(third);
        publish();
        when(storage.get(anyString(), anyString())).thenThrow(new java.io.IOException("fixture offline"));
        var input = binding();
        input.putAll(Map.of("decision", "REVOKE", "scope", "SHARED_RIGHTS", "reason", "expired",
                "rightsRootIds", List.of(ids().getFirst())));
        send(input,200);
        for (UUID asset : List.of(id, second, third)) {
            assertThat(service.snapshot(asset,"review")).containsEntry("status","REVOKED");
            assertThat((List<?>) service.snapshot(asset,"list").get("previewTrackIds")).isEmpty();
        }
        assertThat(db.queryForObject("select status from titles where id=?", String.class, title)).isEqualTo("DRAFT");
        assertThat(db.queryForObject("select active_video_asset_id from episodes where id=?", UUID.class, episode))
                .isEqualTo(third);
    }
}
