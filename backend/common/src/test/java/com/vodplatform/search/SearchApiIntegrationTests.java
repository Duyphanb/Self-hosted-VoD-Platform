package com.vodplatform.search;

import static com.vodplatform.common.contract.ContractValidation.offContract;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.vodplatform.catalog.dto.MovieCreditInput;
import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest;
import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest.Alias;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.CreditRole;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.BrowseQuery;
import com.vodplatform.catalog.service.MovieVisibility;
import com.vodplatform.common.VodBackendApplication;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import jakarta.persistence.EntityManagerFactory;
import java.math.BigDecimal;
import java.sql.DriverManager;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterUtils;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = VodBackendApplication.class,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class SearchApiIntegrationTests implements PostgresTestDatabase {
    private static final Logger log = LoggerFactory.getLogger(SearchApiIntegrationTests.class);
    private static final String PATH = "/api/v1/search";
    private static final String SUGGESTIONS = PATH + "/suggestions";
    private static final String ADMIN_TITLES = "/api/v1/admin/titles";
    private static final MovieVisibility PUBLISHED = MovieVisibility.PUBLISHED_ONLY;
    private static final String GENRE = "Phim Hài Fixture";
    private static final String ACTOR = "Fixture Performer";
    private static final String DIRECTOR = "Fixture Director";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @MockitoSpyBean NamedParameterJdbcTemplate namedJdbc;
    @Autowired EntityManagerFactory factory;
    @Autowired TitleSearchService service;
    @Autowired PostgresTitleSearchIndex index;
    @Autowired PlatformTransactionManager transactions;
    @MockitoSpyBean TitleSearchReader reader;
    @RegisterExtension
    final BearerSessionFixture bearerSessions = new BearerSessionFixture();

    private final List<UUID> titles = new ArrayList<>();
    private static final String EXACT = "Cobalt Meridian";
    private static final String TYPO = "Cobalt Meridan";
    private static final Timestamp BASE = Timestamp.from(Instant.parse("2026-01-01T00:00:00Z"));
    private final UUID user = UUID.randomUUID();
    private String viewer;
    private String admin;

    @BeforeEach
    void authenticate() {
        String email = user + "@example.test";
        DatabaseFixtures.insertUser(jdbc, user, email, "unused", "Search", null);
        jdbc.update("INSERT INTO user_roles SELECT ?, id FROM roles WHERE name = 'ROLE_USER'", user);
        viewer = "Bearer " + bearerSessions.tokenFor(user, email, "ROLE_USER");
        admin = "Bearer " + bearerSessions.token("ROLE_ADMIN");
    }

    @AfterEach
    void cleanup() {
        jdbc.update("delete from vietsub_history where reviewer=?", user);
        DatabaseFixtures.removeUser(jdbc, user);
        for (UUID id : titles) {
            EpisodeFixtures.removeTitle(jdbc, id);
        }
        jdbc.update("DELETE FROM genres WHERE name IN (?, ?, ?)", GENRE, "Fixture Hidden Genre", "Fixture Neutral");
        jdbc.update("DELETE FROM genres WHERE name = ?", "Search Fallback Genre");
        jdbc.update("DELETE FROM people WHERE name IN (?, ?, ?)", ACTOR, DIRECTOR, "Fixture Hidden Actor");
    }

    @Test
    void requiresBearerAndJsonPostWithBoundedInput() throws Exception {
        mvc.perform(post(PATH).contentType("application/json").content("{\"q\":\"hai\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(post(PATH).header("Authorization", "Bearer invalid")
                        .contentType("application/json").content("{\"q\":\"hai\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get(PATH).header("Authorization", viewer)
                        .with(offContract("GET search is no longer a contract operation")))
                .andExpect(status().isMethodNotAllowed());
        mvc.perform(post(PATH).header("Authorization", viewer).contentType("text/plain").content("text")
                        .with(offContract("the search operation only consumes application/json")))
                .andExpect(status().isUnsupportedMediaType());
        for (String invalid : List.of("", "{\"q\":", "[]", "{\"q\":[]}", "{\"q\":12}", "{\"q\":true}")) {
            mvc.perform(post(PATH).header("Authorization", viewer).contentType("application/json").content(invalid))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
        for (String invalid : List.of("{}", "{\"q\":null}", "{\"q\":\"   \"}", "{\"q\":\"term\\t\"}")) {
            validationError(invalid);
        }
        validationError(mapper.writeValueAsString(new SearchRequest("字".repeat(101), null, null, null)));
        validationError(mapper.writeValueAsString(new SearchRequest("\uFDFA".repeat(17), null, null, null)));
        validationError("{\"q\":\"title\",\"year\":1800}");
        mvc.perform(post(PATH).header("Authorization", viewer)).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        String bound = "𠮷".repeat(100);
        assertThat(search("\u202F" + bound + " \u00A0").path("query").asString()).isEqualTo(bound);
        assertThat(search("!!!").path("page").path("totalElements").asLong()).isZero();
        assertThat(search("%").path("items")).isEmpty();
    }

    @Test
    void suggestionsRequireBearerAndUseTheSameJsonAndQueryRules() throws Exception {
        mvc.perform(post(SUGGESTIONS).contentType("application/json").content("{\"q\":\"hai\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get(SUGGESTIONS).param("q", "hai").header("Authorization", admin)
                        .with(offContract("GET suggestions is no longer a contract operation")))
                .andExpect(status().isMethodNotAllowed());
        mvc.perform(post(SUGGESTIONS).header("Authorization", viewer)).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        for (String invalid : List.of("{\"q\":", "{\"q\":12}", "[]")) {
            mvc.perform(post(SUGGESTIONS).header("Authorization", viewer)
                            .contentType("application/json").content(invalid))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
        }
        for (String invalid : List.of(" ", "q\t", "字".repeat(101), "\uFDFA".repeat(17))) {
            mvc.perform(post(SUGGESTIONS).header("Authorization", viewer).contentType("application/json")
                            .content(mapper.writeValueAsString(new SearchSuggestionRequest(invalid))))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        }
        String bound = "𠮷".repeat(100);
        assertThat(suggestions(" " + bound + " ", viewer).path("query").asString()).isEqualTo(bound);
        assertThat(suggestions("%", viewer).path("items")).isEmpty();
    }

    @Test
    void suggestionsAreRankedCappedAndUseOnlyOwnNamesAndAliases() throws Exception {
        String name = "Fixture Suggestrank";
        UUID exact = title(name);
        UUID alias = title("Fixture Alternative");
        aliases(alias, name);
        UUID folded = title("Fixture Suggéstrank");
        UUID foldedAlias = title("Fixture Alternative Folded");
        aliases(foldedAlias, "Fixture Suggéstrank");
        UUID prefix = title(name + " One");
        title(name + " Longer");
        title("Unrelated Fixture", "Suggestiondocumenttoken", List.of(GENRE),
                List.of(new MovieCreditInput(null, ACTOR, CreditRole.ACTOR)), MovieStatus.PUBLISHED, ContentType.MOVIE);

        JsonNode items = suggestions(name, viewer).path("items");
        assertThat(items.valueStream().map(item -> item.path("titleId").asString())).containsExactly(
                exact.toString(), alias.toString(), folded.toString(), foldedAlias.toString(), prefix.toString());
        assertThat(items.get(0).path("matchedName").isNull()).isTrue();
        assertThat(items.get(1).path("matchedName").asString()).isEqualTo(name);
        assertThat(items.get(1).path("displayTitle").asString()).isEqualTo("Fixture Alternative");
        assertThat(items.get(1).path("partLabel").asString()).isEqualTo("Fixture part");
        assertThat(items.get(1).path("contentType").asString()).isEqualTo("MOVIE");
        assertThat(items.get(1).path("releaseYear").asInt()).isEqualTo(2026);
        for (String query : List.of("Suggestiondocumenttoken", GENRE, ACTOR, "Fixture Sugestrank")) {
            assertThat(suggestions(query, viewer).path("items")).isEmpty();
        }
    }

    @Test
    void appliesSuggestionLimitAfterFilteringHiddenTitlesForBothRoles() throws Exception {
        String name = "Fixture Suggestion Visibility";
        for (int index = 0; index < 3; index++) {
            title(name, "Fixture description", List.of("Fixture Neutral"), List.of(),
                    MovieStatus.DRAFT, ContentType.MOVIE);
        }
        archive(title(name));
        archive(title(name));
        UUID visible = title(name + " Published");

        for (String bearer : List.of(viewer, admin)) {
            JsonNode items = suggestions(name, bearer).path("items");
            assertThat(items.valueStream().map(item -> item.path("titleId").asString()))
                    .containsExactly(visible.toString());
        }
    }

    @Test
    void ranksOwnNamesAndReadsCatalogAvailabilityAndLocalFilters() throws Exception {
        UUID exact = title("Đất Rừng", "Vegetation", List.of(GENRE), List.of(), MovieStatus.PUBLISHED,
                ContentType.MOVIE);
        aliases(exact, "dat-rung");
        UUID alternative = title("Đất Rừng Phương Nam");
        aliases(alternative, "Đất Rừng");
        UUID compact = title("Spider-Man");
        UUID spaced = title("One Piece");
        UUID fields = title("Fixture Film", "Zoology ".repeat(40) + "longdetailtoken", List.of(GENRE),
                List.of(new MovieCreditInput(null, ACTOR, CreditRole.ACTOR),
                        new MovieCreditInput(null, DIRECTOR, CreditRole.DIRECTOR)),
                MovieStatus.PUBLISHED, ContentType.MOVIE);
        assertIds(search("Đất Rừng"), exact, alternative);
        assertIds(search("dat rung"), exact, alternative);
        assertIds(search("spiderman"), compact);
        assertIds(search("onepiece"), spaced);
        for (String query : List.of("phim hai", "phim hài")) {
            assertThat(ids(search(query))).containsExactlyInAnyOrder(exact, fields);
        }
        for (String query : List.of("longdetailtoken", "performer", "director")) {
            JsonNode result = search(query);
            assertIds(result, fields);
            assertThat(result.path("items").get(0).path("matchedName").isNull()).isTrue();
        }
        var filtered = new SearchRequest("longdetailtoken", "Phim Hài Fixture", 2026, ContentType.MOVIE);
        JsonNode hit = search(filtered, viewer, 0, 20).path("items").get(0);
        assertThat(hit.path("title").path("id").asString()).isEqualTo(fields.toString());
        assertThat(hit.path("title").path("availability").asString()).isEqualTo("PLAYABLE");
        DatabaseFixtures.removeAssets(jdbc, EpisodeFixtures.episode(jdbc,fields));
        assertThat(search(filtered,viewer,0,20).path("items").get(0).path("title")
                .path("availability").asString()).isEqualTo("UNAVAILABLE");
        UUID asset = UUID.randomUUID();
        DatabaseFixtures.insertAsset(jdbc, asset, EpisodeFixtures.episode(jdbc, fields), "QUEUED", null, null, null);
        JsonNode processing = search(filtered, viewer, 0, 20).path("items").get(0).path("title");
        assertThat(processing.path("availability").asString()).isEqualTo("PROCESSING");
        assertIds(search(new SearchRequest("phim hai", "absent-genre", 2026, null), viewer, 0, 20));
        assertIds(search(new SearchRequest("phim hai", null, 2025, null), viewer, 0, 20));
        assertIds(search(new SearchRequest("phim hai", null, null, ContentType.OVA), viewer, 0, 20));
        assertThat(search("Đất Rừng").path("items").get(0).path("matchedName").isNull()).isTrue();
    }

    @Test
    void resolvesJapaneseRomajiPunctuationAndTiedParts() throws Exception {
        UUID original = title("進撃の巨人");
        aliases(original, "Shingeki no Kyōjin", "AOT");
        UUID sequel = title("進撃の巨人 Season 2");
        aliases(sequel, "AOT");
        UUID frieren = title("葬送のフリーレン");
        UUID person = title("O'Brien");
        UUID percent = title("100%");
        UUID underscore = title("x_y");
        UUID words = title("Star Wars");
        UUID operators = title("A & | !");
        title("10 Percent");
        title("xzy");
        assertIds(search("進撃の巨人"), original, sequel);
        assertIds(search("巨人"), original, sequel);
        assertIds(search("葬送"), frieren);
        JsonNode romaji = search("Shingeki no Kyojin");
        assertIds(romaji, original);
        assertThat(romaji.path("items").get(0).path("matchedName").asString()).isEqualTo("Shingeki no Kyōjin");
        JsonNode parts = search("AOT");
        assertIds(parts, original, sequel);
        assertThat(parts.path("items").get(0).path("title").path("partLabel").asString()).isEqualTo("Fixture part");
        assertThat(parts.path("items").get(1).path("matchedName").asString()).isEqualTo("AOT");
        assertIds(search("O'Brien"), person);
        assertThat(ids(search("a & | !"))).startsWith(operators);
        assertIds(search("100%"), percent);
        assertIds(search("x_y"), underscore);
        assertIds(search("star wars"), words);
    }

    @Test
    void excludesAllHiddenHitsBeforePagingForViewerAndAdmin() throws Exception {
        UUID visible = title("Fixture visible selection");
        aliases(visible, "Fixture marker");
        UUID draft = title("Fixture marker", "Fixture hidden description", List.of("Fixture Hidden Genre"),
                List.of(new MovieCreditInput(null, "Fixture Hidden Actor", CreditRole.ACTOR)),
                MovieStatus.DRAFT, ContentType.MOVIE);
        aliases(draft, "Fixture hidden alias");
        UUID archived = title("Fixture archived selection");
        aliases(archived, "Fixture marker", "Fixture archived alias");
        archive(archived);
        for (String bearer : List.of(viewer, admin)) {
            JsonNode result = search(new SearchRequest("fixture marker", null, null, null), bearer, 0, 1);
            assertIds(result, visible);
            assertThat(result.path("items").get(0).path("matchedName").asString()).isEqualTo("Fixture marker");
            JsonNode suggested = suggestions("fixture marker", bearer).path("items");
            assertThat(suggested.size()).isEqualTo(1);
            assertThat(suggested.get(0).path("titleId").asString()).isEqualTo(visible.toString());
            for (String query : List.of("hidden alias", "archived alias", "archived selection",
                    "hidden genre", "hidden actor")) {
                assertIds(search(new SearchRequest(query, null, null, null), bearer, 0, 1));
                assertThat(suggestions(query, bearer).path("items")).isEmpty();
            }
        }
    }

    @Test
    void breaksTiesByVietnameseOrderThenUuidAndPreservesTheTotalPastTheEnd() throws Exception {
        UUID accented = title("Đồng");
        UUID plain = title("Dân");
        UUID duplicate = title("Dân");
        aliases(accented, "Shared fixture");
        aliases(plain, "Shared fixture");
        aliases(duplicate, "Shared fixture");
        List<UUID> duplicates = List.of(plain, duplicate).stream().sorted(
                java.util.Comparator.comparing(UUID::toString)).toList();
        var query = new SearchRequest("Shared fixture", null, null, null);
        for (int page = 0; page < 3; page++) {
            JsonNode result = search(query, viewer, page, 1);
            assertThat(ids(result)).containsExactly(page < 2 ? duplicates.get(page) : accented);
            assertThat(result.path("page").path("totalElements").asLong()).isEqualTo(3);
        }
        JsonNode empty = search(query, viewer, 99, 1);
        assertThat(ids(empty)).isEmpty();
        assertThat(empty.path("page").path("totalElements").asLong()).isEqualTo(3);
        assertThat(empty.path("page").path("totalPages").asInt()).isEqualTo(3);
    }

    @Test
    void aCommittedArchiveAfterSelectionCannotRemoveCardFromItsSnapshot() throws Exception {
        UUID title = title("Snapshot fixture");
        rate(title, "8.7");
        var body = Map.of("q", "Snapshot fixture", "ratingMin", 8.7);
        try (var peer = Executors.newSingleThreadExecutor()) {
            doAnswer(invocation -> {
                Object selection = invocation.callRealMethod();
                assertThat(jdbc.queryForObject("SHOW transaction_isolation", String.class))
                        .isEqualTo("repeatable read");
                assertThat(jdbc.queryForObject("SHOW transaction_read_only", String.class)).isEqualTo("on");
                peer.submit(() -> {
                    archive(title);
                    return null;
                }).get(10, TimeUnit.SECONDS);
                return selection;
            }).doCallRealMethod().when(reader).find(any(), any(), eq(0), eq(20));
            assertIds(search(body, viewer, 0, 20), title);
            assertIds(search(body, viewer, 0, 20));
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"star wars", "phim hai"})
    void recordsExecutablePlanThroughJdbc(String query) throws Exception {
        title("Star Wars", "Fixture description", List.of(GENRE), List.of(),
                MovieStatus.PUBLISHED, ContentType.MOVIE);
        title("Star Wars Returns");
        var filters = BrowseQuery.forSearch(UUID.randomUUID(), Map.of(), null, null);
        var params = TitleSearchReader.parameters(SearchQuery.parse(query), 0, 20).addValues(filters.params());
        String sql = TitleSearchReader.statement(filters, false);
        var plan = namedJdbc.queryForList("EXPLAIN (ANALYZE, BUFFERS) " + sql,
                params, String.class);
        log.info("SR-2 bound plan for synthetic fixture:\n{}", String.join("\n", plan));
        assertThat(plan).anyMatch(line -> line.contains("Execution Time:"))
                .anyMatch(line -> line.contains("Buffers:"));
        String jdbcSql = NamedParameterUtils.substituteNamedParameters(
                NamedParameterUtils.parseSqlStatement(sql), params);
        var parameterIndex = new AtomicInteger();
        String genericSql = Pattern.compile("\\?").matcher(jdbcSql)
                .replaceAll(parameter -> "\\$" + parameterIndex.incrementAndGet());
        List<String> genericPlan = new ArrayList<>();
        // This plan has no values. Simple mode sends PostgreSQL's $n placeholders without a JDBC Bind message.
        String endpoint = POSTGRES.getJdbcUrl();
        String connectionUrl = endpoint + (endpoint.contains("?") ? "&" : "?") + "preferQueryMode=simple";
        try (var connection = DriverManager.getConnection(connectionUrl, POSTGRES.getUsername(),
                POSTGRES.getPassword());
             var statement = connection.createStatement();
             var rows = statement.executeQuery("EXPLAIN (GENERIC_PLAN) " + genericSql)) {
            while (rows.next()) {
                genericPlan.add(rows.getString(1));
            }
        }
        log.info("SR-2 generic plan for the same statement:\n{}", String.join("\n", genericPlan));
        assertThat(genericPlan).anyMatch(line -> line.contains("$"));
    }

    @Test
    void fullTextRankingKeepsMetadataWeightEvenOnLongDocuments() throws Exception {
        UUID heavyweight = title("Lagoon Adventurer", "Context ".repeat(400), List.of(GENRE), List.of(),
                MovieStatus.PUBLISHED, ContentType.MOVIE);
        UUID description = title("Fixture documentary", "Lagoon adventurer", List.of(GENRE), List.of(),
                MovieStatus.PUBLISHED, ContentType.MOVIE);
        assertIds(search("adventurer lagoon"), heavyweight, description);
        List<UUID> byLengthNormalizedRank = jdbc.queryForList("""
                SELECT title_id FROM title_search_documents
                WHERE title_id IN (?, ?)
                ORDER BY ts_rank(document, plainto_tsquery('pg_catalog.simple', ?), 2) DESC
                """, UUID.class, heavyweight, description, "adventurer lagoon");
        assertThat(byLengthNormalizedRank).containsExactly(description, heavyweight);
    }

    @Test
    void measuresTypoRecallAndUnrelatedHitsOnTheSameAdminFixture() throws Exception {
        var filters = BrowseQuery.forSearch(UUID.randomUUID(), Map.of(), null, null);
        Map<String, UUID> typos = new LinkedHashMap<>();
        typos.put("Atack on Titan", title("Attack on Titan"));
        typos.put("Freiren", title("Frieren"));
        typos.put("Dac Rung Phuong Nam", title("Đất Rừng Phương Nam"));
        typos.put("Spidre Man", title("Spider-Man"));
        typos.put("Oen Piece", title("One Piece"));
        typos.put("Star Wras", title("Star Wars"));
        typos.put("Spirted Away", title("Spirited Away"));
        typos.put("Fulmetal Alchemist", title("Fullmetal Alchemist"));
        typos.put("Cowby Bebop", title("Cowboy Bebop"));
        typos.put("The Drak Crystal", title("The Dark Crystal"));
        title("The Legend of Zelda");
        List<String> controls = List.of("The Dark Tower", "Star Trek", "The Legend of Korra", "Cowboy Carter",
                "One Punch Man", "Spirits Within", "Crystal Lake", "Titanfall", "Freeman", "The Last Alchemist");
        log.info("D8 synthetic typo labels fixed before tuning: {}", typos);
        for (String query : typos.keySet()) {
            assertThat(reader.find(SearchQuery.parse(query), filters, 0, 20).total()).isZero();
        }
        for (String query : controls) {
            assertThat(reader.find(SearchQuery.parse(query), filters, 0, 20).total()).isZero();
        }
        log.info("D8 strict: 0/10 typo targets, 10/10 controls empty");
        for (TypoMetric metric : TypoMetric.values()) {
            Map<UUID, Float> recovered = new LinkedHashMap<>();
            typos.forEach((query, intended) -> scores(query, metric).stream().limit(3)
                    .filter(hit -> hit.id().equals(intended)).findFirst()
                    .ifPresent(hit -> recovered.put(intended, hit.score())));
            List<Float> strongestWrong = controls.stream().map(query -> scores(query, metric).getFirst().score())
                    .toList();
            var passingThresholds = new ArrayList<Integer>();
            for (int point = 1; point <= 100; point++) {
                float threshold = point / 100.0f;
                long topThree = recovered.values().stream().filter(score -> score >= threshold).count();
                long empty = strongestWrong.stream().filter(score -> score < threshold).count();
                if (topThree >= 8 && empty >= 9) {
                    passingThresholds.add(point);
                }
            }
            log.info("D8 {} top-three scores: {}; control maxima: {}; passing hundredths: {}",
                    metric, recovered.values(), strongestWrong, passingThresholds);
            if (metric == TypoMetric.WHOLE_NAME) {
                assertThat(passingThresholds).contains(Math.round(100 * TitleSearchReader.TYPO_THRESHOLD));
            }
        }
        int recovered = 0;
        for (var example : typos.entrySet()) {
            JsonNode response = search(example.getKey());
            if (ids(response).stream().limit(3).anyMatch(example.getValue()::equals)) {
                assertThat(response.path("approximate").asBoolean()).isTrue();
                recovered++;
            }
        }
        int rejected = 0;
        for (String control : controls) {
            if (ids(search(control)).isEmpty()) {
                rejected++;
            }
        }
        log.info("D8 endpoint at adopted threshold: {}/10 typo targets in top 3, {}/10 controls empty",
                recovered, rejected);
        assertThat(recovered).isGreaterThanOrEqualTo(8);
        assertThat(rejected).isGreaterThanOrEqualTo(9);
    }

    @Test
    void typoFallbackUsesVisibleFilteredTitlesAndOneCappedSetAcrossPages() throws Exception {
        String typo = "North Star Expedtion";
        String similarAlias = "North Star Expedition";
        UUID strict = title(typo);
        UUID hidden = title("AAA Hidden match", "Fixture description", List.of("Search Fallback Genre"),
                List.of(), MovieStatus.DRAFT, ContentType.MOVIE);
        aliases(hidden, similarAlias);
        UUID archived = title("AAA Archived match", "Fixture description", List.of("Search Fallback Genre"),
                List.of(), MovieStatus.PUBLISHED, ContentType.MOVIE);
        aliases(archived, similarAlias);
        archive(archived);
        List<UUID> visible = new ArrayList<>();
        for (int index = 1; index <= 22; index++) {
            UUID id = title("Expedition Part %02d".formatted(index), "Fixture description",
                    List.of("Search Fallback Genre"), List.of(), MovieStatus.PUBLISHED, ContentType.MOVIE);
            visible.add(id);
            aliases(id, index <= 20 ? similarAlias : similarAlias + (index == 21 ? " X" : " XYZ"));
        }
        var scores = scores(typo, TypoMetric.WHOLE_NAME).stream().filter(row -> visible.contains(row.id())).toList();
        assertThat(scores.get(20).id()).isEqualTo(visible.get(20));
        assertThat(scores.get(20).score()).isLessThan(scores.get(19).score()).isGreaterThan(scores.get(21).score());
        assertThat(scores.get(21).score()).isGreaterThanOrEqualTo(TitleSearchReader.TYPO_THRESHOLD);
        JsonNode strictPage = search(typo);
        assertThat(ids(strictPage).getFirst()).isEqualTo(strict);
        assertThat(strictPage.path("approximate").asBoolean()).isFalse();
        var unfiltered = new SearchRequest(typo, null, null, null);
        JsonNode pastStrictEnd = search(unfiltered, viewer, 8, 7);
        assertThat(ids(pastStrictEnd)).isEmpty();
        assertThat(pastStrictEnd.path("page").path("totalElements").asLong()).isEqualTo(1);
        assertThat(pastStrictEnd.path("approximate").asBoolean()).isFalse();
        var filtered = new SearchRequest(typo, "Search Fallback Genre", 2026, ContentType.MOVIE);
        for (int page = 0; page < 4; page++) {
            JsonNode response = search(filtered, admin, page, 7);
            int start = Math.min(page * 7, 20);
            int end = Math.min(start + 7, 20);
            assertThat(ids(response)).containsExactlyElementsOf(visible.subList(start, end));
            assertThat(response.path("page").path("totalElements").asLong()).isEqualTo(20);
            assertThat(response.path("page").path("totalPages").asInt()).isEqualTo(3);
            assertThat(response.path("approximate").asBoolean()).isTrue();
            for (JsonNode hit : response.path("items")) {
                assertThat(hit.path("matchedName").asString()).isEqualTo(similarAlias);
            }
        }
        var wrongYear = new SearchRequest(typo, "Search Fallback Genre", 2025, ContentType.MOVIE);
        var empty = search(wrongYear, admin, 0, 7);
        assertIds(empty);
        assertThat(empty.path("approximate").asBoolean()).isFalse();

        // The strict title has no rating. Drop the first eligible name and let number 21 enter the cap.
        for (int i = 0; i < visible.size(); i++) {
            rate(visible.get(i), i == 20 ? "10" : i == 0 ? "1" : "8.7");
        }
        for (String sort : List.of("relevance", "added", "release-desc", "release-asc", "rating-desc", "rating-asc")) {
            var body = Map.of("q", typo, "ratingMin", 1, "sort", sort);
            List<UUID> all = new ArrayList<>();
            for (int page = 0; page <= 3; page++) {
                var result = search(body, viewer, page, 7);
                assertThat(result.at("/page/totalElements").asInt()).isEqualTo(20);
                assertThat(result.path("approximate").asBoolean()).isTrue();
                for (JsonNode hit : result.path("items")) {
                    assertThat(hit.path("matchedName").asString()).isEqualTo(similarAlias);
                }
                all.addAll(ids(result));
            }
            assertThat(all).containsExactlyInAnyOrderElementsOf(visible.subList(0, 20));
            if (sort.equals("relevance")) {
                assertThat(all).containsExactlyElementsOf(visible.subList(0, 20));
            }
        }
        var narrowed = Map.of("q", typo, "ratingMin", 2, "sort", "rating-desc");
        assertThat(ids(search(narrowed, viewer, 0, 1))).containsExactly(visible.get(20));
        assertIds(search(narrowed, admin, 0, 1));
    }

    @Test
    void newFiltersRejectWrongShapesConflictsAndRawLimitsEvenWithoutSearchableText() throws Exception {
        String id = UUID.randomUUID().toString();
        for (String invalid : List.of(
                "\"types\":[]", "\"types\":\"MOVIE\"", "\"types\":[null]", "\"types\":[\"MOVIE,OVA\"]",
                "\"types\":[\"movie\"]", "\"type\":\"MOVIE\",\"types\":[\"MOVIE\"]",
                "\"genreId\":[]", "\"genreId\":[\"bad\"]", "\"genreMode\":\"AND\"",
                "\"genre\":\"Drama\",\"requiredGenreId\":\"" + id + "\"",
                "\"yearFrom\":1887", "\"yearTo\":2101", "\"yearTo\":2024.2", "\"yearFrom\":\"2020\"",
                "\"year\":2025,\"yearTo\":2025", "\"yearFrom\":2025,\"yearTo\":2024",
                "\"progress\":\"PAUSED\"", "\"libraryStatus\":[]", "\"libraryStatus\":[\"NONE\",\"WATCHING\"]",
                "\"ratingMin\":8.7000000000000001", "\"ratingMax\":\"8.7\"", "\"ratingMax\":0",
                "\"ratingMin\":9,\"ratingMax\":8", "\"unrated\":true,\"ratingMax\":8",
                "\"unrated\":\"false\"", "\"sort\":\"latest\"", "\"sort\":\"title\"", "\"sort\":null",
                "\"sort\":\"added\",\"sort\":\"relevance\"",
                "\"types\":" + mapper.writeValueAsString(java.util.Collections.nCopies(6, "MOVIE")),
                "\"genreId\":" + mapper.writeValueAsString(java.util.Collections.nCopies(21, id)),
                "\"libraryStatus\":" + mapper.writeValueAsString(java.util.Collections.nCopies(7, "WATCHING")))) {
            validationError("{\"q\":\"!!!\"," + invalid + "}");
        }
        var error = mvc.perform(post(PATH).header("Authorization", viewer).contentType("application/json")
                        .content("{\"q\":\"term\",\"unrated\":true,\"ratingMin\":8.7}"))
                .andExpect(status().isBadRequest()).andReturn().getResponse();
        assertThat(mapper.readTree(error.getContentAsByteArray()).path("fieldErrors").valueStream()
                .map(row -> row.path("field").asString())).containsExactlyInAnyOrder("ratingMin", "unrated");
        assertThat(error.getContentAsString()).doesNotContain("8.7");
    }

    @Test
    void nullLegacyFiltersBehaveLikeOmittedFieldsAlongsideNewFilters() throws Exception {
        UUID match = indexedTitle(2025);
        indexedTitle(2024);
        UUID genre = jdbc.queryForObject("SELECT id FROM genres WHERE name=?", UUID.class, "Fixture Neutral");
        var body = new LinkedHashMap<String, Object>();
        body.put("q", EXACT);
        body.put("types", List.of("TV_SEASON"));
        body.put("genreId", List.of(genre));
        body.put("yearFrom", 2025);
        var omitted = search(body, viewer, 0, 24);
        assertIds(omitted, match);
        for (String field : List.of("type", "genre", "year")) {
            body.put(field, null);
            assertThat(search(body, viewer, 0, 24)).isEqualTo(omitted);
        }
        body.put("types", List.of("MOVIE"));
        assertIds(search(body, viewer, 0, 24));
        body.put("types", List.of("TV_SEASON"));
        body.put("genreId", List.of(UUID.randomUUID()));
        assertIds(search(body, viewer, 0, 24));
    }

    @Test
    void filtersAndOrdersUseOnlyTheCallerAndPlaceTiesAndNullsAcrossPages() throws Exception {
        UUID missing = indexedTitle(null);
        UUID low = indexedTitle(2000);
        UUID high = indexedTitle(2025);
        UUID tie = indexedTitle(2025);
        rate(low, "5.0");
        rate(high, "8.7");
        rate(tie, "8.7");
        personalProgress(high);
        // This fixture intentionally sorts a missing historical marker alongside a LIVE and LEGACY marker.
        jdbc.update("update titles set first_playable_at=null,first_playable_source=null where id=?",high);
        jdbc.update("UPDATE titles SET first_playable_source='LEGACY', first_playable_at=now() WHERE id=?", low);
        jdbc.update("UPDATE titles SET first_playable_source='LIVE', first_playable_at=now() WHERE id=?", tie);
        for (String prefix : List.of("rating", "release")) {
            assertIds(results(viewer, Map.of("sort", prefix + "-asc")), low, high, tie, missing);
            assertIds(results(viewer, Map.of("sort", prefix + "-desc")), high, tie, low, missing);
            var page = search(Map.of("q", EXACT, "sort", prefix + "-desc"), viewer, 1, 1);
            assertThat(ids(page)).containsExactly(tie);
            assertThat(page.at("/page/totalElements").asInt()).isEqualTo(4);
        }
        assertIds(results(viewer, Map.of("sort", "added")), tie, low, missing, high);
        assertIds(results(admin, Map.of("sort", "rating-desc", "userId", user)), missing, low, high, tie);
        assertIds(results(viewer, Map.of("unrated", true)), missing);
        assertIds(results(admin, Map.of("unrated", true)), missing, low, high, tie);
        assertIds(results(viewer, Map.of("libraryStatus", List.of("NONE"))), missing, low, tie);
        assertIds(results(viewer, Map.of("yearFrom", 2000, "yearTo", 2025)), low, high, tie);
        assertIds(results(viewer, Map.of("progress", "NOT_STARTED")));
        assertIds(results(admin, Map.of("progress", "NOT_STARTED")), high);
        var combined = Map.of("types", List.of("OVA", "TV_SEASON"), "progress", "IN_PROGRESS",
                "libraryStatus", List.of("PAUSED", "WATCHING"), "ratingMin", new BigDecimal("8.70"),
                "ratingMax", 8.7, "yearFrom", 2025, "sort", "rating-asc");
        var personal = results(viewer, combined);
        assertIds(personal, high);
        assertThat(personal.path("items").toString()).doesNotContain("rating", "libraryStatus", "progress");
        assertIds(results(admin, combined));
        UUID genre = jdbc.queryForObject("SELECT id FROM genres WHERE name=?", UUID.class, "Fixture Neutral");
        var group = List.of(genre, UUID.randomUUID());
        assertIds(results(viewer, Map.of("genreId", group)));
        assertIds(results(viewer, Map.of("genreId", group, "genreMode", "OR", "requiredGenreId", genre)),
                missing, low, high, tie);
        assertIds(results(viewer, Map.of("genreId", group, "genreMode", "OR", "requiredGenreId", group.getLast())));
    }

    @Test
    void fixedQueriesForStrictAndFallbackOnPopulatedPersonalPages() {
        for (int count : List.of(1, 120)) {
            while (titles.size() < count) {
                UUID id = indexedTitle(2025);
                rate(id, "8.7");
                personalProgress(id);
            }
            for (int size : List.of(1, 24, 100)) {
                checkStatements(EXACT, 0, size, Math.min(size, count), 1);
                checkStatements(EXACT, 200, size, 0, 1);
                checkStatements(TYPO, 0, size, Math.min(size, Math.min(20, count)), 2);
                checkStatements(TYPO, 200, size, 0, 2);
                checkStatements("Completely unrelated", 0, size, 0, 2);
            }
        }
        for (boolean fallback : List.of(false, true)) {
            var request = personalRequest(fallback ? TYPO : EXACT);
            var filters = request.filters(user);
            var params = TitleSearchReader.parameters(SearchQuery.parse(request.q()), 0, 24)
                    .addValues(filters.params()).addValue("threshold", TitleSearchReader.TYPO_THRESHOLD);
            var plan = namedJdbc.queryForList("EXPLAIN (ANALYZE, BUFFERS) "
                    + TitleSearchReader.statement(filters, fallback), params, String.class);
            assertThat(plan).anyMatch(line -> line.contains("Execution Time:"));
            log.info("Synthetic M3 fallback={} plan summary: {}", fallback,
                    plan.stream().filter(line -> line.contains("Planning Time:") || line.contains("Execution Time:")
                            || line.contains("Sort Method:") || line.contains("HashAggregate")).toList());
        }
    }

    private SearchRequest personalRequest(String query) {
        return mapper.readValue(mapper.writeValueAsString(Map.of("q", query, "ratingMin", 8.7,
                "progress", "IN_PROGRESS", "sort", "rating-desc", "libraryStatus", List.of("WATCHING"))),
                SearchRequest.class);
    }

    private void checkStatements(String query, int page, int size, int expected, int statements) {
        var stats = factory.unwrap(SessionFactory.class).getStatistics();
        boolean enabled = stats.isStatisticsEnabled();
        stats.setStatisticsEnabled(true);
        try {
            clearInvocations(namedJdbc);
            long start = stats.getPrepareStatementCount();
            var response = service.find(user, personalRequest(query), page, size);
            assertThat(response.items()).hasSize(expected);
            assertThat(response.approximate()).isEqualTo(query.equals(TYPO));
            assertThat(stats.getPrepareStatementCount() - start).isEqualTo(expected == 0 ? 0 : 3);
            assertThat(mockingDetails(namedJdbc).getInvocations().stream()
                    .filter(call -> call.getMethod().getName().equals("query"))).hasSize(statements);
        } finally {
            stats.setStatisticsEnabled(enabled);
        }
    }

    private UUID indexedTitle(Integer year) {
        UUID id = new UUID(304, titles.size() + 1);
        DatabaseFixtures.insertTitle(jdbc, id, EXACT, "search-" + id, "Fixture", "PUBLISHED",
                "TV_SEASON", year, BASE, BASE);
        titles.add(id);
        jdbc.update("""
                INSERT INTO genres (id, name, slug) VALUES (gen_random_uuid(), 'Fixture Neutral', 'fixture-neutral')
                ON CONFLICT DO NOTHING
                """);
        jdbc.update("INSERT INTO title_genres SELECT ?, id FROM genres WHERE name='Fixture Neutral'", id);
        new TransactionTemplate(transactions).executeWithoutResult(status -> index.titleChanged(id));
        return id;
    }

    private void rate(UUID title, String rating) {
        jdbc.update("INSERT INTO ratings VALUES (gen_random_uuid(), ?, ?, ?, now(), now())",
                user, title, new BigDecimal(rating));
    }

    private void personalProgress(UUID title) {
        var episode = UUID.randomUUID();
        EpisodeFixtures.insertEpisode(jdbc, episode, title, 1, "1", "DRAFT", BASE);
        DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), episode, 60, BASE, user);
        jdbc.update("update episodes set status='PUBLISHED' where id=?",episode);
        DatabaseFixtures.insertProgress(jdbc, user, episode, 1, 60, false, BASE, BASE);
        jdbc.update("INSERT INTO library_entries VALUES (?, ?, 'WATCHING', now(), now())", user, title);
    }

    private JsonNode results(String bearer, Map<String, ?> fields) throws Exception {
        var body = new LinkedHashMap<String, Object>(fields);
        body.put("q", EXACT);
        return search(body, bearer, 0, 24);
    }

    private List<ScoredTitle> scores(String query, TypoMetric metric) {
        return jdbc.query("""
                SELECT names.title_id, max(public.%s(?, names.folded_key)) AS score
                FROM title_search_names names
                JOIN titles ON titles.id = names.title_id
                WHERE titles.status = ?
                GROUP BY names.title_id, titles.title
                ORDER BY score DESC, titles.title COLLATE "vi-x-icu", names.title_id
                """.formatted(metric.function), (row, index) -> new ScoredTitle(row.getObject(1, UUID.class),
                row.getFloat(2)), SearchText.normalize(query).foldedKey(), PUBLISHED.statuses().getFirst().name());
    }

    private record ScoredTitle(UUID id, float score) {
    }

    private enum TypoMetric {
        WHOLE_NAME("similarity"), WORD("word_similarity");

        private final String function;

        TypoMetric(String function) {
            this.function = function;
        }
    }

    private UUID title(String name) throws Exception {
        return title(name, "Fixture description", List.of("Fixture Neutral"), List.of(),
                MovieStatus.PUBLISHED, ContentType.MOVIE);
    }

    private UUID title(String name, String description, List<String> genres, List<MovieCreditInput> people,
                       MovieStatus state, ContentType type) throws Exception {
        var inputs = new com.vodplatform.common.support.CatalogInputs(jdbc);
        var request = new UpsertMovieRequest(name, "fixture-" + UUID.randomUUID(), description, 2026,
                null, genres.stream().map(inputs::genre).toList(), people,
                type == ContentType.MOVIE && state == MovieStatus.PUBLISHED
                        ? MovieStatus.DRAFT : state, type, "Fixture part");
        var result = mvc.perform(post(ADMIN_TITLES).header("Authorization", admin)
                        .contentType("application/json").content(mapper.writeValueAsString(request)))
                .andExpect(status().isCreated()).andReturn();
        UUID id = UUID.fromString(mapper.readTree(result.getResponse().getContentAsByteArray()).path("id").asString());
        titles.add(id);
        if (type == ContentType.MOVIE && state == MovieStatus.PUBLISHED) {
            DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), EpisodeFixtures.episode(jdbc,id), 60, BASE, user);
            jdbc.update("update titles set status='PUBLISHED' where id=?", id);
        }
        return id;
    }

    private void aliases(UUID id, String... names) throws Exception {
        var request = new ReplaceTitleAliasesRequest(List.of(names).stream()
                .map(name -> new Alias(name, null, null)).toList());
        mvc.perform(put(ADMIN_TITLES + "/{id}/aliases", id).header("Authorization", admin)
                        .contentType("application/json").content(mapper.writeValueAsString(request)))
                .andExpect(status().isOk());
    }

    private void archive(UUID id) throws Exception {
        mvc.perform(delete(ADMIN_TITLES + "/{id}", id).param("expectedVersion", "0")
                .header("Authorization", admin))
                .andExpect(status().isNoContent());
    }

    private JsonNode search(String query) throws Exception {
        return search(new SearchRequest(query, null, null, null), viewer, 0, 20);
    }

    private JsonNode suggestions(String query, String bearer) throws Exception {
        var result = mvc.perform(post(SUGGESTIONS).header("Authorization", bearer)
                        .contentType("application/json")
                        .content(mapper.writeValueAsString(new SearchSuggestionRequest(query))))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", containsString("no-store")))
                .andReturn();
        return mapper.readTree(result.getResponse().getContentAsByteArray());
    }

    private JsonNode search(Object request, String bearer, int page, int size) throws Exception {
        var result = mvc.perform(post(PATH).header("Authorization", bearer).contentType("application/json")
                        .param("page", Integer.toString(page)).param("size", Integer.toString(size))
                        .content(mapper.writeValueAsString(request)))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store")).andReturn();
        return mapper.readTree(result.getResponse().getContentAsByteArray());
    }

    private void validationError(String body) throws Exception {
        mvc.perform(post(PATH).header("Authorization", viewer).contentType("application/json").content(body))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
    }

    private static List<UUID> ids(JsonNode response) {
        List<UUID> ids = new ArrayList<>();
        for (JsonNode item : response.path("items")) {
            ids.add(UUID.fromString(item.path("title").path("id").asString()));
        }
        return ids;
    }

    private static void assertIds(JsonNode response, UUID... expected) {
        assertThat(ids(response)).containsExactly(expected);
        assertThat(response.path("page").path("totalElements").asLong()).isEqualTo(expected.length);
    }
}
