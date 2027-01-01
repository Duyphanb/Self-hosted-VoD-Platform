package com.vodplatform.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;

import com.vodplatform.catalog.config.CatalogConfiguration;
import com.vodplatform.catalog.dto.AdminGenreResponse;
import com.vodplatform.catalog.dto.UpsertGenreRequest;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.exception.GenreConflictException;
import com.vodplatform.catalog.exception.GenreNotFoundException;
import com.vodplatform.catalog.persistence.Genre;
import com.vodplatform.catalog.persistence.GenreRepository;
import com.vodplatform.catalog.persistence.Movie;
import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.AdditionalAnswers;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.ContextConfiguration;

/**
 * Admin genre management on the entity-generated H2 schema (PostgreSQL mode). Concurrent creation
 * between two transactions is covered by {@link CatalogConcurrencyTest}.
 */
@DataJpaTest(properties = "spring.jpa.properties.hibernate.session_factory.statement_inspector="
        + "com.vodplatform.catalog.service.RecordingStatementInspector")
@ContextConfiguration(classes = {CatalogConfiguration.class, GenreService.class, CatalogWriteRetry.class})
class GenreServiceTest {

    @org.springframework.test.context.bean.override.mockito.MockitoBean
    private TitleSearchIndex searchIndex;

    @Autowired
    private GenreService genreService;

    @Autowired
    private GenreRepository genreRepository;

    @Autowired
    private MovieRepository movieRepository;

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private CatalogWriteRetry writeRetry;

    // ---- create ----

    @Test
    void createStoresTheNormalizedNameAndItsSlug() {
        AdminGenreResponse created = genreService.create(new UpsertGenreRequest("  Hành   Động "));
        flushAndClear();

        assertThat(created.id()).isNotNull();
        assertThat(created.version()).isEqualTo("0");
        assertThat(created.name()).isEqualTo("Hành Động");
        assertThat(created.slug()).isEqualTo("hanh-dong");
        Genre stored = genreRepository.findById(created.id()).orElseThrow();
        assertThat(stored.getName()).isEqualTo("Hành Động");
        assertThat(stored.getSlug()).isEqualTo("hanh-dong");
    }

    @Test
    void createRejectsANameWhoseSlugAnotherGenreHas() {
        genreService.create(new UpsertGenreRequest("Hài"));
        flushAndClear();

        for (String variant : new String[] {"Hài", "HAI", " hai ", "Hải"}) {
            assertGenreConflict(catchThrowableOfType(
                    ApiException.class, () -> genreService.create(new UpsertGenreRequest(variant))));
        }
        assertThat(genreRepository.count()).isEqualTo(1);
    }

    @Test
    void createRejectsInvalidNamesWithTheContractMessages() {
        assertNameError(new UpsertGenreRequest(null), "must not be null");
        assertNameError(new UpsertGenreRequest("   "), "must not be blank");
        assertNameError(new UpsertGenreRequest("Hài\u0000"), "must not contain control characters");
        assertNameError(new UpsertGenreRequest("a".repeat(101)), "size must be between 1 and 100");
        assertNameError(new UpsertGenreRequest("!!! ★"), "must contain at least one letter or digit");

        assertThat(genreService.create(new UpsertGenreRequest("a".repeat(100))).slug()).hasSize(100);
        assertThat(genreRepository.count()).isEqualTo(1);
    }

    // ---- list ----

    @Test
    void listReturnsEveryGenreOrderedByNameThenId() {
        entityManager.persist(new Genre(uuid(3), "Drama", "drama"));
        entityManager.persist(new Genre(uuid(1), "Comedy", "comedy"));
        entityManager.persist(new Genre(uuid(2), "Action", "action"));
        flushAndClear();

        assertThat(genreService.list()).containsExactly(
                new AdminGenreResponse(uuid(2), "Action", "action", "0"),
                new AdminGenreResponse(uuid(1), "Comedy", "comedy", "0"),
                new AdminGenreResponse(uuid(3), "Drama", "drama", "0")
        );
    }

    // ---- rename ----

    @Test
    void renameRecomputesTheSlugAndKeepsTheMovieAssignments() {
        Genre genre = new Genre(uuid(1), "Hai", "hai");
        entityManager.persist(genre);
        Movie movie = new Movie(uuid(10), "Phim", "phim", "Mô tả", null, null, MovieStatus.PUBLISHED, Instant.EPOCH);
        movie.addGenre(genre);
        entityManager.persist(movie);
        flushAndClear();

        AdminGenreResponse renamed = genreService.rename(uuid(1), new UpsertGenreRequest(" Hài   Hước ", "0"));
        flushAndClear();

        assertThat(renamed).isEqualTo(new AdminGenreResponse(uuid(1), "Hài Hước", "hai-huoc", "1"));
        assertThat(movieRepository.findById(uuid(10)).orElseThrow().getGenres())
                .extracting(Genre::getId, Genre::getName, Genre::getSlug)
                .containsExactly(tuple(uuid(1), "Hài Hước", "hai-huoc"));
    }

