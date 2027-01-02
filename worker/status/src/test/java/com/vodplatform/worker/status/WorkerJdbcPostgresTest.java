package com.vodplatform.worker.status;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.StreamSelection.SourceStream;
import com.vodplatform.worker.probe.WorkerFailureCode;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.status.WorkerJobStatus.ClaimOutcome;
import com.vodplatform.worker.status.WorkerJobStatus.FinishOutcome;
import com.vodplatform.worker.status.WorkerJobStatus.HlsObject;
import com.vodplatform.worker.status.WorkerJobStatus.Ready;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.postgresql.ds.PGSimpleDataSource;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.boot.health.contributor.Status;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.StandardEnvironment;

@EnabledIfEnvironmentVariable(named = "WORKER_DEPENDENCY_SMOKE", matches = "true")
@Timeout(30)
class WorkerJdbcPostgresTest {
    @Test
    void connectsAsTheScopedWorkerWithABoundedStatement() throws SQLException {
        try (var context = new AnnotationConfigApplicationContext(WorkerJdbcConfiguration.class)) {
            assertEquals(Status.UP, context.getBean("workerDatabase", HealthIndicator.class).health().getStatus());
            try (var connection = context.getBean(DataSource.class).getConnection();
                    var statement = connection.createStatement()) {
                try (var rows = statement.executeQuery("SELECT current_user")) {
                    assertTrue(rows.next());
                    assertTrue(System.getenv("WORKER_TEST_POSTGRES_USER").equals(rows.getString(1)),
                            "JDBC must connect with the worker role");
                }
                try (var rows = statement.executeQuery("SHOW statement_timeout")) {
                    assertTrue(rows.next());
                    assertEquals("700ms", rows.getString(1));
                }
                try (var rows = statement.executeQuery("SELECT id FROM encoding_jobs LIMIT 1")) {
                    assertEquals(1, rows.getMetaData().getColumnCount());
                }
                assertEquals(0, statement.executeUpdate("UPDATE video_assets SET status = 'PROCESSING' WHERE false"));

                SQLException denied = assertThrows(SQLException.class,
                        () -> statement.executeQuery("SELECT id FROM users"));
                assertEquals("42501", denied.getSQLState());

                SQLException cancelled = assertThrows(SQLException.class,
                        () -> statement.executeQuery("SELECT pg_sleep(5)"));
                assertEquals("57014", cancelled.getSQLState(), "server must cancel at statement_timeout");
                try (var rows = statement.executeQuery("SELECT 1")) {
                    assertTrue(rows.next(), "statement timeout must leave the connection usable");
                }
            }
        }
    }

    @Test
    void bothTerminalOutcomesStoreTheirReportAndALostFinishCannotOverwriteIt() throws SQLException {
        for (boolean success : List.of(true, false)) {
            try (var fixture = fixture("QUEUED", "QUEUED")) {
                var service = fixture.service();
                assertEquals(ClaimOutcome.ACQUIRED, service.claim(fixture.attempt()).outcome());
                var report = List.of(new SourceStream(0, "AUDIO", "mp2", null, "DROPPED", "UNSUPPORTED_CODEC"));
                var ready = new Ready(fixture.ready().hls(), fixture.ready().metadata(), report);
                var failed = new WorkerJobStatus.Failed(WorkerFailureCode.UNSUPPORTED_MEDIA, report);
                var attempt = fixture.attempt();
                assertEquals(FinishOutcome.COMPLETED, service.finish(attempt, success ? ready : failed).outcome());
                var late = new WorkerJobStatus.Failed(WorkerFailureCode.ENCODE_FAILED);
                assertEquals(FinishOutcome.LOST, service.finish(attempt, late).outcome());
                try (var connection = fixture.worker().getConnection();
                        var query = connection.prepareStatement("""
                                SELECT source_streams -> 0 ->> 'reason', jsonb_array_length(source_streams)
                                FROM video_assets WHERE id = ?
                                """)) {
                    query.setObject(1, attempt.assetId());
                    try (var rows = query.executeQuery()) {
                        assertTrue(rows.next());
                        assertEquals("UNSUPPORTED_CODEC", rows.getString(1));
                        assertEquals(1, rows.getInt(2));
                    }
                }
            }
        }
    }

