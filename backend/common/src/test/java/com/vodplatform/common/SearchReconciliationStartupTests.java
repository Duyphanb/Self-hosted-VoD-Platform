package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;

import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.web.server.context.WebServerInitializedEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@Import(SearchReconciliationStartupTests.StartupFixture.class)
class SearchReconciliationStartupTests implements PostgresTestDatabase {
    @Autowired private SeededTitles seeded;
    @Autowired private JdbcTemplate jdbc;

    @AfterEach
    void removeFixtures() {
        for (UUID titleId : seeded.ids()) {
            jdbc.update("DELETE FROM episodes WHERE title_id = ?", titleId);
            jdbc.update("DELETE FROM titles WHERE id = ?", titleId);
        }
    }

    @Test
    void reconcilesMissingOldNewAndIncompleteProjectionsAcrossChunksBeforeServerReadiness() {
        assertThat(seeded.verifiedAtServerStart()).isTrue();
        assertThat(seeded.ids()).hasSize(104);
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class StartupFixture {
        @Bean
        @DependsOnDatabaseInitialization
        SeededTitles seedBeforeStartup(JdbcTemplate jdbc) {
            List<UUID> ids = new ArrayList<>();
            for (int offset = 0; offset < 104; offset++) {
                UUID titleId = UUID.randomUUID();
                UUID aliasId = UUID.randomUUID();
                ids.add(titleId);
                DatabaseFixtures.insertTitle(jdbc, titleId, "Startup title", "search-startup-" + titleId,
                        "Archive fixture", "ARCHIVED", "MOVIE", null, null, null);
                EpisodeFixtures.insertEpisode(jdbc, UUID.randomUUID(), titleId, 1, null, "PUBLISHED", null);
                jdbc.update("""
                        INSERT INTO title_aliases (id, title_id, name, created_at) VALUES (?, ?, 'Startup alias', now())
                        """, aliasId, titleId);
                if (offset < 3) {
                    int version = switch (offset) {
                        case 0 -> 0;
                        case 1 -> 2;
                        default -> 1;
                    };
                    jdbc.update("""
                            INSERT INTO title_search_documents (title_id, document, index_version, rebuilt_at)
                            VALUES (?, to_tsvector('pg_catalog.simple', 'stale'), ?, now())
                            """, titleId, version);
                    jdbc.update("""
                            INSERT INTO title_search_names
                                (id, title_id, source, name, exact_key, folded_key, compact_key, index_version)
                            VALUES (?, ?, 'DISPLAY_TITLE', 'Stale', 'stale', 'stale', 'stale', ?)
                            """, UUID.randomUUID(), titleId, version);
                    if (offset != 2) {
                        jdbc.update("""
                                INSERT INTO title_search_names (id, title_id, source, alias_id, name,
                                    exact_key, folded_key, compact_key, index_version)
                                VALUES (?, ?, 'ALIAS', ?, 'Stale', 'stale', 'stale', 'stale', ?)
                                """, UUID.randomUUID(), titleId, aliasId, version);
                    }
                }
            }
            return new SeededTitles(ids, new AtomicBoolean());
        }

        @Bean
        ApplicationListener<WebServerInitializedEvent> verifyAtServerStart(SeededTitles seeded, JdbcTemplate jdbc) {
            return event -> {
                for (UUID titleId : seeded.ids()) {
                    assertThat(jdbc.queryForList("""
                            SELECT folded_key FROM title_search_names WHERE title_id = ? AND index_version = 1
                            """, String.class, titleId)).containsExactlyInAnyOrder("startup title", "startup alias");
                    assertThat(jdbc.queryForObject("""
                            SELECT document @@ plainto_tsquery('pg_catalog.simple', 'startup alias')
                            FROM title_search_documents WHERE title_id = ? AND index_version = 1
                            """, Boolean.class, titleId)).isTrue();
                }
                seeded.verifiedAtServerStart().set(true);
            };
        }
    }

    record SeededTitles(List<UUID> ids, AtomicBoolean verifiedAtServerStart) {
    }
}
