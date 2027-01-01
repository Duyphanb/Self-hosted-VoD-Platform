package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.catalog.dto.MovieCreditInput;
import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest;
import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest.Alias;
import com.vodplatform.catalog.dto.UpsertGenreRequest;
import com.vodplatform.catalog.dto.UpsertMovieRequest;
import com.vodplatform.catalog.dto.UpsertPersonRequest;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.persistence.CreditRole;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.GenreService;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.catalog.service.PersonService;
import com.vodplatform.catalog.service.TitleAliasService;
import com.vodplatform.common.support.DatabaseFixtures;
import com.vodplatform.common.support.EpisodeFixtures;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.search.TitleSearchReconciler;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
class TitleSearchProjectionTests implements PostgresTestDatabase {
    private static final String DESCRIPTION = "Synopsis ".repeat(40) + "Detailonly";

    @Autowired private MovieService titles;
    @Autowired private TitleAliasService aliases;
    @Autowired private GenreService genres;
    @Autowired private PersonService people;
    @Autowired private TitleSearchReconciler reconciler;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactionManager;

    private final List<UUID> titleIds = new ArrayList<>();
    private final List<UUID> personIds = new ArrayList<>();
    private UUID genreId;
    private String genreName;

    @BeforeEach
    void createGenre() {
        genreName = "Earlygenre " + UUID.randomUUID();
        genreId = genres.create(new UpsertGenreRequest(genreName)).id();
    }

    @AfterEach
    void removeFixtures() {
        for (UUID titleId : titleIds) {
            EpisodeFixtures.removeTitle(jdbc, titleId);
            DatabaseFixtures.removeUser(jdbc, titleId);
        }
        for (UUID personId : personIds) {
            jdbc.update("DELETE FROM people WHERE id = ?", personId);
        }
        jdbc.update("DELETE FROM genres WHERE id = ?", genreId);
    }