    @Test
    void claimAndCapacityRefusalBothDiscardPreviousReports() throws SQLException {
        for (boolean claim : List.of(true, false)) {
            try (var fixture = fixture("QUEUED", "QUEUED");
                    var connection = fixture.worker().getConnection()) {
                var service = fixture.service();
                var attempt = fixture.attempt();
                try (var seed = corruptionConnection(fixture.backend())) {
                    update(seed, "UPDATE video_assets SET source_streams = '[]' WHERE id = ?", attempt.assetId());
                }
                if (claim) assertEquals(ClaimOutcome.ACQUIRED, service.claim(attempt).outcome());
                else assertEquals(ClaimOutcome.STALE, service.failQueued(attempt));
                try (var query = connection.prepareStatement("SELECT source_streams FROM video_assets WHERE id = ?")) {
                    query.setObject(1, attempt.assetId());
                    try (var rows = query.executeQuery()) {
                        assertTrue(rows.next());
                        assertNull(rows.getString(1));
                    }
                }
                assertEquals(claim ? "PROCESSING" : "FAILED", fixture.snapshot().assetState());
            }
        }
    }

    @Test
    void claimsAndFinishesThePairWithTrustedKeysTimestampsAndMetadata() throws SQLException {
        try (var fixture = fixture("QUEUED", "QUEUED")) {
            var service = fixture.service();
            var claim = service.claim(fixture.attempt());
            assertEquals(ClaimOutcome.ACQUIRED, claim.outcome());
            assertEquals(new WorkerJobStatus.RawObject("vod-raw", fixture.rawKey()), claim.raw());
            var processing = fixture.snapshot();
            assertEquals("PROCESSING", processing.assetState());
            assertEquals("PROCESSING", processing.jobState());
            assertNotNull(processing.started());
            assertNull(processing.finished());

            var expected = fixture.ready();
            assertEquals(FinishOutcome.COMPLETED, service.finish(fixture.attempt(), expected).outcome());
            var ready = fixture.snapshot();
            assertEquals("READY", ready.assetState());
            assertEquals("READY", ready.jobState());
            // The fixture deletes its media at close. Check this exact commit before cleanup,
            // on both the normal schema and the isolated V36-before-P24a path.
            try (var connection = fixture.backend().getConnection(); var query = connection.prepareStatement("""
                    SELECT a.timeline_id IS NULL AND a.retired_at IS NULL AND e.active_video_asset_id IS NULL
                           AND e.activation_generation = 0 AND (to_jsonb(e)->>'first_playable_at') IS NULL
                    FROM video_assets a JOIN episodes e ON e.id = a.episode_id WHERE a.id = ?
                    """)) {
                query.setObject(1, fixture.attempt().assetId());
                try (var rows = query.executeQuery()) {
                    assertTrue(rows.next());
                    assertTrue(rows.getBoolean(1));
                }
            }
            assertEquals(expected.hls().masterKey(), ready.masterKey());
            assertEquals(expected.hls().bucket(), ready.hlsBucket());
            assertEquals(2, ready.duration());
            assertEquals(1920, ready.width());
            assertEquals(1080, ready.height());
            assertEquals("h264", ready.codec());
            assertNull(ready.bitrate());
            assertEquals(processing.started(), ready.started());
            assertNotNull(ready.finished());
            assertNull(ready.failure());
            assertNull(ready.error());
            assertEquals(ClaimOutcome.STALE, service.claim(fixture.attempt()).outcome());
        }
    }

    @Test
    void invalidIdsAndInconsistentPairsDoNotClaimOrFinish() throws SQLException {
        try (var fixture = fixture("QUEUED", "PROCESSING")) {
            var service = fixture.service();
            var attempt = fixture.attempt();
            assertEquals(ClaimOutcome.INVALID,
                    service.inspect(new Attempt(attempt.jobId(), attempt.assetId(), 2)).outcome());
            assertEquals(ClaimOutcome.UNRESOLVED, service.claim(attempt).outcome());
            assertEquals(ClaimOutcome.UNRESOLVED, service.readClaimAfterUnknownCommit(attempt).outcome());
            assertEquals(FinishOutcome.UNRESOLVED, service.finish(attempt, fixture.ready()).outcome());
            assertEquals("QUEUED", fixture.snapshot().assetState());
            assertEquals("PROCESSING", fixture.snapshot().jobState());
        }
    }

