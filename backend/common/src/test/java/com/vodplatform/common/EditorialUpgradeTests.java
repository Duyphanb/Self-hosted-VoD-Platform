package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes"
)
class EditorialUpgradeTests implements PostgresTestDatabase {
    @Autowired JdbcTemplate admin;

    @Test
    void populatedV29RetainsCatalogAndGainsOnlyAnUnconsumedHomeAndRestrictiveLinks() {
        String database = "editorial_" + UUID.randomUUID().toString().replace("-", "");
        String url = POSTGRES.getJdbcUrl().replace("/" + POSTGRES.getDatabaseName(), "/" + database);
        assertThat(url).contains("/" + database);
        var source = new DriverManagerDataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword());
        var db = new JdbcTemplate(source);
        admin.execute("CREATE DATABASE " + database);
        try {
            Flyway.configure().dataSource(source).target("29").load().migrate();
            UUID actor = UUID.randomUUID();
            UUID series = UUID.randomUUID();
            DatabaseFixtures.insertUser(db, actor, actor + "@example.test", "unused", "editor", null);
            DatabaseFixtures.insertTitle(db, series, "Series", "series", "", "PUBLISHED", "TV_SEASON",
                    2026, null, null);

            var result = Flyway.configure().dataSource(source).target("30").load().migrate();
            assertThat(result.migrationsExecuted).isOne();
            assertThat(db.queryForObject("SELECT id FROM titles WHERE status='PUBLISHED'", UUID.class))
                    .isEqualTo(series);
            assertThat(db.queryForObject("SELECT id FROM users", UUID.class)).isEqualTo(actor);
            assertThat(db.queryForObject("""
                    SELECT count(*) FROM editorial_home
                    WHERE singleton AND revision=0 AND NOT default_consumed AND updated_by IS NULL
                    """, Integer.class)).isOne();
            for (String table : new String[]{"editorial_collections", "editorial_members",
                    "editorial_pins", "editorial_hero"}) {
                assertThat(db.queryForObject("SELECT count(*) FROM " + table, Integer.class)).isZero();
            }

            UUID collection = UUID.randomUUID();
            db.update("""
                    INSERT INTO editorial_collections(id,name,description,status,created_by,updated_by)
                    VALUES (?, 'Series', '', 'PUBLISHED', ?, ?)
                    """, collection, actor, actor);
            db.update("INSERT INTO editorial_members VALUES (?, ?, 1)", collection, series);
            assertThatThrownBy(() -> db.update("DELETE FROM titles WHERE id=?", series))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> db.update("INSERT INTO editorial_members VALUES (?, ?, 2)", collection, series))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> db.update("INSERT INTO editorial_pins VALUES (?, 4)", collection))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> db.update("INSERT INTO editorial_hero VALUES (?, 6)", series))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> db.update("INSERT INTO editorial_home(singleton) VALUES (false)"))
                    .isInstanceOf(DataIntegrityViolationException.class);
        } finally {
            admin.execute("DROP DATABASE " + database);
        }
    }
}
