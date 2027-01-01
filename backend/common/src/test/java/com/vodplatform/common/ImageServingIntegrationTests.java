package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.service.FranchiseService;
import com.vodplatform.common.storage.ImageReads;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"server.address=127.0.0.1", "auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class ImageServingIntegrationTests implements PostgresTestDatabase {
    @org.springframework.boot.test.web.server.LocalServerPort int port;
    @Autowired MockMvc mvc;
    @Autowired FranchiseService franchises;
    @Autowired jakarta.persistence.EntityManagerFactory entities;
    @jakarta.persistence.PersistenceContext jakarta.persistence.EntityManager persistence;
    @Autowired org.springframework.security.oauth2.jwt.JwtDecoder decoder;
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager transactions;
    @MockitoBean ImageReads reads;
    @RegisterExtension final BearerSessionFixture sessions = new BearerSessionFixture();
    private final UUID title = UUID.randomUUID();
    private final UUID version = UUID.randomUUID();
    private final String path = "/api/v1/titles/" + title + "/images/poster/" + version + "/p192";
    private final String grant = """
            {"ownerType":"title","ownerId":"%s","kind":"poster","version":"%s"}
            """.formatted(title, version);
    private String bearer;

    @BeforeEach
    void setup() {
        bearer = "Bearer " + sessions.token("ROLE_USER");
        DatabaseFixtures.insertTitle(jdbc, title, "Image", "image-" + title, "Fixture",
                "PUBLISHED", "TV_SEASON", 2026, null, null);
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            jdbc.update("""
                    INSERT INTO title_image_sets(version,title_id,kind,is_current,published_at,selected)
                    VALUES (?,?,'poster',true,now(),ARRAY['p192'])
                    """, version, title);
            jdbc.update("""
                    INSERT INTO title_image_variants(version,title_id,kind,variant,width,height,byte_length,sha256)
                    VALUES (?,?,'poster','p192',192,288,1,sha256('a'))
                    """, version, title);
        });
    }

    @AfterEach
    void cleanup() {
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            jdbc.update("DELETE FROM title_image_variants WHERE title_id=?", title);
            jdbc.update("DELETE FROM title_image_sets WHERE title_id=?", title);
            jdbc.update("DELETE FROM titles WHERE id=?", title);
        });
    }

    @Test
    void grantIsPositionalAndDoesNotCacheVisibility() throws Exception {
        mvc.perform(get(path)).andExpect(status().isUnauthorized())
                .andExpect(header().string("Cache-Control", "no-store"));
        String duplicate = grant.replace("{", "{\"kind\":\"frame\",");
        mvc.perform(post("/api/v1/images/grants").contentType("application/json").content("[" + duplicate + "]")
                .header("Authorization", bearer)).andExpect(status().isBadRequest());
        String batch = "[" + grant + "," + grant.replace("poster", "backdrop") + "]";
        mvc.perform(post("/api/v1/images/grants").contentType("application/json").content(batch)
                        .header("Authorization", bearer)).andExpect(status().isOk())
                .andExpect(jsonPath("$[0]").value(true)).andExpect(jsonPath("$[1]").value(false));
        mvc.perform(post("/api/v1/images/grants").contentType("application/json")
                        .content("[" + grant + "," + grant + "]").header("Authorization", bearer))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/images/grants").contentType("application/json")
                        .content(" ".repeat(16385)).header("Authorization", bearer))
                .andExpect(status().isPayloadTooLarge());
        mvc.perform(get("/api/v1/titles/" + title).header("Authorization", bearer))
                .andExpect(status().isOk()).andExpect(jsonPath("$.posterImage.variants[0].path")
                        .value(path.substring("/api/v1".length())));
        mvc.perform(get("/api/v1/admin/titles").header("Authorization", "Bearer " + sessions.token("ROLE_ADMIN")))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].posterImage.variants[0].path")
                        .value("/admin" + path.substring("/api/v1".length())));
        jdbc.update("UPDATE titles SET status='DRAFT' WHERE id=?", title);
        mvc.perform(post("/api/v1/images/grants").contentType("application/json").content(batch)
                        .header("Authorization", bearer)).andExpect(status().isOk())
                .andExpect(jsonPath("$[0]").value(false));
    }

    @Test
    @org.springframework.transaction.annotation.Transactional
    void adminListProjectsExplicitNullForMissingPoster() throws Exception {
        UUID draft = UUID.randomUUID();
        DatabaseFixtures.insertTitle(jdbc, draft, "No poster", "draft-" + draft, "Fixture",
                "DRAFT", "TV_SEASON", 2026, null, null);
        mvc.perform(get("/api/v1/admin/titles").param("status", "DRAFT")
                        .header("Authorization", "Bearer " + sessions.token("ROLE_ADMIN")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(draft.toString()))
                .andExpect(jsonPath("$.items[0].posterImage").hasJsonPath())
                .andExpect(jsonPath("$.items[0].posterImage").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.items[0].backdropImage").doesNotHaveJsonPath());
    }

    @Test
    void unsupportedMethodsRequireAuthenticationAndNeverStartStorage() throws Exception {
        for (String method : java.util.List.of("HEAD", "PUT", "OPTIONS")) {
            var request = org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                    .request(org.springframework.http.HttpMethod.valueOf(method), path)
                    .with(com.vodplatform.common.contract.ContractValidation.offContract("Unsupported image method"));
            mvc.perform(request).andExpect(status().isUnauthorized());
            mvc.perform(request.header("Authorization", bearer)).andExpect(status().isMethodNotAllowed())
                    .andExpect(header().string("Allow", "GET")).andExpect(header().string("Cache-Control", "no-store"));
        }
        org.mockito.Mockito.verifyNoInteractions(reads);
    }

    @Test
    void wholeResponseIgnoresValidatorsAndRange() throws Exception {
        when(reads.fetch(any())).thenReturn(CompletableFuture.completedFuture(new byte[]{97}));
        var request = mvc.perform(get(path).header("Authorization", bearer)
                .header("Range", "bytes=1-").header("If-None-Match", "*")).andReturn();
        mvc.perform(asyncDispatch(request)).andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "image/webp"))
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().doesNotExist("ETag")).andExpect(header().string("Content-Length", "1"))
                .andExpect(result -> assertThat(result.getResponse().getContentAsByteArray()).containsExactly(97));
    }

    @Test
    void baseWithoutSandboxRefusesNewUploadsBeforeParsing() throws Exception {
        mvc.perform(post("/api/v1/admin/titles/" + title + "/images/poster")
                        .header("Authorization", "Bearer " + sessions.token("ROLE_ADMIN"))
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType("multipart/form-data; boundary=fixture").content("not a multipart body"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("UPLOAD_CAPACITY_UNAVAILABLE"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM image_jobs WHERE title_id=?", Integer.class, title))
                .isZero();
    }

    @Test
    void draftAndArchivedDerivativesRequireAdminPathsAndFreshAdminAuthority() throws Exception {
        String admin = "Bearer " + sessions.token("ROLE_ADMIN");
        String adminPath = path.replace("/api/v1/", "/api/v1/admin/");
        when(reads.fetch(any())).thenReturn(CompletableFuture.completedFuture(new byte[]{97}));
        mvc.perform(get(adminPath).header("Authorization", bearer)).andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/admin/images/grants").header("Authorization", bearer)
                .contentType("application/json").content("[" + grant + "]")).andExpect(status().isForbidden());
        org.mockito.Mockito.verifyNoInteractions(reads);
        for (String state : java.util.List.of("DRAFT", "ARCHIVED")) {
            jdbc.update("UPDATE titles SET status=? WHERE id=?", state, title);
            mvc.perform(get("/api/v1/admin/titles/" + title).header("Authorization", admin))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.posterImage.variants[0].path")
                            .value(adminPath.substring("/api/v1".length())));
            mvc.perform(get("/api/v1/admin/titles").param("status", state).header("Authorization", admin))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].posterImage.variants[0].path")
                            .value(adminPath.substring("/api/v1".length())));
            var request = mvc.perform(get(adminPath).header("Authorization", admin)).andReturn();
            mvc.perform(asyncDispatch(request)).andExpect(status().isOk())
                    .andExpect(header().string("Cache-Control", "no-store"));
            mvc.perform(post("/api/v1/admin/images/grants").header("Authorization", admin)
                    .contentType("application/json").content("[" + grant + "]"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$[0]").value(true));
            mvc.perform(post("/api/v1/images/grants").header("Authorization", admin)
                    .contentType("application/json").content("[" + grant + "]"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$[0]").value(false));
        }
    }

    @Test
    void absenceAndInvalidVersionsAreIndistinguishableEvenToAdmin() throws Exception {
        var admin = "Bearer " + sessions.token("ROLE_ADMIN");
        jdbc.update("UPDATE titles SET status='DRAFT' WHERE id=?", title);
        for (var url : java.util.List.of(path, path.replace(version.toString(), "invalid"))) {
            var request = mvc.perform(get(url).header("Authorization", admin)
                    .header("X-Request-ID", "image-test")).andReturn();
            mvc.perform(asyncDispatch(request)).andExpect(status().isNotFound())
                    .andExpect(header().string("X-Request-ID", "image-test"))
                    .andExpect(jsonPath("$.requestId").value("image-test"))
                    .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
        }
        org.mockito.Mockito.verifyNoInteractions(reads);
    }

    @Test
    void storageFailureReturnsCorrelatedNoStoreError() throws Exception {
        when(reads.fetch(any())).thenReturn(CompletableFuture.failedFuture(new java.io.IOException()));
        var request = mvc.perform(get(path).header("Authorization", bearer)
                .header("X-Request-ID", "image-outage")).andReturn();
        mvc.perform(asyncDispatch(request)).andExpect(status().isServiceUnavailable())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.requestId").value("image-outage"))
                .andExpect(jsonPath("$.code").value("SERVICE_UNAVAILABLE"));
    }

    @Test
    void roleLossDuringReadBypassesWarmSession() throws Exception {
        var pending = new CompletableFuture<byte[]>();
        when(reads.fetch(any())).thenReturn(pending);
        mvc.perform(get("/api/v1/titles/" + title).header("Authorization", bearer)).andExpect(status().isOk());
        var request = mvc.perform(get(path).header("Authorization", bearer)).andReturn();
        org.mockito.Mockito.verify(reads, org.mockito.Mockito.timeout(2000)).fetch(any());
        var user = UUID.fromString(decoder.decode(bearer.substring(7)).getSubject());
        jdbc.update("DELETE FROM user_roles WHERE user_id=?", user);
        pending.complete(new byte[]{97});
        mvc.perform(asyncDispatch(request)).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/images/grants").contentType("application/json")
                        .content("[" + grant + "]").header("Authorization", bearer))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void servletDisconnectSignalCancelsWithoutWaitingForDeadline() throws Exception {
        var pending = new CompletableFuture<byte[]>();
        when(reads.fetch(any())).thenReturn(pending);
        var request = mvc.perform(get(path).header("Authorization", bearer)).andReturn().getRequest();
        org.mockito.Mockito.verify(reads, org.mockito.Mockito.timeout(2000)).fetch(any());
        var context = (org.springframework.mock.web.MockAsyncContext) request.getAsyncContext();
        var disconnect = new jakarta.servlet.AsyncEvent(context, request, context.getResponse(),
                new java.io.IOException("Disconnected"));
        for (var listener : context.getListeners()) listener.onError(disconnect);
        pending.handle((data, error) -> true).get(1, java.util.concurrent.TimeUnit.SECONDS);
        assertThat(pending.isCancelled()).isTrue();
        assertThat(pending.completeExceptionally(new java.io.IOException("Late failure"))).isFalse();
        context.complete();
    }

    @Test
    void transportDisconnectCancelsStalledReadByCallerDeadline() throws Exception {
        var pending = new CompletableFuture<byte[]>();
        when(reads.fetch(any())).thenReturn(pending);
        long start = System.nanoTime();
        try (var socket = new java.net.Socket("127.0.0.1", port)) {
            socket.setSoLinger(true, 0);
            String headers = "GET " + path + " HTTP/1.1\r\nHost: localhost\r\nAuthorization: " + bearer + "\r\n\r\n";
            socket.getOutputStream().write(headers.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            org.mockito.Mockito.verify(reads, org.mockito.Mockito.timeout(2000)).fetch(any());
        }
        pending.handle((data, error) -> true).get(6, java.util.concurrent.TimeUnit.SECONDS);
        assertThat(pending.isCancelled()).isTrue();
        assertThat(pending.complete(new byte[]{97})).isFalse();
        org.slf4j.LoggerFactory.getLogger(getClass()).info("Image socket cancellation ms={}",
                (System.nanoTime() - start) / 1_000_000);
    }

    @Test
    void nestedPostersAreBatchedWithoutMultiplyingPageRows() {
        var template = new TransactionTemplate(transactions);
        template.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_REPEATABLE_READ);
        template.executeWithoutResult(tx -> {
            tx.setRollbackOnly();
            var franchise = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO franchises(id,name,slug,status,created_at,updated_at)
                    VALUES (?,'Series',?,'PUBLISHED',now(),now())
                    """, franchise, "series-" + franchise);
            jdbc.update("""
                    INSERT INTO titles(id,title,slug,description,status,content_type,created_at,updated_at,
                                       franchise_id,franchise_order,franchise_role)
                    SELECT gen_random_uuid(),'Part ' || n,? || n,'Part','PUBLISHED','TV_SEASON',now(),now(),?,n,'MAIN'
                    FROM generate_series(1,101) n
                    """, "part-" + franchise + "-", franchise);
            jdbc.update("""
                    INSERT INTO title_image_sets(version,title_id,kind,is_current,published_at,selected)
                    SELECT gen_random_uuid(),id,'poster',true,now(),ARRAY['p192','p384']
                    FROM titles WHERE franchise_id=?
                    """, franchise);
            jdbc.update("""
                    INSERT INTO title_image_variants(version,title_id,kind,variant,width,height,byte_length,sha256)
                    SELECT s.version,s.title_id,s.kind,v.id,v.w,v.h,1,sha256('a')
                    FROM title_image_sets s JOIN titles t ON t.id=s.title_id
                    CROSS JOIN (VALUES ('p192',192,288),('p384',384,576)) v(id,w,h)
                    WHERE t.franchise_id=?
                    """, franchise);
            var stats = entities.unwrap(org.hibernate.SessionFactory.class).getStatistics();
            boolean enabled = stats.isStatisticsEnabled();
            stats.setStatisticsEnabled(true);
            try {
                Long baseline = null;
                Long adminBaseline = null;
                for (int size : java.util.List.of(1, 24, 100)) {
                    // All pages start cold even though the rollback fixture shares one transaction.
                    persistence.clear();
                    long before = stats.getPrepareStatementCount();
                    var page = franchises.get(franchise, 0, size, "viewing");
                    long statements = stats.getPrepareStatementCount() - before;
                    if (baseline == null) baseline = statements;
                    assertThat(statements).isBetween(5L, 6L).isEqualTo(baseline);
                    assertThat(page.items()).hasSize(size).allSatisfy(part ->
                            assertThat(part.title().artwork().posterImage().variants()).extracting(v -> v.width())
                                    .containsExactly(192, 384));
                    persistence.clear();
                    long start = stats.getPrepareStatementCount();
                    var admin = franchises.getAdmin(franchise, 0, size, null);
                    assertThat(admin.orderVersion()).isEqualTo("0");
                    assertThat(admin.items()).allSatisfy(item -> assertThat(item.version()).isEqualTo("0"));
                    long adminSql = stats.getPrepareStatementCount() - start;
                    if (adminBaseline == null) adminBaseline = adminSql;
                    assertThat(adminSql).isBetween(5L, 6L).isEqualTo(adminBaseline);
                    assertThat(admin.items()).hasSize(size).allSatisfy(part ->
                            assertThat(part.title().artwork().posterImage().variants())
                                    .hasSize(2).allSatisfy(v -> assertThat(v.path())
                                            .startsWith("/admin/titles/" + part.title().id() + "/images/poster/")));
                    org.slf4j.LoggerFactory.getLogger(getClass()).info("Nested size={} SQL={} adminSQL={}",
                            size, statements, adminSql);
                }
            } finally {
                stats.setStatisticsEnabled(enabled);
            }
        });
    }

    @Test
    void frameAndDurationUseTheSameAttemptEvenWithoutProgress() throws Exception {
        UUID episode = UUID.randomUUID();
        UUID asset = UUID.randomUUID();
        UUID frame = UUID.randomUUID();
        UUID backdrop = UUID.randomUUID();
        var framePath = "/episodes/" + episode + "/images/frame/" + frame + "/w320";
        var list = "/api/v1/titles/" + title + "/episodes";
        var transaction = new TransactionTemplate(transactions);
        transaction.executeWithoutResult(tx -> {
            jdbc.update("""
                    INSERT INTO title_image_sets(version,title_id,kind,is_current,published_at,selected)
                    VALUES (?,?,'backdrop',true,now(),ARRAY['w320'])
                    """, backdrop, title);
            jdbc.update("""
                    INSERT INTO title_image_variants(version,title_id,kind,variant,width,height,byte_length,sha256)
                    VALUES (?,?,'backdrop','w320',320,180,1,sha256('a'))
                    """, backdrop, title);
            jdbc.update("""
                    INSERT INTO episodes(id,title_id,ordinal,status,created_at,updated_at)
                    VALUES (?,?,1,'PUBLISHED',now(),now())
                    """, episode, title);
            jdbc.update("""
                    INSERT INTO video_assets(id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at,
                                             duration_seconds,hls_master_object_key)
                    VALUES (?,?,'raw',?,'READY',now(),now(),120,?)
                    """, asset, episode, asset.toString(), "video-assets/" + asset + "/attempt-1/master.m3u8");
            jdbc.update("""
                    INSERT INTO encoding_jobs(id,video_asset_id,status,attempt,queued_at)
                    SELECT gen_random_uuid(),?,'READY',n,now() FROM (VALUES(1),(10)) a(n)
                    """, asset);
            DatabaseFixtures.approveHard(jdbc, asset,
                    UUID.fromString(decoder.decode(bearer.substring(7)).getSubject()), 1);
            jdbc.update("""
                    INSERT INTO asset_frame_sets
                    VALUES (?,?,1,0,0,0,1,90000,0,0,'fixture',ARRAY['w320','w640'])
                    """, frame, asset);
            jdbc.update("""
                    INSERT INTO asset_frame_variants(version,video_asset_id,attempt,variant,
                                                     width,height,byte_length,sha256)
                    SELECT ?,?,1,v.id,v.w,v.h,1,sha256('a')
                    FROM (VALUES ('w640',640,360),('w320',320,180)) v(id,w,h)
                    """, frame, asset);
        });
        try {
            mvc.perform(get("/api/v1/episodes/" + episode).header("Authorization", bearer)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.title.posterImage.version").value(version.toString()))
                    .andExpect(jsonPath("$.title.backdropImage.version").value(backdrop.toString()));
            mvc.perform(get(list).header("Authorization", bearer)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.items.length()").value(1))
                    .andExpect(jsonPath("$.items[0].durationSeconds").value(120))
                    .andExpect(jsonPath("$.items[0].frameImage.variants[0].path").value(framePath))
                    .andExpect(jsonPath("$.items[0].frameImage.variants[1].width").value(640));
            var pending = new CompletableFuture<byte[]>();
            when(reads.fetch(any())).thenReturn(pending);
            var request = mvc.perform(get("/api/v1" + framePath).header("Authorization", bearer)).andReturn();
            org.mockito.Mockito.verify(reads, org.mockito.Mockito.timeout(2000)).fetch(any());
            jdbc.update("UPDATE video_assets SET hls_master_object_key=?, duration_seconds=90 WHERE id=?",
                    "video-assets/" + asset + "/attempt-10/master.m3u8", asset);
            DatabaseFixtures.removeRelease(jdbc, asset);
            DatabaseFixtures.approveHard(jdbc, asset,
                    UUID.fromString(decoder.decode(bearer.substring(7)).getSubject()), 10);
            pending.complete(new byte[]{97});
            mvc.perform(asyncDispatch(request)).andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("EPISODE_NOT_FOUND"));
            mvc.perform(get(list).header("Authorization", bearer)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.items[0].durationSeconds").value(90))
                    .andExpect(jsonPath("$.items[0].frameImage").value(org.hamcrest.Matchers.nullValue()));
        } finally {
            transaction.executeWithoutResult(tx -> {
                jdbc.update("DELETE FROM asset_frame_variants WHERE version=?", frame);
                jdbc.update("DELETE FROM asset_frame_sets WHERE version=?", frame);
                jdbc.update("DELETE FROM encoding_jobs WHERE video_asset_id=?", asset);
                DatabaseFixtures.removeRelease(jdbc, asset);
                jdbc.update("DELETE FROM video_assets WHERE id=?", asset);
                jdbc.update("DELETE FROM episodes WHERE id=?", episode);
            });
        }
    }

    @Test
    void freshMappingAfterReadPreventsLateDelivery() throws Exception {
        var pending = new CompletableFuture<byte[]>();
        when(reads.fetch(any())).thenReturn(pending);
        var request = mvc.perform(get(path).header("Authorization", bearer)).andReturn();
        assertThat(request.getRequest().isAsyncStarted()).isTrue();
        org.mockito.Mockito.verify(reads, org.mockito.Mockito.timeout(2000)).fetch(any());
        jdbc.update("UPDATE titles SET status='DRAFT' WHERE id=?", title);
        pending.complete(new byte[]{97});
        mvc.perform(asyncDispatch(request)).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
    }
}