    @Test
    void startupFindsOnlyPairedProcessingAttemptsAndRefusesInconsistentRows() throws SQLException {
        try (var processing = fixture("PROCESSING", "PROCESSING"); var queued = fixture("QUEUED", "QUEUED")) {
            var status = new WorkerJobStatus(processing.worker());
            assertEquals(List.of(processing.attempt()), status.processingAttempts());
            try (var inconsistent = fixture("PROCESSING", "QUEUED")) {
                assertThrows(SQLException.class, status::processingAttempts);
            }
            assertEquals(List.of(processing.attempt()), status.processingAttempts());
        }
    }

    @Test
    void readOnlyClaimCannotBecomeAnUnknownWriteWhenClosingItsConnectionFails() throws SQLException {
        try (var processing = fixture("PROCESSING", "PROCESSING");
                var connection = processing.worker().getConnection()) {
            var fault = mock(Connection.class, delegatesTo(connection));
            doAnswer(invocation -> {
                connection.close();
                throw new SQLException("synthetic close failure", "08006");
            }).when(fault).close();
            var source = mock(DataSource.class);
            when(source.getConnection()).thenReturn(fault);

            var failure = assertThrows(SQLException.class,
                    () -> new WorkerJobStatus(source).inspect(processing.attempt()));
            assertEquals(SQLException.class, failure.getClass());
            assertEquals("08006", failure.getSQLState());
            assertEquals("Worker status transaction failed", failure.getMessage());
            verify(fault, never()).commit();
            assertEquals("PROCESSING", processing.snapshot().assetState());
            assertEquals("PROCESSING", processing.snapshot().jobState());
        }
    }

    @Test
    void malformedTerminalHlsKeepsTheDeliveryUnresolvedOnReplayAndReadback() throws SQLException {
        try (var fixture = fixture("QUEUED", "QUEUED"); var seed = corruptionConnection(fixture.backend())) {
            var status = fixture.service();
            assertEquals(ClaimOutcome.ACQUIRED, status.claim(fixture.attempt()).outcome());
            assertEquals(FinishOutcome.COMPLETED, status.finish(fixture.attempt(), fixture.ready()).outcome());
            for (String blank : List.of("\t", "\n", "\u2003", "\u001f")) {
                for (boolean badBucket : List.of(false, true)) {
                    update(seed, "UPDATE video_assets SET hls_bucket=?, hls_master_object_key=? WHERE id=?",
                            badBucket ? blank : "vod-hls", badBucket ? fixture.ready().hls().masterKey() : blank,
                            fixture.attempt().assetId());
                    var finished = status.finish(fixture.attempt(), fixture.ready());
                    assertEquals(FinishOutcome.UNRESOLVED, finished.outcome());
                    assertNull(finished.referencedHls());
                    assertEquals(finished, status.readFinishAfterUnknownCommit(fixture.attempt(), fixture.ready()));
                }
            }
        }
    }

    @Test
    void onlyAConfirmedCommitDeadlockSpendsTheReadyBudget() throws SQLException {
        for (boolean committed : List.of(false, true)) {
            try (var fixture = fixture("QUEUED", "QUEUED");
                    var connection = fixture.worker().getConnection()) {
                assertEquals(ClaimOutcome.ACQUIRED, fixture.service().claim(fixture.attempt()).outcome());
                var fault = mock(Connection.class, delegatesTo(connection));
                if (committed) {
                    doAnswer(invocation -> {
                        connection.close();
                        throw new SQLException("synthetic close error", "40P01");
                    }).when(fault).close();
                } else {
                    doAnswer(invocation -> {
                        connection.rollback();
                        throw new SQLException("synthetic commit rollback", "40P01");
                    }).when(fault).commit();
                }
                var source = mock(DataSource.class);
                when(source.getConnection()).thenReturn(fixture.worker().getConnection(), fault);
                var status = new WorkerJobStatus(source);
                status.recoverOwner(fixture.attempt());
                var error = assertThrows(SQLException.class, () -> status.finish(fixture.attempt(), fixture.ready()));
                if (committed) {
                    assertEquals(WorkerJobStatus.CommitOutcomeUnknownException.class, error.getClass());
                    var readback = fixture.service()
                            .readFinishAfterUnknownCommit(fixture.attempt(), fixture.ready());
                    assertEquals(FinishOutcome.COMPLETED, readback.outcome());
                } else {
                    assertEquals("40P01", error.getSQLState());
                    assertEquals("PROCESSING", fixture.snapshot().assetState());
                    assertEquals("PROCESSING", fixture.snapshot().jobState());
                }
            }
        }
    }

