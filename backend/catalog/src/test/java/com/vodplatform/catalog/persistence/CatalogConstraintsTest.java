package com.vodplatform.catalog.persistence;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;
import static org.assertj.core.api.Assertions.assertThat;

import java.sql.SQLException;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;

class CatalogConstraintsTest {

    @Test
    void matchesTheBareNameReportedByPostgresql() {
        Throwable failure = wrapped(violation("ux_titles_slug"));

        assertThat(isViolationOf(failure, CatalogConstraints.TITLES_SLUG)).isTrue();
        assertThat(isViolationOf(failure, CatalogConstraints.GENRES_SLUG)).isFalse();
    }

    @Test
    void matchesTheQualifiedNameAndIndexReportedByH2() {
        Throwable failure = wrapped(violation("PUBLIC.UX_GENRES_SLUG INDEX PUBLIC.UX_GENRES_SLUG_INDEX_7"));

        assertThat(isViolationOf(failure, CatalogConstraints.GENRES_SLUG)).isTrue();
        assertThat(isViolationOf(failure, CatalogConstraints.GENRES_NAME)).isFalse();
    }

    @Test
    void matchesAQuotedSchemaQualifiedName() {
        assertThat(isViolationOf(violation("\"public\".\"ux_people_slug\""), CatalogConstraints.PEOPLE_SLUG))
                .isTrue();
    }

    @Test
    void doesNotMatchAPrefixOrAnUnknownConstraint() {
        assertThat(isViolationOf(violation("ux_titles_slug_old"), CatalogConstraints.TITLES_SLUG))
                .isFalse();
        assertThat(isViolationOf(violation(null), CatalogConstraints.TITLES_SLUG)).isFalse();
        assertThat(isViolationOf(
                new IllegalStateException("ux_titles_slug"), CatalogConstraints.TITLES_SLUG))
                .isFalse();
        assertThat(isViolationOf(null, CatalogConstraints.TITLES_SLUG)).isFalse();
    }

    private static ConstraintViolationException violation(String constraintName) {
        return new ConstraintViolationException("could not execute statement", new SQLException("duplicate"), constraintName);
    }

    private static Throwable wrapped(Throwable cause) {
        return new DataIntegrityViolationException("could not execute statement", cause);
    }
}