    @Test
    void indexesWeightedSourcesAcrossWritesAndLeavesAnArchivedTitlesProjectionIntact() {
        var credit = new MovieCreditInput(null, "Firstdirector", CreditRole.DIRECTOR);
        UUID titleId = create("Originaltitle", List.of(credit));
        UUID director = jdbc.queryForObject(
                "SELECT person_id FROM title_credits WHERE title_id = ?", UUID.class, titleId);
        personIds.add(director);

        assertThat(document(titleId)).contains("'originaltitle':1A", "'labelonly':2A")
                .containsPattern("'firstdirector':\\d+B")
                .containsPattern("'earlygenre':\\d+B")
                .containsPattern("'2026':\\d+C")
                .containsPattern("'detailonly':\\d+[, ]");
        assertThat(matches(titleId, "labelonly")).isTrue();
        assertThat(matches(titleId, "detailonly")).isTrue();
        assertThat(jdbc.queryForList("""
                SELECT exact_key FROM title_search_names WHERE title_id = ? AND source = 'DISPLAY_TITLE'
                """, String.class, titleId)).containsExactly("originaltitle");

        replaceAlias(titleId, "Pháp-sư");
        assertThat(matches(titleId, "phap su")).isTrue();
        assertThat(jdbc.queryForMap("""
                SELECT exact_key, folded_key, compact_key
                FROM title_search_names WHERE title_id = ? AND source = 'ALIAS'
                """, titleId)).containsEntry("exact_key", "pháp-sư")
                .containsEntry("folded_key", "phap su").containsEntry("compact_key", "phapsu");

        genreName = "Newgenre " + UUID.randomUUID();
        genres.rename(genreId, new UpsertGenreRequest(genreName, "0"));
        people.rename(director, new UpsertPersonRequest("Newdirector", "0"));
        assertThat(jdbc.queryForObject("SELECT edit_version FROM titles WHERE id = ?", Long.class, titleId)).isZero();
        assertThat(matches(titleId, "newgenre newdirector")).isTrue();
        assertThat(matches(titleId, "earlygenre")).isFalse();
        assertThat(matches(titleId, "firstdirector")).isFalse();

        update(titleId, "Revisedtitle", List.of());
        assertThat(matches(titleId, "revisedtitle newgenre")).isTrue();
        assertThat(matches(titleId, "newdirector")).isFalse();
        assertThat(matches(titleId, "originaltitle")).isFalse();
        DatabaseFixtures.insertUser(jdbc, titleId, titleId + "@example.test", "unused", "Reviewer", null);
        DatabaseFixtures.insertApproved(jdbc, UUID.randomUUID(), EpisodeFixtures.episode(jdbc, titleId),
                90, java.sql.Timestamp.from(java.time.Instant.now()), titleId);
        var rowIds = projectionRowIds(titleId);
        titles.archive(titleId, "1");
        assertThat(projectionRowIds(titleId)).isEqualTo(rowIds);
        assertThat(matches(titleId, "revisedtitle")).isTrue();
        titles.update(titleId, new UpsertMovieRequest("Revisedtitle", "search-" + UUID.randomUUID(),
                DESCRIPTION, 2026, null, List.of(genreId.toString()), List.of(), MovieStatus.PUBLISHED,
                ContentType.MOVIE, "Labelonly").withConditions("2", List.of()));
        assertThat(projectionRowIds(titleId)).isEqualTo(rowIds);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void renameRacingWithAChangeToAnotherTitlesCreditEqualsFullRebuild(boolean adding) throws Exception {
        UUID personId = people.create(new UpsertPersonRequest("Earliercredit")).id();
        personIds.add(personId);
        List<MovieCreditInput> credit = List.of(new MovieCreditInput(personId, null, CreditRole.ACTOR));
        UUID original = create("Firsttitle", credit);
        UUID other = create("Othertitle", adding ? List.of() : credit);

        race(() -> people.rename(personId, new UpsertPersonRequest("Renamedcredit", "0")),
                () -> update(other, "Othertitle", adding ? credit : List.of()));

        assertThat(matches(original, "renamedcredit")).isTrue();
        assertThat(matches(other, "renamedcredit")).isEqualTo(adding);
        assertThat(matches(other, "earliercredit")).isFalse();
        assertMatchesFullRebuild();
    }

    @Test
    void aliasReplacementRacingWithTitleUpdatePreservesBothWrites() throws Exception {
        UUID titleId = create("Firsttitle", List.of());
        replaceAlias(titleId, "Oldalias");

        race(() -> replaceAlias(titleId, "Newalias"), () -> update(titleId, "Newtitle", List.of()));

        assertThat(matches(titleId, "newtitle newalias")).isTrue();
        assertThat(matches(titleId, "oldalias")).isFalse();
        assertMatchesFullRebuild();
    }

    @Test
    void reconcilerWaitsForLiveWriteAndReadsTheCommittedSource() throws Exception {
        UUID titleId = create("Staletitle", List.of());
        replaceAlias(titleId, "Keptalias");

        race(() -> {
            update(titleId, "Committedtitle", List.of());
            // Simulate damaged coverage in the same held transaction, so the reconciler must rebuild this title.
            jdbc.update("DELETE FROM title_search_documents WHERE title_id = ?", titleId);
        }, reconciler::reconcile);

        assertThat(matches(titleId, "committedtitle keptalias")).isTrue();
        assertThat(matches(titleId, "staletitle")).isFalse();
        assertMatchesFullRebuild();
    }

    @Test
    void indexWriteFailureRollsBackTheTitleAndProjection() {
        UUID titleId = create("Earliername", List.of());
        List<UUID> rowIds = projectionRowIds(titleId);
        String prior = document(titleId);
        jdbc.execute("""
                ALTER TABLE title_search_documents ADD CONSTRAINT ck_fixture_search_failure
                CHECK (NOT (document @@ plainto_tsquery('pg_catalog.simple', 'rollbackmarker'))) NOT VALID
                """);
        try {
            assertThatThrownBy(() -> update(titleId, "Rollbackmarker", List.of()))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThat(jdbc.queryForObject("SELECT title FROM titles WHERE id = ?", String.class, titleId))
                    .isEqualTo("Earliername");
            assertThat(document(titleId)).isEqualTo(prior);
            assertThat(projectionRowIds(titleId)).isEqualTo(rowIds);
        } finally {
            jdbc.execute("ALTER TABLE title_search_documents DROP CONSTRAINT ck_fixture_search_failure");
        }
    }

    private void race(Runnable first, Runnable second) throws Exception {
        var firstFinishedWrites = new CountDownLatch(1);
        var releaseFirstTransaction = new CountDownLatch(1);
        var transactions = new TransactionTemplate(transactionManager);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var firstResult = pool.submit(() -> transactions.executeWithoutResult(status -> {
                first.run();
                firstFinishedWrites.countDown();
                await(releaseFirstTransaction);
            }));
            try {
                await(firstFinishedWrites);
                var secondResult = pool.submit(second);
                awaitAdvisoryWaiter();
                releaseFirstTransaction.countDown();
                firstResult.get(10, TimeUnit.SECONDS);
                secondResult.get(10, TimeUnit.SECONDS);
            } finally {
                releaseFirstTransaction.countDown();
            }
        }
    }

