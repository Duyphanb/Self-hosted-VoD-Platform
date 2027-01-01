package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc
class EditorDraftIntegrationTests implements PostgresTestDatabase {
    private static final String PATH = "/api/v1/admin/editor-drafts";
    private static final String SLOT = "editorial/new";
    private static final String FIRST = """
            {"item":null,"name":"Tựa đang gõ","description":"Tập 1","titleIds":[]}
            """;
    private static final String SECOND = FIRST.replace("Tập 1", "Tập 2");

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();
    @Autowired private MockMvc mvc;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper mapper;
    private final UUID owner = UUID.randomUUID();
    private final String email = owner + "@example.test";
    private String admin;
    private String otherDevice;

    @BeforeEach
    void signInTwice() {
        DatabaseFixtures.insertUser(jdbc, owner, email, "unused", "Editor", null);
        jdbc.update("insert into user_roles(user_id,role_id) select ?,id from roles where name='ROLE_ADMIN'", owner);
        admin = sessions.tokenFor(owner, email, "ROLE_ADMIN");
        otherDevice = sessions.tokenFor(owner, email, "ROLE_ADMIN");
    }

    @AfterEach
    void removeOwner() {
        DatabaseFixtures.removeUser(jdbc, owner);
        assertThat(jdbc.queryForObject("select count(*) from studio_editor_drafts where user_id=?",
                Long.class, owner)).isZero();
    }