    @Test
    void rollsBackTheRealPairedClaimWhenTheLockedReadbackFails() throws SQLException {
        try (var fixture = fixture("QUEUED", "QUEUED");
                var connection = fixture.worker().getConnection()) {
            var fault = mock(Connection.class, delegatesTo(connection));
            doAnswer(invocation -> {
                String sql = invocation.getArgument(0);
                if (sql.contains("FROM video_assets WHERE id = ? FOR UPDATE")) {
                    throw new SQLException("Lost locked read");
                }
                return connection.prepareStatement(sql);
            }).when(fault).prepareStatement(org.mockito.ArgumentMatchers.anyString());
            var source = mock(DataSource.class);
            when(source.getConnection()).thenReturn(fault);

            assertThrows(SQLException.class, () -> fixture.service(source).claim(fixture.attempt()));
            assertEquals("QUEUED", fixture.snapshot().assetState());
            assertEquals("QUEUED", fixture.snapshot().jobState());
        }
    }

    @Test
    void onlyOneConcurrentClaimOwnsTheAttempt() throws Exception {
        try (var fixture = fixture("QUEUED", "QUEUED");
                var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var service = fixture.service();
            var start = new CountDownLatch(1);
            var a = executor.submit(() -> {
                start.await();
                return service.claim(fixture.attempt()).outcome();
            });
            var b = executor.submit(() -> {
                start.await();
                return fixture.service().claim(fixture.attempt()).outcome();
            });
            start.countDown();
            assertEquals(Set.of(ClaimOutcome.ACQUIRED, ClaimOutcome.STALE),
                    Set.of(a.get(8, TimeUnit.SECONDS), b.get(8, TimeUnit.SECONDS)));
        }
    }

    @Test
    void readsBackTheCommittedClaimAndContinuesToReadyAfterTheClientLosesCommit() throws Exception {
        try (var fixture = fixture("QUEUED", "QUEUED");
                var proxy = new CommitResponseDrop(fixture.worker().getPortNumbers()[0])) {
            var source = mock(DataSource.class);
            org.mockito.Mockito.doReturn(proxy.dataSource(fixture.worker()).getConnection())
                    .doAnswer(call -> fixture.worker().getConnection()).when(source).getConnection();
            var faulty = fixture.service(source);
            var service = fixture.service();
            assertThrows(WorkerJobStatus.CommitOutcomeUnknownException.class, () -> faulty.claim(fixture.attempt()));
            assertTrue(proxy.droppedCommit(), "PostgreSQL must complete COMMIT before the proxy cuts the response");
            var started = fixture.snapshot().started();
            assertNotNull(started);
            assertEquals(ClaimOutcome.STALE, service.claim(fixture.attempt()).outcome());
            var owned = faulty.readClaimAfterUnknownCommit(fixture.attempt());
            assertEquals(ClaimOutcome.ACQUIRED, owned.outcome());
            assertEquals(fixture.rawKey(), owned.raw().objectKey());

            // Only the original delivery may finish after a lost commit.
            assertEquals(FinishOutcome.COMPLETED, faulty.finish(fixture.attempt(), fixture.ready()).outcome());
            assertEquals("READY", fixture.snapshot().assetState());
            assertEquals(started, fixture.snapshot().started());
        }
    }