    @Test
    void renameMayKeepTheGenresOwnSlugButNotTakeAnotherGenresSlug() {
        entityManager.persist(new Genre(uuid(1), "hai", "hai"));
        entityManager.persist(new Genre(uuid(2), "Kinh Dị", "kinh-di"));
        flushAndClear();

        assertThat(genreService.rename(uuid(1), new UpsertGenreRequest("Hài", "0")))
                .isEqualTo(new AdminGenreResponse(uuid(1), "Hài", "hai", "1"));
        assertGenreConflict(catchThrowableOfType(
                ApiException.class, () -> genreService.rename(uuid(1), new UpsertGenreRequest("kinh di", "1"))));
    }

    @Test
    void renameReportsADuplicateWrittenAfterThePreCheckAsAConflict() {
        entityManager.persist(new Genre(uuid(1), "Hài", "hai"));
        entityManager.persist(new Genre(uuid(2), "Kinh Dị", "kinh-di"));
        flushAndClear();
        // The pre-check misses the other genre, as when another transaction commits it in between;
        // the flush then fails on a genre constraint, reported the way H2 names it.
        GenreRepository stale = mock(GenreRepository.class, AdditionalAnswers.delegatesTo(genreRepository));
        doReturn(false).when(stale).existsBySlugAndIdNot(anyString(), any());

        GenreService service = new GenreService(stale, writeRetry);
        ApiException conflict = catchThrowableOfType(
                ApiException.class, () -> service.rename(uuid(1), new UpsertGenreRequest("Kinh Dị", "0")));

        assertGenreConflict(conflict);
    }

    @Test
    void renameLocksTheGenreRowBeforeItsDuplicateCheckAndUpdate() {
        entityManager.persist(new Genre(uuid(1), "Hai", "hai"));
        flushAndClear();
        RecordingStatementInspector.clear();

        genreService.rename(uuid(1), new UpsertGenreRequest("Hài Hước", "0"));

        List<String> statements = genreStatements();
        assertThat(statements).hasSize(3);
        assertThat(statements.get(0)).startsWith("select").contains(" where ").contains(" for update");
        assertThat(statements.get(1)).startsWith("select").doesNotContain(" for update");
        assertThat(statements.get(2)).startsWith("update genres ");
    }

    @Test
    void renameOfAMissingGenreIsNotFoundButAnInvalidBodyIsReportedFirst() {
        ApiException missing = catchThrowableOfType(
                ApiException.class, () -> genreService.rename(uuid(99), new UpsertGenreRequest("Hài", "0")));
        ApiException invalid = catchThrowableOfType(
                ApiException.class, () -> genreService.rename(uuid(99), new UpsertGenreRequest(" ")));

        assertThat(missing).isInstanceOf(GenreNotFoundException.class);
        assertThat(missing.getStatus()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(missing.getCode()).isEqualTo("GENRE_NOT_FOUND");
        assertThat(missing.getMessage()).isEqualTo("Genre not found");
        assertThat(invalid).isInstanceOf(CatalogValidationException.class);
    }

    @Test
    void unchangedNameChecksTheRevisionWithoutWritingOrRebuildingTheIndex() {
        entityManager.persist(new Genre(uuid(1), "Hài", "hai"));
        flushAndClear();
        RecordingStatementInspector.clear();

        var result = genreService.rename(uuid(1), new UpsertGenreRequest(" Hài ", "0"));
        assertThat(result.version()).isEqualTo("0");
        ApiException stale = catchThrowableOfType(ApiException.class,
                () -> genreService.rename(uuid(1), new UpsertGenreRequest("Hài", "1")));
        assertThat(stale.getCode()).isEqualTo("CATALOG_VERSION_CONFLICT");
        flushAndClear();
        assertThat(genreStatements()).noneMatch(sql -> sql.startsWith("update"));
        org.mockito.Mockito.verify(searchIndex, org.mockito.Mockito.never()).genreRenamed(any());
    }

    // ---- helpers ----

    /**
     * Statements that read or write {@code genres}, lower-cased, in order. H2 renders the row lock
     * as {@code FOR UPDATE}; PostgreSQL would use {@code FOR NO KEY UPDATE}.
     */
    private static List<String> genreStatements() {
        return RecordingStatementInspector.statements().stream()
                .map(sql -> sql.toLowerCase(Locale.ROOT))
                .filter(sql -> sql.contains(" from genres ") || sql.startsWith("update genres "))
                .toList();
    }

    private void assertNameError(UpsertGenreRequest request, String message) {
        CatalogValidationException invalid = catchThrowableOfType(
                CatalogValidationException.class, () -> genreService.create(request));

        assertThat(invalid).as("%s", request).isNotNull();
        assertThat(invalid.getCode()).isEqualTo("VALIDATION_ERROR");
        assertThat(invalid.getFieldErrors())
                .extracting(ApiFieldError::field, ApiFieldError::message)
                .containsExactly(tuple("name", message));
    }

    private static void assertGenreConflict(ApiException exception) {
        assertThat(exception).isInstanceOf(GenreConflictException.class);
        assertThat(exception.getStatus()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(exception.getCode()).isEqualTo("GENRE_CONFLICT");
        assertThat(exception.getFieldErrors()).isEmpty();
    }

    private void flushAndClear() {
        entityManager.flush();
        entityManager.clear();
    }

    private static UUID uuid(int value) {
        return new UUID(0L, value);
    }
}
