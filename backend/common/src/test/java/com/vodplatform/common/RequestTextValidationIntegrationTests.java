package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.shared.validation.UnicodeText;
import jakarta.persistence.EntityManager;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** Exercises the real MVC mapper, field validation, service boundaries and PostgreSQL (#282). */
@SpringBootTest(properties = {
        "auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "CORS_ALLOWED_ORIGINS=http://localhost"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@Transactional
class RequestTextValidationIntegrationTests implements PostgresTestDatabase {
    private static final String TITLES = "/api/v1/admin/titles";
    private static final String GENRES = "/api/v1/admin/genres";
    private static final String PEOPLE = "/api/v1/admin/people";
    private static final String FRANCHISES = "/api/v1/admin/franchises";
    // Send literal JSON escape sequences. Encoding a lone Java surrogate directly as UTF-8
    // would replace it before it ever reached the API and invalidate the test.
    private static final String LONE_HIGH = "\"fixture-\\uD800-text\"";
    private static final String LONE_LOW = "\"fixture-\\uDFFF-text\"";
    private static final String VALUE = "\"replace-me\"";
    private static final String GOOD = "Đất Rừng 日本語 😀";
    private static final List<String> CATALOG_TABLES = List.of("titles", "episodes", "genres", "people",
            "franchises", "title_aliases", "title_genres", "title_credits", "title_search_names",
            "title_search_documents");

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired EntityManager entities;

    @RegisterExtension
    final BearerSessionFixture sessions = new BearerSessionFixture();

    @Test
    void rejectsMalformedTextAndNonStringScalarsOnCatalogWriteEndpointsWithoutChangingRows() throws Exception {
        String admin = "Bearer " + sessions.token("ROLE_ADMIN");
        String slug = "fixture-282-" + UUID.randomUUID();
        String genre = create(GENRES, nameBody("Genre " + slug), admin);
        String titleBody = titleBody(slug, "MOVIE", genre);
        String title = create(TITLES, titleBody, admin);
        String series = create(TITLES, titleBody(slug + "-series", "TV_SEASON", genre), admin);
        String episode = create(TITLES + "/" + series + "/episodes", """
                {"name":"Original episode","status":"DRAFT","expectedOrderVersion":"0"}
                """, admin);
        String person = create(PEOPLE, "{\"name\":\"Person " + slug + "\"}", admin);
        String franchiseBody = "{\"name\":\"Original franchise\",\"slug\":\"" + slug + "\",\"status\":\"DRAFT\"}";
        String franchise = create(FRANCHISES, franchiseBody, admin);
        String aliasPath = TITLES + "/" + title + "/aliases";
        call("PUT", aliasPath, "{\"aliases\":[{\"name\":\"Original alias\"}]}", admin)
                .andExpect(status().isOk());
        List<String> before = snapshot(CATALOG_TABLES);

        // Every JSON write endpoint with free text: test both a lone surrogate and non-string scalars.
        String newTitle = titleBody(slug + "-new", "MOVIE", genre);
        for (String method : List.of("POST", "PUT")) {
            String path = method.equals("POST") ? TITLES : TITLES + "/" + title;
            String body = method.equals("POST") ? newTitle : titleBody.replace("{", "{\"expectedVersion\":\"0\",");
            invalidVariants(method, path, body.replace("\"Original title\"", VALUE), "title", admin);
            String bodySlug = method.equals("POST") ? slug + "-new" : slug;
            invalidVariants(method, path, body.replace("\"" + bodySlug + "\"", VALUE), "slug", admin);
            invalidVariants(method, path, body.replace("\"Original description\"", VALUE), "description", admin);
            invalidVariants(method, path, body.replace("\"Original label\"", VALUE), "partLabel", admin);
            invalidVariants(method, path, body.replace("\"" + genre + "\"", VALUE), "genreIds[0]", admin);
            invalidVariants(method, path, body.replace("\"people\":[]", "\"people\":[{\"name\":" + VALUE
                    + ",\"role\":\"ACTOR\"}]"), "people[0].name", admin);
            invalidVariants(method, path, body.replace("\"people\":[]", "\"people\":[{\"personId\":\"" + person
                    + "\",\"name\":" + VALUE + ",\"role\":\"ACTOR\"}]"), "people[0].name", admin);
        }
        invalidVariants("POST", GENRES, "{\"name\":" + VALUE + "}", "name", admin);
        invalidVariants("PUT", GENRES + "/" + genre, "{\"name\":" + VALUE + ",\"expectedVersion\":\"0\"}",
                "name", admin);
        invalidVariants("POST", PEOPLE, "{\"name\":" + VALUE + "}", "name", admin);
        invalidVariants("PUT", PEOPLE + "/" + person, "{\"name\":" + VALUE + ",\"expectedVersion\":\"0\"}",
                "name", admin);
        for (String method : List.of("POST", "PUT")) {
            String path = method.equals("POST") ? FRANCHISES : FRANCHISES + "/" + franchise;
            String body = method.equals("POST") ? franchiseBody.replace(slug, slug + "-new")
                    : franchiseBody.replace("{", "{\"expectedVersion\":\"0\",");
            invalidVariants(method, path, body.replace("\"Original franchise\"", VALUE), "name", admin);
            String bodySlug = method.equals("POST") ? slug + "-new" : slug;
            invalidVariants(method, path, body.replace("\"" + bodySlug + "\"", VALUE), "slug", admin);
            invalidVariants(method, path, body.replace("\"status\"", "\"description\":" + VALUE + ",\"status\""),
                    "description", admin);
        }
        for (String field : List.of("displayLabel", "name", "synopsis")) {
            String body = "{\"" + field + "\":" + VALUE + ",\"status\":\"DRAFT\"}";
            invalidVariants("POST", TITLES + "/" + series + "/episodes",
                    body.replace("{", "{\"expectedOrderVersion\":\"1\","), field, admin);
            invalidVariants("PUT", "/api/v1/admin/episodes/" + episode,
                    body.replace("{", "{\"expectedVersion\":\"0\","), field, admin);
        }
        invalidVariants("PUT", aliasPath, "{\"aliases\":[{\"name\":" + VALUE + "}]}", "aliases[0].name", admin);
        invalidVariants("PUT", aliasPath, "{\"aliases\":[{\"name\":\"Valid alias\",\"locale\":" + VALUE + "}]}",
                "aliases[0].locale", admin);
        assertThat(snapshot(CATALOG_TABLES)).isEqualTo(before);
    }

    @Test
    void rejectsMalformedAuthProfileAndSearchTextWithoutPersistingOrCreatingSessions() throws Exception {
        String viewer = "Bearer " + sessions.token("ROLE_USER");
        String email = "fixture-282-" + UUID.randomUUID() + "@example.com";
        String register = "{\"email\":\"" + email + "\",\"password\":\"fixture-password\",\"displayName\":"
                + VALUE + "}";
        List<String> authTables = List.of("users", "user_roles", "auth_sessions", "refresh_tokens");
        List<String> before = snapshot(authTables);
        invalidVariants("POST", "/api/v1/auth/register", register, "displayName", null);
        invalidVariants("POST", "/api/v1/auth/register", register.replace(VALUE, "\"Valid name\"")
                .replace("\"" + email + "\"", VALUE), "email", null);
        invalidVariants("POST", "/api/v1/auth/register", register.replace(VALUE, "\"Valid name\"")
                .replace("\"fixture-password\"", VALUE), "password", null);
        invalidVariants("POST", "/api/v1/auth/login", "{\"email\":\"" + email + "\",\"password\":" + VALUE + "}",
                "password", null);
        invalidVariants("POST", "/api/v1/auth/login", "{\"email\":" + VALUE + ",\"password\":\"fixture-password\"}",
                "email", null);
        assertThat(snapshot(authTables)).isEqualTo(before);
        List<String> usersBefore = snapshot(List.of("users"));
        invalidVariants("PUT", "/api/v1/users/me", "{\"displayName\":" + VALUE + "}", "displayName", viewer);
        invalidVariants("POST", "/api/v1/search", "{\"q\":" + VALUE + "}", "q", viewer);
        invalidVariants("POST", "/api/v1/search", "{\"q\":\"valid search\",\"genre\":" + VALUE + "}", "genre", viewer);
        assertThat(snapshot(List.of("users"))).isEqualTo(usersBefore);
    }

    @Test
    void acceptsAndStoresUnicodeInTitleMetadataGenresPeopleAndAliases() throws Exception {
        String admin = "Bearer " + sessions.token("ROLE_ADMIN");
        String slug = "fixture-282-" + UUID.randomUUID();
        String genre = create(GENRES, nameBody("Genre " + GOOD), admin);
        String person = create(PEOPLE, nameBody("Person " + GOOD), admin);
        String body = titleBody(slug, "MOVIE", genre).replace("Original title", GOOD)
                .replace("Original description", GOOD).replace("Original label", GOOD)
                .replace("\"people\":[]", """
                        "people":[{"name":"Nested person %s","role":"ACTOR"},
                                  {"personId":"%s","name":"Ignored %s","role":"DIRECTOR"}]
                        """.formatted(GOOD, person, GOOD));
        String title = create(TITLES, body, admin);
        String aliasJson = mapper.writeValueAsString(Map.of("aliases", List.of(Map.of("name", GOOD))));
        call("PUT", TITLES + "/" + title + "/aliases", aliasJson, admin).andExpect(status().isOk());
        entities.flush();
        assertThat(jdbc.queryForMap("select title, description, part_label from titles where id = ?",
                UUID.fromString(title))).containsAllEntriesOf(Map.of("title", GOOD, "description", GOOD,
                        "part_label", GOOD));
        assertThat(storedText("select name from title_aliases where title_id = ?", title)).isEqualTo(GOOD);
        assertThat(storedText("select name from genres where id = ?", genre)).isEqualTo("Genre " + GOOD);
        assertThat(storedText("select name from people where id = ?", person)).isEqualTo("Person " + GOOD);
        assertThat(jdbc.queryForList("""
                select genres.name from genres join title_genres on genres.id = title_genres.genre_id
                where title_genres.title_id = ?
                """, String.class, UUID.fromString(title))).containsExactly("Genre " + GOOD);
        assertThat(jdbc.queryForList("""
                select people.name from people join title_credits on people.id = title_credits.person_id
                where title_credits.title_id = ?
                """, String.class, UUID.fromString(title))).containsExactlyInAnyOrder("Nested person " + GOOD,
                        "Person " + GOOD);
    }

    @Test
    void acceptsAndStoresUnicodeInFranchiseAndEpisodeFields() throws Exception {
        String admin = "Bearer " + sessions.token("ROLE_ADMIN");
        String slug = "fixture-282-" + UUID.randomUUID();
        String franchiseBody = mapper.writeValueAsString(Map.of("name", GOOD, "description", GOOD,
                "slug", slug, "status", "DRAFT"));
        String franchise = create(FRANCHISES, franchiseBody, admin);
        String genre = create(GENRES, nameBody("Genre " + slug), admin);
        String series = create(TITLES, titleBody(slug, "TV_SEASON", genre), admin);
        String episodeBody = mapper.writeValueAsString(Map.of("displayLabel", GOOD, "name", GOOD,
                "synopsis", GOOD, "status", "DRAFT", "expectedOrderVersion", "0"));
        String episode = create(TITLES + "/" + series + "/episodes", episodeBody, admin);
        entities.flush();
        assertThat(jdbc.queryForMap("select name, description from franchises where id = ?",
                UUID.fromString(franchise))).containsAllEntriesOf(Map.of("name", GOOD, "description", GOOD));
        assertThat(jdbc.queryForMap("select display_label, name, synopsis from episodes where id = ?",
                UUID.fromString(episode))).containsAllEntriesOf(Map.of("display_label", GOOD, "name", GOOD,
                        "synopsis", GOOD));
    }

    @Test
    void acceptsUnicodeInRegistrationLoginAndProfile() throws Exception {
        String email = "fixture-282-" + UUID.randomUUID() + "@example.com";
        String password = "test-" + GOOD;
        String registration = mapper.writeValueAsString(Map.of("email", email, "password", password,
                "displayName", GOOD));
        call("POST", "/api/v1/auth/register", registration, null).andExpect(status().isCreated())
                .andExpect(jsonPath("$.email").value(email)).andExpect(jsonPath("$.displayName").value(GOOD));
        entities.flush();
        assertThat(jdbc.queryForObject("select display_name from users where email = ?", String.class, email))
                .isEqualTo(GOOD);
        String login = mapper.writeValueAsString(Map.of("email", email, "password", password));
        var response = call("POST", "/api/v1/auth/login", login, null).andExpect(status().isOk())
                .andReturn().getResponse();
        String bearer = "Bearer " + mapper.readTree(response.getContentAsByteArray()).path("accessToken").asString();
        String updated = "Profile " + GOOD;
        call("PUT", "/api/v1/users/me", mapper.writeValueAsString(Map.of("displayName", updated)), bearer)
                .andExpect(status().isOk()).andExpect(jsonPath("$.displayName").value(updated));
        entities.flush();
        assertThat(jdbc.queryForObject("select display_name from users where email = ?", String.class, email))
                .isEqualTo(updated);
    }

    @Test
    void acceptsUnicodeInSearchAndCatalogFilters() throws Exception {
        String admin = "Bearer " + sessions.token("ROLE_ADMIN");
        String slug = "fixture-282-" + UUID.randomUUID();
        String genre = create(GENRES, nameBody(GOOD), admin);
        String body = titleBody(slug, "TV_SEASON", genre).replace("Original title", GOOD);
        String title = create(TITLES, body, admin);
        jdbc.update("update titles set status='PUBLISHED' where id=?", UUID.fromString(title));
        String search = mapper.writeValueAsString(Map.of("q", GOOD, "genre", GOOD));
        call("POST", "/api/v1/search", search, admin).andExpect(status().isOk())
                .andExpect(jsonPath("$.query").value(GOOD)).andExpect(jsonPath("$.items[0].title.id").value(title));
        mvc.perform(get("/api/v1/titles").param("genre", GOOD).header("Authorization", admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].id").value(title));
        mvc.perform(get(PEOPLE).param("q", GOOD).header("Authorization", admin)).andExpect(status().isOk());
    }

    private String nameBody(String name) {
        return mapper.writeValueAsString(Map.of("name", name));
    }

    private String storedText(String sql, String id) {
        return jdbc.queryForObject(sql, String.class, UUID.fromString(id));
    }

    private void invalidVariants(String method, String path, String body, String field, String bearer)
            throws Exception {
        assertThat(body).contains(VALUE);
        for (String malformedText : List.of(LONE_HIGH, LONE_LOW)) {
            var result = call(method, path, body.replace(VALUE, malformedText), bearer)
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                    .andExpect(jsonPath("$.fieldErrors[*].field", hasItem(field)));
            // Slugs, UUIDs and language tags reject non-ASCII text through their own syntax rules.
            if (!field.equals("slug") && !field.endsWith(".locale") && !field.startsWith("genreIds[")) {
                var errors = mapper.readTree(result.andReturn().getResponse().getContentAsByteArray())
                        .path("fieldErrors");
                boolean found = false;
                for (var error : errors) {
                    if (field.equals(error.path("field").asString())
                            && UnicodeText.UNPAIRED_SURROGATE.equals(error.path("message").asString())) {
                        found = true;
                    }
                }
                assertThat(found).as("shared Unicode error for %s", field).isTrue();
            }
        }
        for (String scalar : List.of("123", "1.5", "true")) {
            call(method, path, body.replace(VALUE, scalar), bearer)
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
    }

    private ResultActions call(String method, String path, String body, String bearer) throws Exception {
        MockHttpServletRequestBuilder request = method.equals("POST") ? post(path) : put(path);
        request.contentType(MediaType.APPLICATION_JSON).content(body);
        if (bearer != null) {
            request.header("Authorization", bearer);
        }
        if (path.startsWith("/api/v1/auth/")) {
            request.header("Origin", "http://localhost");
        }
        return mvc.perform(request);
    }

    private String create(String path, String body, String bearer) throws Exception {
        var response = call("POST", path, body, bearer).andExpect(status().isCreated()).andReturn().getResponse();
        return mapper.readTree(response.getContentAsByteArray()).path("id").asString();
    }

    private List<String> snapshot(List<String> tables) {
        entities.flush();
        List<String> result = new ArrayList<>();
        for (String table : tables) {
            result.add(table);
            // Keep fixture row contents out of assertion output, including authentication data.
            result.addAll(jdbc.queryForList("select md5(to_jsonb(t)::text) from " + table + " t order by 1",
                    String.class));
        }
        return result;
    }

    private static String titleBody(String slug, String type, String genreId) {
        return """
                {"title":"Original title","slug":"%s","description":"Original description",
                 "partLabel":"Original label","genreIds":["%s"],"people":[],
                 "status":"DRAFT","contentType":"%s"}
                """.formatted(slug, genreId, type);
    }
}