    @Test
    void aCommittedReadyWithALostResponseKeepsItsStoredHlsReference() throws Exception {
        try (var fixture = fixture("QUEUED", "QUEUED");
                var proxy = new CommitResponseDrop(fixture.worker().getPortNumbers()[0])) {
            var service = fixture.service();
            assertEquals(ClaimOutcome.ACQUIRED, service.claim(fixture.attempt()).outcome());
            assertEquals(FinishOutcome.RETRY, service.readFinishAfterUnknownCommit(fixture.attempt(), fixture.ready())
                    .outcome());
            var source = mock(DataSource.class);
            org.mockito.Mockito.doAnswer(call -> fixture.worker().getConnection())
                    .doAnswer(call -> proxy.dataSource(fixture.worker()).getConnection()).when(source).getConnection();
            var faulty = new WorkerJobStatus(source);
            // Simulate a non-overlapping restart taking the recorded token before the faulted finish.
            faulty.recoverOwner(fixture.attempt());
            assertThrows(WorkerJobStatus.CommitOutcomeUnknownException.class,
                    () -> faulty.finish(fixture.attempt(), fixture.ready()));
            assertTrue(proxy.droppedCommit(), "PostgreSQL must complete COMMIT before the proxy cuts the response");

            var completed = service.readFinishAfterUnknownCommit(fixture.attempt(), fixture.ready());
            assertEquals(FinishOutcome.COMPLETED, completed.outcome());
            assertEquals(fixture.ready().hls(), completed.referencedHls());
            var mismatched = new Ready(new HlsObject("vod-hls", "another/master.m3u8"), fixture.ready().metadata());
            var lost = service.finish(fixture.attempt(), mismatched);
            assertEquals(FinishOutcome.LOST, lost.outcome());
            assertEquals(fixture.ready().hls(), lost.referencedHls());
            assertEquals(fixture.ready().hls().masterKey(), fixture.snapshot().masterKey());
        }
    }

    @Test
    void persistsOnlyTheRecoveryFailureCodeAndRejectsALateFinishAfterANewerAttempt() throws SQLException {
        try (var fixture = fixture("QUEUED", "QUEUED")) {
            var service = fixture.service();
            assertEquals(ClaimOutcome.ACQUIRED, service.claim(fixture.attempt()).outcome());
            var failed = new WorkerJobStatus.Failed(WorkerFailureCode.WORKER_INTERRUPTED);
            assertEquals(FinishOutcome.COMPLETED, service.finish(fixture.attempt(), failed).outcome());
            var recovered = fixture.snapshot();
            assertEquals("FAILED", recovered.assetState());
            assertEquals("FAILED", recovered.jobState());
            assertEquals("WORKER_INTERRUPTED", recovered.failure());
            assertEquals("WORKER_INTERRUPTED", recovered.error());
            assertNotNull(recovered.finished());

            try (var seed = fixture.backend().getConnection()) {
                update(seed, "UPDATE video_assets SET status = 'QUEUED' WHERE id = ?", fixture.attempt().assetId());
                update(seed, """
                        INSERT INTO encoding_jobs(id, video_asset_id, status, attempt, queued_at)
                        VALUES (?, ?, 'QUEUED', 2, CURRENT_TIMESTAMP)
                        """, UUID.randomUUID(), fixture.attempt().assetId());
            }
            assertEquals(ClaimOutcome.STALE, service.claim(fixture.attempt()).outcome());
            assertEquals(FinishOutcome.LOST, service.finish(fixture.attempt(), fixture.ready()).outcome());
            assertEquals("QUEUED", fixture.snapshot().assetState());
            assertEquals("FAILED", fixture.snapshot().jobState());
            assertNull(fixture.snapshot().masterKey());
            if ("current".equals(System.getenv("WORKER_TEST_HISTORY"))) {
                verifyChapterRetry(fixture, service);
            }
        }
    }

