package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.MovieSort;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.CatalogInputs;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.common.support.EpisodeFixtures;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/** Real encoding port through assembled catalog/security/HTTP, with automatic contract validation. */
@SpringBootTest(properties = {
        "auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"
})
@AutoConfigureMockMvc
@Transactional
class VideoStatusApiIntegrationTests implements PostgresTestDatabase {

    private static final Instant T0 = Instant.parse("2026-10-01T00:00:00Z");
    private static final String BODY = """
            {"title":"Availability fixture","slug":"availability-fixture","description":"Test movie",
             "releaseYear":2026,"maturityRating":null,"genreIds":["%s"],"people":[],"status":"PUBLISHED",
             "contentType":"MOVIE"%s}
            """;

    @Autowired private MockMvc mockMvc;
    @RegisterExtension
    final BearerSessionFixture bearerSessions = new BearerSessionFixture();
    @Autowired private MovieRepository movies;
    @Autowired private MovieService movieService;
    @Autowired private EntityManager entityManager;
    @Autowired private EntityManagerFactory entityManagerFactory;
    @Autowired private JdbcTemplate jdbc;

    private String body(UUID movie) {
        var inputs = new CatalogInputs(jdbc);
        var condition = movie == null ? "" : ",\"expectedVersion\":\"" + inputs.version(movie) + "\"";
        return BODY.formatted(inputs.genre("Drama"), condition);
    }

    @Test
    void unreviewedReadyCannotLeakThroughNewestStatusFallback() throws Exception {
        UUID movie = movie(MovieStatus.PUBLISHED, 0);
        UUID episode = EpisodeFixtures.episode(jdbc, movie);
        DatabaseFixtures.insertAsset(jdbc, UUID.randomUUID(), episode, "READY", 60,
                Timestamp.from(T0), Timestamp.from(T0));
        String admin = bearer("ROLE_ADMIN");
        mockMvc.perform(get("/api/v1/admin/titles").header(HttpHeaders.AUTHORIZATION, admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].availability").value("PROCESSING"));
        for (String auth : List.of(admin, bearer("ROLE_USER"))) {
            mockMvc.perform(get("/api/v1/titles").header(HttpHeaders.AUTHORIZATION, auth))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].availability").value("PROCESSING"));
            mockMvc.perform(get("/api/v1/titles/" + movie).header(HttpHeaders.AUTHORIZATION, auth))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.episode.videoStatus").value("PROCESSING"));
        }
    }

    @Test
    void olderReadySurvivesReplacementForBothRolesListsDetailAndPut() throws Exception {
        UUID movie = movie(MovieStatus.PUBLISHED, 0);
        asset(movie, "READY", T0);
        for (String replacement : List.of("QUEUED", "PROCESSING", "FAILED")) {
            UUID pending = asset(movie, replacement, T0.plusSeconds(1));
            for (String role : List.of("ROLE_USER", "ROLE_ADMIN")) {
                String bearer = bearer(role);
                mockMvc.perform(get("/api/v1/titles").header(HttpHeaders.AUTHORIZATION, bearer))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].availability").value("PLAYABLE"));
                mockMvc.perform(get("/api/v1/titles/" + movie).header(HttpHeaders.AUTHORIZATION, bearer))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.episode.videoStatus").value("READY"));
            }
            mockMvc.perform(get("/api/v1/admin/titles").header(HttpHeaders.AUTHORIZATION, bearer("ROLE_ADMIN")))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].availability").value("PLAYABLE"));
            mockMvc.perform(put("/api/v1/admin/titles/" + movie).header(HttpHeaders.AUTHORIZATION, bearer("ROLE_ADMIN"))
                            .contentType(MediaType.APPLICATION_JSON).content(body(movie)))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.episode.videoStatus").value("READY"));
            jdbc.update("delete from video_assets where id = ?", pending);
        }
    }

    @Test
    void missingAssetsAreNullAndNewestPendingIsReturnedWithoutRoleMasking() throws Exception {
        UUID movie = movie(MovieStatus.DRAFT, 0);
        String admin = bearer("ROLE_ADMIN");
        mockMvc.perform(get("/api/v1/admin/titles/" + movie).header(HttpHeaders.AUTHORIZATION, admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.episode.videoStatus").isEmpty());
        asset(movie, "FAILED", T0);
        asset(movie, "QUEUED", T0.plusSeconds(1));
        mockMvc.perform(get("/api/v1/admin/titles").header(HttpHeaders.AUTHORIZATION, admin))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].availability").value("PROCESSING"));
        mockMvc.perform(get("/api/v1/titles/" + movie).header(HttpHeaders.AUTHORIZATION, bearer("ROLE_USER")))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/v1/admin/titles").header(HttpHeaders.AUTHORIZATION, admin)
                        .contentType(MediaType.APPLICATION_JSON).content(body(null).replace("PUBLISHED", "DRAFT")))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.episode.videoStatus").isEmpty());
    }

    @Test
    void fullWiringUsesFourStatementsForBothSmallAndLargeFullPages() {
        for (int index = 0; index < 9; index++) {
            UUID movie = movie(MovieStatus.PUBLISHED, index);
            asset(movie, "READY", T0);
        }
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        boolean wasEnabled = statistics.isStatisticsEnabled();
        statistics.setStatisticsEnabled(true);
        try {
            for (int pageSize : List.of(2, 8)) {
                entityManager.clear();
                statistics.clear();
                assertThat(movieService.listPublished(null, null, 0, pageSize, MovieSort.LATEST).getContent())
                        .hasSize(pageSize)
                        .allSatisfy(movie -> assertThat(movie.availability().label()).isEqualTo("PLAYABLE"));
                assertThat(statistics.getPrepareStatementCount()).isEqualTo(4);
            }
        } finally {
            statistics.setStatisticsEnabled(wasEnabled);
        }
    }

    private UUID movie(MovieStatus status, int second) {
        UUID id = DatabaseFixtures.saveFilmTitle(movies, "Fixture", "fixture-", "Test movie", 2026,
                status, T0.plusSeconds(second));
        entityManager.clear();
        return id;
    }

    private UUID asset(UUID movie, String status, Instant created) {
        UUID id = UUID.randomUUID();
        if ("READY".equals(status)) {
            UUID reviewer = UUID.randomUUID();
            DatabaseFixtures.insertUser(jdbc, reviewer, reviewer + "@example.test", "unused", "fixture", null);
            DatabaseFixtures.insertApproved(jdbc, id, EpisodeFixtures.episode(jdbc,movie), null,
                    Timestamp.from(created), reviewer);
            return id;
        }
        DatabaseFixtures.insertAsset(jdbc, id, EpisodeFixtures.episode(jdbc, movie), status, null,
                Timestamp.from(created), Timestamp.from(created));
        return id;
    }

    private String bearer(String role) {
        return "Bearer " + bearerSessions.token(role);
    }
}