    private void awaitAdvisoryWaiter() throws InterruptedException {
        long deadline = System.nanoTime() + Duration.ofSeconds(8).toNanos();
        while (System.nanoTime() < deadline) {
            if (Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT EXISTS (
                        SELECT 1 FROM pg_locks
                        WHERE locktype = 'advisory' AND classid = 0 AND objid = 261 AND objsubid = 1 AND NOT granted
                    )
                    """, Boolean.class))) {
                return;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("The second transaction never waited for the catalog advisory lock");
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(10, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new AssertionError("Interrupted at transaction barrier", exception);
        }
    }

    private UUID create(String name, List<MovieCreditInput> credits) {
        UUID id = titles.create(request(name, credits)).id();
        titleIds.add(id);
        return id;
    }

    private void update(UUID titleId, String name, List<MovieCreditInput> credits) {
        titles.update(titleId, request(name, credits).withConditions("0", List.of()));
    }

    private UpsertMovieRequest request(String name, List<MovieCreditInput> credits) {
        return new UpsertMovieRequest(name, "search-" + UUID.randomUUID(), DESCRIPTION, 2026,
                null, List.of(genreId.toString()), credits, MovieStatus.DRAFT, ContentType.MOVIE, "Labelonly");
    }

    private void replaceAlias(UUID titleId, String name) {
        aliases.replace(titleId, new ReplaceTitleAliasesRequest(List.of(new Alias(name, null, null))));
    }

    private String document(UUID titleId) {
        return jdbc.queryForObject("SELECT document::text FROM title_search_documents WHERE title_id = ?",
                String.class, titleId);
    }

    private boolean matches(UUID titleId, String query) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT document @@ plainto_tsquery('pg_catalog.simple', ?)
                FROM title_search_documents WHERE title_id = ?
                """, Boolean.class, query, titleId));
    }

    private List<UUID> projectionRowIds(UUID titleId) {
        return jdbc.queryForList("SELECT id FROM title_search_names WHERE title_id = ? ORDER BY id",
                UUID.class, titleId);
    }

    private void assertMatchesFullRebuild() {
        for (UUID titleId : titleIds) {
            var names = names(titleId);
            String document = document(titleId);
            jdbc.update("DELETE FROM title_search_documents WHERE title_id = ?", titleId);
            reconciler.reconcile();
            assertThat(names(titleId)).isEqualTo(names);
            assertThat(document(titleId)).isEqualTo(document);
        }
    }

    private List<String> names(UUID titleId) {
        return jdbc.queryForList("""
                SELECT (to_jsonb(entry) - 'id')::text FROM title_search_names entry WHERE title_id = ?
                ORDER BY source, alias_id
                """, String.class, titleId);
    }
}