    private void verifyChapterRetry(Fixture fixture, WorkerJobStatus old) throws SQLException {
        UUID asset = fixture.attempt().assetId();
        UUID job;
        try (var db = fixture.worker().getConnection();
                var query = db.prepareStatement("SELECT id FROM encoding_jobs WHERE video_asset_id=? AND attempt=2")) {
            query.setObject(1, asset);
            try (var rows = query.executeQuery()) {
                assertTrue(rows.next());
                job = rows.getObject(1, UUID.class);
            }
        }
        try (var db = fixture.worker().getConnection();
                var reserve = db.prepareStatement("""
                        SELECT disk_reserve('WORKER',?,gen_random_uuid(),?,100,100000000000,false)
                        """)) {
            reserve.setObject(1, fixture.holder());
            reserve.setObject(2, job);
            reserve.execute();
        }
        try (var db = fixture.backend().getConnection(); var statement = db.createStatement()) {
            statement.execute("SELECT * FROM encoding_dispatch(10000,1800)");
        }
        var attempt = new Attempt(job, asset, 2);
        var current = new WorkerJobStatus(fixture.worker());
        current.beginDelivery(attempt, fixture.holder());
        assertEquals(ClaimOutcome.ACQUIRED, current.claim(attempt).outcome());
        var key = new HlsObject("vod-hls", "video-assets/" + asset + "/attempt-2/master.m3u8");
        String output = """
                {"jobId":"%s","attempt":"2","status":"TIMEOUT","chapters":[]}
                """.formatted(job);
        var wrong = new Ready(key, fixture.ready().metadata(), null, null,
                output.replace(job.toString(), fixture.attempt().jobId().toString()));
        assertEquals("42501", assertThrows(SQLException.class, () -> current.finish(attempt, wrong)).getSQLState());
        assertEquals("PROCESSING", fixture.snapshot().assetState());
        var ready = new Ready(key, fixture.ready().metadata(), null, null, output);
        assertEquals(FinishOutcome.COMPLETED, current.finish(attempt, ready).outcome());
        assertEquals(FinishOutcome.LOST, old.finish(fixture.attempt(), fixture.ready()).outcome());
        try (var db = fixture.worker().getConnection();
                var read = db.prepareStatement("SELECT chapter_candidates=?::jsonb FROM video_assets WHERE id=?")) {
            read.setString(1, output);
            read.setObject(2, asset);
            try (var row = read.executeQuery()) {
                assertTrue(row.next() && row.getBoolean(1));
            }
            assertEquals("42501", assertThrows(SQLException.class, () ->
                    update(db, "UPDATE video_assets SET chapter_candidates=NULL WHERE id=?", asset)).getSQLState());
        }
    }

    private static Fixture fixture(String assetStatus, String jobStatus) throws SQLException {
        var worker = (PGSimpleDataSource) new WorkerJdbcConfiguration().workerDataSource(new StandardEnvironment());
        assertArrayEquals(new String[] {"127.0.0.1"}, worker.getServerNames());
        assertEquals("s5w6_fixture", worker.getDatabaseName());
        assertTrue("s5w6_worker".equals(worker.getUser()), "Expected disposable worker role");
        assertTrue("s5w6_backend".equals(System.getenv("POSTGRES_BACKEND_USER")), "Expected disposable seed role");
        var backend = new PGSimpleDataSource();
        backend.setServerNames(worker.getServerNames());
        backend.setPortNumbers(worker.getPortNumbers());
        backend.setDatabaseName(worker.getDatabaseName());
        backend.setUser(System.getenv("POSTGRES_BACKEND_USER"));
        backend.setPassword(System.getenv("POSTGRES_BACKEND_PASSWORD"));
        backend.setConnectTimeout(5);
        backend.setSocketTimeout(8);
        UUID movie = UUID.randomUUID();
        UUID episode = UUID.randomUUID();
        UUID asset = UUID.randomUUID();
        UUID job = UUID.randomUUID();
        String raw = "fixtures/" + asset + ".mp4";
        try (var connection = backend.getConnection()) {
            connection.setAutoCommit(false);
            update(connection, """
                    INSERT INTO titles(id, title, slug, description, status, created_at, updated_at, content_type)
                    VALUES (?, 'Fixture', ?, 'Fixture', 'DRAFT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'MOVIE')
                    """, movie, "fixture-" + movie);
            update(connection, """
                    INSERT INTO episodes(id, title_id, ordinal, display_label, status, created_at, updated_at)
                    VALUES (?, ?, 1, '1', 'PUBLISHED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    """, episode, movie);
            update(connection, """
                    INSERT INTO video_assets(id, episode_id, raw_bucket, raw_object_key, status, created_at, updated_at)
                    VALUES (?, ?, 'vod-raw', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    """, asset, episode, raw, assetStatus);
            update(connection, """
                    INSERT INTO encoding_jobs(id, video_asset_id, status, attempt, queued_at)
                    VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)
                    """, job, asset, jobStatus);
            connection.commit();
        }
        UUID holder = UUID.randomUUID();
        if (assetStatus.equals("QUEUED") && jobStatus.equals("QUEUED")) {
            try (var connection = worker.getConnection();
                    var register = connection.prepareStatement("SELECT disk_register('WORKER',?,100000000000,100000)");
                    var reserve = connection.prepareStatement("""
                            SELECT disk_reserve('WORKER',?,gen_random_uuid(),?,100,100000000000,false)
                            """)) {
                register.setObject(1, holder);
                register.execute();
                reserve.setObject(1, holder);
                reserve.setObject(2, job);
                reserve.execute();
            }
            try (var connection = backend.getConnection(); var statement = connection.createStatement()) {
                statement.execute("SELECT * FROM encoding_dispatch(10000,1800)");
            }
        }
        return new Fixture(worker, backend, movie, new Attempt(job, asset, 1), raw, holder);
    }

