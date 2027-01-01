package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.CatalogInputs;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

@SpringBootTest(properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc
class TitleAliasApiIntegrationTests implements PostgresTestDatabase {
    private static final String TITLES = "/api/v1/admin/titles/";
    private static final String GENRE = "Search alias API fixture";

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();
    @Autowired private MockMvc mvc;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private MovieService titles;

    private UUID titleId;
    private String path;
    private String administrator;

    @BeforeEach
    void seed() {
        titleId = titles.create(new UpsertMovieRequest("Alias fixture", "alias-" + UUID.randomUUID(),
                "Synopsis", null, null, List.of(new CatalogInputs(jdbc).genre(GENRE)),
                List.of(), MovieStatus.DRAFT)).id();
        path = TITLES + titleId + "/aliases";
        administrator = "Bearer " + sessions.token("ROLE_ADMIN");
    }

    @AfterEach
    void removeFixture() {
        jdbc.update("DELETE FROM episodes WHERE title_id = ?", titleId);
        jdbc.update("DELETE FROM titles WHERE id = ?", titleId);
        jdbc.update("DELETE FROM genres WHERE name = ?", GENRE);
    }

    @Test
    void keepsIdWhenNormalizedNameRemainsAndIndexesOnlyRetainedAliases() throws Exception {
        String first = replace("""
                {"aliases":[{"name":"  Điện　Ảnh  ","locale":"vi"},{"name":"Alpha","kind":"ENGLISH"}]}
                """).andExpect(status().isOk())
                .andExpect(jsonPath("$[0].name").value("Alpha"))
                .andExpect(jsonPath("$[1].name").value("Điện Ảnh"))
                .andExpect(jsonPath("$[1].kind").value("OTHER"))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String retained = JsonPath.read(first, "$[1].id");
        String updated = replace("""
                {"aliases":[{"name":"Điện Ảnh","locale":"vi-VN","kind":"LOCALIZED"}]}
                """).andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].id").value(retained))
                .andExpect(jsonPath("$[0].locale").value("vi-VN"))
                .andExpect(jsonPath("$[0].kind").value("LOCALIZED"))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        mvc.perform(get(path).header(HttpHeaders.AUTHORIZATION, administrator))
                .andExpect(status().isOk()).andExpect(content().json(updated));
        assertThat(jdbc.queryForList("""
                SELECT folded_key FROM title_search_names WHERE title_id = ? AND source = 'ALIAS'
                """, String.class, titleId)).containsExactly("dien anh");

        titles.archive(titleId, "0");
        replace("{\"aliases\":[]}").andExpect(status().isOk()).andExpect(content().json("[]"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM title_search_names WHERE title_id = ?",
                Integer.class, titleId)).isEqualTo(1);
    }

    @Test
    void validatesNormalizedDuplicatesLocaleLengthAndListSizeWithoutChangingExistingAliases() throws Exception {
        replace("{\"aliases\":[{\"name\":\"Kept\"}]}").andExpect(status().isOk());
        replace("{\"aliases\":[{\"name\":\"Alias Name\"},{\"name\":\"Alias　Name \"}]}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("aliases[1].name"));
        replace("{\"aliases\":[{\"name\":\"Alias\",\"locale\":\"en_US\"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("aliases[0].locale"));
        replace("{\"aliases\":[{\"name\":\"  \"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("aliases[0].name"));
        replace("{\"aliases\":[{\"name\":\"Bad\\u0000Name\"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("aliases[0].name"));
        replace("{\"aliases\":[{\"name\":\"" + "a".repeat(256) + "\"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("aliases[0].name"));
        replace("{\"aliases\":[" + String.join(",", Collections.nCopies(21, "{\"name\":\"Alias\"}")) + "]}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.fieldErrors[0].field").value("aliases"));
        mvc.perform(get(path).header(HttpHeaders.AUTHORIZATION, administrator))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].name").value("Kept"));
    }

    @Test
    void guardsBothMethodsBeforeValidationAndReturnsTitleNotFoundForAdmin() throws Exception {
        String viewer = "Bearer " + sessions.token("ROLE_USER");
        String missing = TITLES + UUID.randomUUID() + "/aliases";
        mvc.perform(get(path)).andExpect(status().isUnauthorized());
        mvc.perform(put(path).contentType(MediaType.APPLICATION_JSON).content("{"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get(missing).header(HttpHeaders.AUTHORIZATION, viewer)).andExpect(status().isForbidden());
        mvc.perform(put(missing).header(HttpHeaders.AUTHORIZATION, viewer)
                        .contentType(MediaType.APPLICATION_JSON).content("{"))
                .andExpect(status().isForbidden());
        mvc.perform(get(missing).header(HttpHeaders.AUTHORIZATION, administrator))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
        mvc.perform(put(missing).header(HttpHeaders.AUTHORIZATION, administrator)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"aliases\":[]}"))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("TITLE_NOT_FOUND"));
    }

    private ResultActions replace(String body) throws Exception {
        return mvc.perform(put(path).header(HttpHeaders.AUTHORIZATION, administrator)
                .contentType(MediaType.APPLICATION_JSON).content(body));
    }
}