    @Test
    void resumeAcrossSessionsAndOnlyClearTheVersionActuallySaved() throws Exception {
        load(admin).andExpect(jsonPath("$.version").value("0")).andExpect(jsonPath("$.payload").value(nullValue()))
                .andExpect(jsonPath("$.savedAt").value(nullValue()));
        var first = response(save(admin, "0", FIRST));
        var savedAt = Instant.parse(first.path("savedAt").asString());
        assertThat(savedAt).isEqualTo(jdbc.queryForObject(
                "select saved_at from studio_editor_drafts where user_id=? and slot=?",
                java.sql.Timestamp.class, owner, SLOT).toInstant());
        assertThat(first.path("version").asString()).isEqualTo("1");
        assertThat(response(load(otherDevice))).isEqualTo(first);
        assertThat(response(save(otherDevice, "1", FIRST))).isEqualTo(first);
        save(otherDevice, "1", SECOND).andExpect(status().isOk()).andExpect(jsonPath("$.version").value("2"));
        discard("1").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("EDITOR_DRAFT_CONFLICT"));
        save(admin, "1", SECOND).andExpect(status().isConflict());
        load(admin).andExpect(jsonPath("$.payload.description").value("Tập 2"));
        discard("2").andExpect(status().isOk()).andExpect(jsonPath("$.version").value("3"))
                .andExpect(jsonPath("$.payload").value(nullValue()))
                        .andExpect(jsonPath("$.savedAt").value(nullValue()));
        save(otherDevice, "2", FIRST).andExpect(status().isConflict());
        load(otherDevice).andExpect(jsonPath("$.version").value("3"))
                .andExpect(jsonPath("$.payload").value(nullValue()));
        assertThat(jdbc.queryForObject("select count(*) from editorial_collections where name=?",
                Long.class, "Tựa đang gõ")).isZero();
    }

    @Test
    void aDiscardCanFenceAnInFlightFirstSave() throws Exception {
        discard("0").andExpect(status().isOk()).andExpect(jsonPath("$.version").value("1"));
        save(otherDevice, "0", FIRST).andExpect(status().isConflict());
        load(admin).andExpect(jsonPath("$.payload").value(nullValue()));
    }

    @Test
    void twoConcurrentInitialWritersCannotBothWin() throws Exception {
        var barrier = new CyclicBarrier(2);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a = pool.submit(() -> {
                barrier.await(10, TimeUnit.SECONDS);
                return save(admin, "0", FIRST).andReturn().getResponse().getStatus();
            });
            var b = pool.submit(() -> {
                barrier.await(10, TimeUnit.SECONDS);
                return save(otherDevice, "0", SECOND).andReturn().getResponse().getStatus();
            });
            int first = a.get(30, TimeUnit.SECONDS);
            int second = b.get(30, TimeUnit.SECONDS);
            assertThat(List.of(first, second)).containsExactlyInAnyOrder(200, 409);
            var stored = response(load(admin));
            assertThat(stored.path("version").asString()).isEqualTo("1");
            assertThat(stored.path("payload")).isEqualTo(mapper.readTree(first == 200 ? FIRST : SECOND));
        }
    }

    @Test
    void adminAccountAndCurrentSessionAndRoleAreAllRequired() throws Exception {
        save(admin, "0", FIRST).andExpect(status().isOk());
        var stranger = sessions.token("ROLE_ADMIN");
        load(stranger).andExpect(jsonPath("$.payload").value(nullValue()));
        save(stranger, "0", SECOND).andExpect(status().isOk());
        load(admin).andExpect(jsonPath("$.payload.description").value("Tập 1"));
        load(sessions.token("ROLE_USER")).andExpect(status().isForbidden());
        mvc.perform(get(PATH).param("slot", SLOT)).andExpect(status().isUnauthorized());
        request(get(PATH).param("slot", SLOT).param("userId", owner.toString()), stranger)
                .andExpect(status().isBadRequest());
        jdbc.update("delete from user_roles where user_id=?", owner);
        load(admin).andExpect(status().isForbidden());
        save(otherDevice, "1", SECOND).andExpect(status().isForbidden());
        discard("1").andExpect(status().isForbidden());
        jdbc.update("update users set auth_epoch=auth_epoch+1 where id=?", owner);
        load(admin).andExpect(status().isUnauthorized());
        load(stranger).andExpect(jsonPath("$.payload.description").value("Tập 2"));
    }

    @Test
    void eachStudioFormRoundTripsAcrossSessionsWithoutWritingCatalogData() throws Exception {
        var title = UUID.randomUUID();
        var episode = UUID.randomUUID();
        var series = UUID.randomUUID();
        String fields = """
                {"name":"Draft","slug":"draft","description":"","displayLabel":"1","synopsis":"","status":"DRAFT"}
                """;
        String catalog = """
                {"version":"0","base":%s,"values":%s,"slugEdited":true}
                """.formatted(fields, fields);
        String values = """
                {"title":"A","slug":"","description":"","releaseYear":"","maturityRating":"","status":"DRAFT",
                 "partLabel":null,"genres":[],"version":"0","contentType":"TV_SEASON",
                 "people":[{"key":"row-1","personId":"","name":"Unresolved","role":"ACTOR","createUnknown":true}]}
                """;
        String movie = """
                {"base":%s,"values":%s,"slugEdited":false,"genreDraft":"Chưa xong","genreUnknown":false}
                """.formatted(values, values);
        String order = """
                {"base":{"orderVersion":"0","items":[{"id":"%s","label":"Tập 1"}]},
                 "ids":["%s"],"review":"conflict"}
                """.formatted(episode, episode);
        String bulk = """
                {"base":"0","draft":{"from":"2","to":"5","pattern":"{n}","names":"","paste":false},"preset":"{n}"}
                """;
        String home = """
                {"home":{"pinIds":[],"heroTitleIds":[],"defaultConsumed":false,"revision":"0"},
                 "pinIds":[],"heroTitleIds":[],"optOut":true}
                """;
        try {
            jdbc.update("""
                    INSERT INTO titles (id,title,slug,description,status,content_type,created_at,updated_at)
                    VALUES (?,'Draft',?,'Test','DRAFT','TV_SEASON',now(),now())
                    """, title, title.toString());
            jdbc.update("""
                    INSERT INTO episodes (id,title_id,ordinal,status,created_at,updated_at)
                    VALUES (?,?,1,'DRAFT',now(),now())
                    """, episode, title);
            jdbc.update("""
                    INSERT INTO franchises (id,name,slug,status,created_at,updated_at)
                    VALUES (?,?,?,'DRAFT',now(),now())
                    """, series, series.toString(), series.toString());
            roundTrip("title/" + title, movie);
            roundTrip("episode/" + title + "/" + episode, catalog);
            roundTrip("franchise/" + series, catalog);
            roundTrip("bulk/" + title, bulk);
            roundTrip("order/episodes/" + title, order);
            roundTrip("order/titles/" + series, order);
            roundTrip("editorial/home", home);
            roundTrip(SLOT, FIRST);
            request(get(PATH).param("slot", "episode/" + series + "/" + episode), admin)
                    .andExpect(status().isNotFound());
            for (var entry : java.util.Map.of("episodes", episode, "titles", title, "franchises", series).entrySet()) {
                assertThat(jdbc.queryForObject("select count(*) from " + entry.getKey()
                        + " where id=? and edit_version=0 and status='DRAFT'", Long.class, entry.getValue()))
                        .isEqualTo(1L);
            }
        } finally {
            jdbc.update("delete from episodes where id=?", episode);
            jdbc.update("delete from titles where id=?", title);
            jdbc.update("delete from franchises where id=?", series);
        }
    }

    private void roundTrip(String slot, String payload) throws Exception {
        var saved = response(request(put(PATH).param("slot", slot).contentType("application/json")
                .content(body("0", payload)), admin));
        assertThat(saved.path("payload")).isEqualTo(mapper.readTree(payload));
        assertThat(response(request(get(PATH).param("slot", slot), otherDevice))).isEqualTo(saved);
    }

    @Test
    void malformedSlotsVersionAndForeignPayloadsCannotEnterStorage() throws Exception {
        for (String field : List.of("file", "authorization", "videoAssetId", "qa", "userId")) {
            save(admin, "0", FIRST.replace("\"item\":", "\"" + field + "\":null,\"item\":"))
                    .andExpect(status().isBadRequest());
        }
        for (String bad : List.of("-1", "00", " 0", "9223372036854775808")) {
            save(admin, bad, FIRST).andExpect(status().isBadRequest());
            discard(bad).andExpect(status().isBadRequest());
        }
        request(put(PATH).param("slot", "title/new").contentType("application/json").content(body("0", FIRST)), admin)
                .andExpect(status().isBadRequest());
        request(get(PATH).param("slot", "episode/" + UUID.randomUUID() + "/" + UUID.randomUUID()), admin)
                .andExpect(status().isNotFound());
        request(get(PATH).param("slot", "qa/new"), admin).andExpect(status().isBadRequest());
        request(get(PATH).param("slot", SLOT, SLOT), admin).andExpect(status().isBadRequest());
        request(delete(PATH).param("slot", SLOT), admin).andExpect(status().isBadRequest());
        save(admin, "0", "null").andExpect(status().isBadRequest());
        String existing = """
                {"name":"Stored","description":"","titleIds":[],"status":"DRAFT",
                 "id":"%s","revision":"1","homeRevision":"3"}
                """.formatted(UUID.randomUUID());
        save(admin, "0", FIRST.replace("null", existing)).andExpect(status().isBadRequest());
        save(admin, "0", FIRST.replace("Tập 1", "a".repeat(1024 * 1024))).andExpect(status().is(413));
        assertThat(jdbc.queryForObject("select count(*) from studio_editor_drafts where user_id=?",
                Long.class, owner)).isZero();
    }

    private static String body(String expected, String payload) {
        return "{\"expectedVersion\":\"" + expected + "\",\"payload\":" + payload + "}";
    }

    private ResultActions save(String token, String version, String payload) throws Exception {
        return request(put(PATH).param("slot", SLOT).contentType("application/json")
                .content(body(version, payload)), token);
    }

    private ResultActions load(String token) throws Exception {
        return request(get(PATH).param("slot", SLOT), token);
    }

    private ResultActions discard(String version) throws Exception {
        return request(delete(PATH).param("slot", SLOT).param("expectedVersion", version), admin);
    }

    private ResultActions request(MockHttpServletRequestBuilder request, String token) throws Exception {
        return mvc.perform(request.header("Authorization", "Bearer " + token))
                .andExpect(header().string("Cache-Control", containsString("no-store")));
    }

    private JsonNode response(ResultActions result) throws Exception {
        return mapper.readTree(result.andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray());
    }
}