    // Deliberately malformed persisted media cannot be manufactured with either runtime role.
    private static Connection corruptionConnection(PGSimpleDataSource fixture) throws SQLException {
        assertEquals("s5w6_fixture", fixture.getDatabaseName());
        assertArrayEquals(new String[] {"127.0.0.1"}, fixture.getServerNames());
        return fixture.getConnection("vod_owner", System.getenv("POSTGRES_OWNER_PASSWORD"));
    }

    private static void update(Connection connection, String sql, Object... arguments) throws SQLException {
        try (var statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < arguments.length; i++) statement.setObject(i + 1, arguments[i]);
            assertEquals(1, statement.executeUpdate());
        }
    }

    private record Fixture(PGSimpleDataSource worker, PGSimpleDataSource backend, UUID movie, Attempt attempt,
                           String rawKey, UUID holder) implements AutoCloseable {
        WorkerJobStatus service() {
            return service(worker);
        }

        WorkerJobStatus service(DataSource source) {
            var service = new WorkerJobStatus(source);
            service.beginDelivery(attempt, holder);
            return service;
        }

        Ready ready() {
            return new Ready(new HlsObject("vod-hls", "video-assets/" + attempt.assetId() + "/attempt-1/master.m3u8"),
                    new MediaMetadata(Duration.ofMillis(1500), 1920, 1080, 0, false, "h264", null));
        }

        Snapshot snapshot() throws SQLException {
            try (var connection = worker.getConnection(); var statement = connection.prepareStatement("""
                    SELECT a.status, j.status, a.hls_bucket, a.hls_master_object_key, a.duration_seconds,
                           a.width, a.height, a.codec, a.bitrate, a.failure_reason, j.error_message,
                           j.started_at, j.finished_at
                    FROM video_assets a JOIN encoding_jobs j ON j.video_asset_id = a.id
                    WHERE a.id = ? AND j.id = ?
                    """)) {
                statement.setObject(1, attempt.assetId());
                statement.setObject(2, attempt.jobId());
                try (var rows = statement.executeQuery()) {
                    assertTrue(rows.next());
                    return new Snapshot(rows.getString(1), rows.getString(2), rows.getString(3), rows.getString(4),
                            rows.getInt(5), rows.getInt(6), rows.getInt(7), rows.getString(8),
                            rows.getObject(9, Integer.class), rows.getString(10), rows.getString(11),
                            rows.getTimestamp(12), rows.getTimestamp(13));
                }
            }
        }

        @Override
        public void close() throws SQLException {
            try (var connection = backend.getConnection()) {
                update(connection, "DELETE FROM video_assets WHERE id = ?", attempt.assetId());
                update(connection, "DELETE FROM episodes WHERE title_id = ?", movie);
                update(connection, "DELETE FROM titles WHERE id = ?", movie);
            }
        }
    }

    private record Snapshot(String assetState, String jobState, String hlsBucket, String masterKey, int duration,
                            int width, int height, String codec, Integer bitrate, String failure, String error,
                            Timestamp started, Timestamp finished) {}
}
