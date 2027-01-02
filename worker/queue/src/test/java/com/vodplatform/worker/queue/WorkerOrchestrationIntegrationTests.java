package com.vodplatform.worker.queue;

import static com.vodplatform.worker.testsupport.MediaFixture.AUDIO_ONLY_MP4;
import static com.vodplatform.worker.testsupport.MediaFixture.COVER_ART_ONLY_MP4;
import static com.vodplatform.worker.testsupport.MediaFixture.EBML_UNDER_MP4_KEY;
import static com.vodplatform.worker.testsupport.MediaFixture.H264_AAC_MP4;
import static com.vodplatform.worker.testsupport.MediaFixture.TRUNCATED_FASTSTART_MP4;
import static org.assertj.core.api.Assertions.assertThat;

import com.rabbitmq.client.AMQP;
import com.rabbitmq.client.Channel;
import com.rabbitmq.client.Connection;
import com.rabbitmq.client.ConnectionFactory;
import com.vodplatform.worker.queue.messaging.EncodingJobMessage;
import com.vodplatform.worker.queue.messaging.EncodingJobMessageCodec;
import com.vodplatform.worker.testsupport.HlsOutputCheck;
import com.vodplatform.worker.testsupport.HlsPlaylist;
import com.vodplatform.worker.testsupport.MediaFixtures;
import com.vodplatform.worker.testsupport.MediaTools;
import io.minio.GetObjectArgs;
import io.minio.MinioClient;
import io.minio.PutObjectArgs;
import io.minio.StatObjectArgs;
import io.minio.errors.ErrorResponseException;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.sql.Timestamp;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.postgresql.ds.PGSimpleDataSource;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.util.FileSystemUtils;

/** Runs only on a fresh s5w7 orchestration smoke project, with the real worker runtime tools. */
@EnabledIfEnvironmentVariable(named = "WORKER_ORCHESTRATION_TEST", matches = "true")
@Timeout(240)
class WorkerOrchestrationIntegrationTests {
    private static final String DATABASE = "s5w7_fixture";
    private static final String QUEUE = "s5w7-orchestration-queue";
    private static final String RAW = "vod-raw";
    private static final String HLS = "vod-hls";
    private static final String MINIO = "http://minio:9000";
    private static final long MIB = 1024L * 1024L;

    private static String childClasspath;

    // Three crash tests start independent JVMs. Read the Surefire classpath once from the
    // host mounts, in order, so each child loads the same classes from the local fixture volume.
    @BeforeAll
    static void copyChildClasspath(@TempDir Path directory) throws IOException {
        String paths = System.getProperty("surefire.test.class.path", System.getProperty("java.class.path"));
        var copies = new ArrayList<String>();
        for (String entry : paths.split(File.pathSeparator)) {
            var source = Path.of(entry);
            var folder = Files.createDirectory(directory.resolve(Integer.toString(copies.size())));
            var copy = folder.resolve(source.getFileName());
            FileSystemUtils.copyRecursively(source, copy);
            copies.add(copy.toString());
        }
        childClasspath = String.join(File.pathSeparator, copies);
    }

    @TempDir Path sandbox;
    private Path scratch;
    private Path ffmpeg;
    private Path encodeCalls;
    private MediaFixtures media;
    private PGSimpleDataSource database;
    private Connection broker;
    private Channel admin;
    private Connection publisher;
    private Channel publishChannel;
    private MinioClient backendStorage;
    private MinioClient workerStorage;
    private boolean queuesDeclared;

    @BeforeEach
    void createFixtureClients() throws Exception {
        // Only the launcher provisions these roles, and fixture hosts are fixed Compose service names.
        queuesDeclared = false;
        assertThat(required("POSTGRES_BACKEND_USER").equals("s5w7_backend")).isTrue();
        assertThat(required("POSTGRES_WORKER_USER").equals("s5w7_worker")).isTrue();
        database = new PGSimpleDataSource();
        database.setServerNames(new String[]{"postgres"});
        database.setPortNumbers(new int[]{5432});
        database.setDatabaseName(DATABASE);
        database.setUser(required("POSTGRES_BACKEND_USER"));
        database.setPassword(required("POSTGRES_BACKEND_PASSWORD"));
        database.setConnectTimeout(3);
        database.setSocketTimeout(5);
        broker = connectRabbit("RABBITMQ");
        admin = broker.createChannel();
        publisher = connectRabbit("RABBITMQ_BACKEND");
        publishChannel = publisher.createChannel();
        publishChannel.confirmSelect();
        declareQueue();
        queuesDeclared = true;
        assertThat(ready(QUEUE)).isZero();
        backendStorage = storage("MINIO_BACKEND");
        workerStorage = storage("MINIO_WORKER");
        scratch = Files.createDirectory(sandbox.resolve("worker-scratch"));
        // The real encode runs under prlimit --fsize=0. Count invocations without extending a file.
        encodeCalls = Files.createDirectory(sandbox.resolve("encode-calls"));
        String counter = "mktemp -d " + quote(encodeCalls.resolve("call-XXXXXXXX")) + " >/dev/null || exit 1";
        // Preserve the existing split/encode count. D10 uses a forced MPEG-TS input only for reads.
        String reads = "case \" $* \" in *' -f mpegts -i '*) exec /usr/bin/ffmpeg \"$@\";; esac\n";
        ffmpeg = script("count-ffmpeg", reads + counter
                + "\nexec /usr/bin/ffmpeg \"$@\"\n");
        media = new MediaFixtures(MediaTools.fromEnvironment(), sandbox.resolve("generated"));
    }

    @AfterEach
    void closeFixtureClients() throws Exception {
        try (var brokerConnection = broker; var publisherConnection = publisher;
                var backendClient = backendStorage; var workerClient = workerStorage) {
            if (queuesDeclared && admin.isOpen()) {
                // A failing assertion may leave a delivery in these disposable fixture queues.
                admin.queuePurge(QUEUE);
                admin.queuePurge(QUEUE + ".dlq");
            }
        }
    }

    @Test
    void realDeliveryHoldsClaimAndFinishOutagesThenPersistsAndAcknowledgesExactlyOnce() throws Exception {
        Job first = seed(media.path(H264_AAC_MP4), 2);
        Job stale = insertAttempt(first, 1, "FAILED");
        Job rejected = seed(media.path(EBML_UNDER_MP4_KEY), 1);
        Job finish = seed(media.path(H264_AAC_MP4), 1);
        Job waiting = seed(media.path(AUDIO_ONLY_MP4), 1);
        int initialDlq = ready(QUEUE + ".dlq");

        try (var faults = new OrchestrationPostgresFaults();
                var worker = startWorker(settings("ffprobe", reserve()), faults)) {
            try {
                await("one real worker consumer", () -> consumers() == 1);
                faults.block();
                publish(first);
                await("worker retried the unavailable claim", () -> faults.refusedConnections() >= 2);
                publish(first); // A duplicate v1 delivery must stay behind the unacknowledged claim.
                await("prefetch holds the second delivery behind a DB outage", () -> ready(QUEUE) == 1);
                assertThat(state(first).job()).isEqualTo("QUEUED");
                assertThat(calls()).isZero();
                assertThat(ready(QUEUE + ".dlq")).isEqualTo(initialDlq);

                faults.cutCommit(OrchestrationPostgresFaults.Cut.AFTER_COMMIT, 0);
                faults.resume();
                await("server committed claim but JDBC lost the response", () -> faults.droppedCommits() == 1);
                await("claim transaction committed before the reply was cut", () -> state(first).processing());
                assertReservation(first, true, true);
                Timestamp originalClaim = state(first).started();
                assertThat(ready(QUEUE)).isEqualTo(1);
                assertThat(calls()).isZero();
                faults.resume();
                await("claim finished before selecting the next job", () -> state(first).ready());
                publish(rejected);
                await("owned claim continues to READY and wrong-family bytes become FAILED",
                        () -> state(first).ready() && state(rejected).failed("PROBE_FAILED") && ready(QUEUE) == 0);
                assertThat(state(first).started()).isEqualTo(originalClaim);
                assertThat(calls()).isEqualTo(1);
                assertStoredHls(first);
                assertRawRetained(first);
                await("stored HLS tail eventually releases the reservation", () -> !reservationExists(first));

                faults.cutCommit(OrchestrationPostgresFaults.Cut.BEFORE_COMMIT, 1);
                publish(finish);
                await("finish transaction loses its connection before COMMIT", () -> faults.droppedCommits() == 2);
                int refused = faults.refusedConnections();
                publish(finish); // Duplicate while the finish is unresolved.
                await("finish DB retries keep the delivery and prefetch slot",
                        () -> faults.refusedConnections() > refused && ready(QUEUE) == 1);
                assertThat(state(finish).processing()).isTrue();
                assertThat(state(finish).master()).isNull();
                assertThat(calls()).isEqualTo(2);
                assertThat(readHls(finish.prefix() + "master.m3u8")).isNotEmpty();
                assertThat(ready(QUEUE + ".dlq")).isEqualTo(initialDlq);
                faults.resume();
                await("finish releases the slot", () -> state(finish).ready());
                publish(waiting);
                await("finish commits before the next delivery can complete",
                        () -> state(finish).ready() && state(waiting).failed("UNSUPPORTED_MEDIA") && ready(QUEUE) == 0);
                assertThat(calls()).isEqualTo(2);
                assertStoredHls(finish);

                publish(first);
                publish(stale);
                publish(new Job(first.job(), UUID.randomUUID(), first.attempt(), first.rawKey()));
                await("READY and stale are skipped and the DB-mismatched delivery dead-letters",
                        () -> ready(QUEUE) == 0 && ready(QUEUE + ".dlq") == initialDlq + 1);
                assertThat(state(first).ready()).isTrue();
                assertThat(state(first).started()).isEqualTo(originalClaim);
                assertThat(state(stale).job()).isEqualTo("FAILED");
                assertThat(calls()).isEqualTo(2);
                assertStoredHls(first);
                Job committed = seed(media.path(H264_AAC_MP4), 1);
                int before = faults.readyCalls();
                faults.cutCommit(OrchestrationPostgresFaults.Cut.AFTER_COMMIT, 1);
                publish(committed);
                await("READY committed before reply lost", () -> faults.droppedCommits() == 3);
                Timestamp finished = state(committed).finished();
                assertThat(finished).isNotNull();
                assertThat(launchTime(committed)).isNull();
                faults.resume();
                await("readback confirms READY and releases storage tail", () -> !reservationExists(committed));
                assertThat(faults.readyCalls()).isEqualTo(before + 1);
                assertThat(state(committed).finished()).isEqualTo(finished);
                assertThat(launchTime(committed)).isNull();
                assertStoredHls(committed);
                assertStoredFrames(committed);
                assertNoJobDirectories();
            } finally {
                faults.resume();
            }
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    @Test
    void abruptWorkerExitRequeuesAndRestartRecoversBeforeEncodingAgain() throws Exception {
        Job interrupted = seed(media.path(H264_AAC_MP4), 1);
        String attemptTen = "video-assets/" + interrupted.asset() + "/attempt-10/master.m3u8";
        String other = "video-assets/" + UUID.randomUUID() + "/attempt-1/master.m3u8";
        seedHls(interrupted.prefix() + "master.m3u8");
        seedHls(attemptTen);
        seedHls(other);
        Path outside = Files.createDirectory(sandbox.resolve("outside"));
        Path sentinel = Files.writeString(outside.resolve("preserve"), "keep");
        Path gate = sandbox.resolve("probe-reached");
        Path stallingProbe = script("stall-ffprobe", "/usr/bin/mkdir " + quote(gate) + "\nexec /bin/sleep 60\n");
        int initialDlq = ready(QUEUE + ".dlq");

        // A cold JVM cannot always finish its first SCRAM login within the 1 s budget of the outage tests.
        var childSettings = settings(stallingProbe.toString(), reserve());
        childSettings.put("WORKER_JDBC_CONNECT_TIMEOUT_SECONDS", "5");
        childSettings.put("WORKER_JDBC_READ_TIMEOUT_SECONDS", "10");
        childSettings.put("WORKER_JDBC_STATEMENT_TIMEOUT_MS", "5000");
        Process child = startChild(childSettings);
        try {
            await("child worker completed startup and subscribed", Duration.ofSeconds(90), () -> {
                assertThat(child.isAlive()).as("fixture worker has not exited during startup").isTrue();
                return consumers() == 1;
            });
            publish(interrupted);
            await("child is processing and has downloaded its raw input", () -> {
                assertThat(child.isAlive()).as("fixture worker has not exited before processing").isTrue();
                return Files.exists(gate) && state(interrupted).processing() && ready(QUEUE) == 0;
            });
            try (var entries = Files.list(scratch)) {
                Path jobDir = entries.filter(path -> path.getFileName().toString().startsWith("job-"))
                        .findFirst().orElseThrow();
                Files.createSymbolicLink(jobDir.resolve("outside-link"), outside);
            }
        } catch (AssertionError failure) {
            String log = Files.readString(sandbox.resolve("worker-child.log"));
            throw new AssertionError("Child startup reached Spring="
                    + log.contains("Started VodWorkerApplication") + ", recovery="
                    + log.contains("Worker database recovery completed") + ", broker="
                    + log.contains("Created new connection") + ", cause="
                    + log.lines().filter(line -> line.contains("Exception") || line.contains("SQLState")).map(line -> line.replaceAll("\s+", " "))
                            .limit(6).toList(), failure);
        } finally {
            killChild(child);
        }
        await("crash requeued the unacknowledged delivery", () -> ready(QUEUE) == 1 && consumers() == 0);
        assertThat(state(interrupted).processing()).isTrue();
        assertReservation(interrupted, true, true);
        assertThat(readHls(interrupted.prefix() + "master.m3u8")).isNotEmpty();

        try (var worker = startWorker(settings("ffprobe", reserve()), null)) {
            await("restart recovery persists the orphan outcome and acknowledges its requeued delivery",
                    () -> state(interrupted).failed("WORKER_INTERRUPTED") && ready(QUEUE) == 0 && consumers() == 1);
            assertNoJobDirectories();
            assertThat(Files.readString(sentinel)).isEqualTo("keep");
            assertReservation(interrupted, false, false);
            assertMissingHls(interrupted.prefix() + "master.m3u8");
            assertThat(readHls(attemptTen)).isNotEmpty();
            assertThat(readHls(other)).isNotEmpty();
            assertRawRetained(interrupted);
            assertThat(calls()).isZero();
            assertThat(ready(QUEUE + ".dlq")).isEqualTo(initialDlq);
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.EnumSource(OrchestrationPostgresFaults.Cut.class)
    void crashWithLostReadyReplyRecoversOnlyUncommittedFrames(OrchestrationPostgresFaults.Cut cut)
            throws Exception {
        var job = seed(media.path(H264_AAC_MP4), 1);
        var config = settings("ffprobe", reserve());
        config.put("WORKER_JDBC_CONNECT_TIMEOUT_SECONDS", "5");
        config.put("WORKER_JDBC_READ_TIMEOUT_SECONDS", "10");
        config.put("WORKER_JDBC_STATEMENT_TIMEOUT_MS", "5000");
        UUID version;
        try (var faults = new OrchestrationPostgresFaults()) {
            var child = startChild(config, faults.port());
            try {
                await("child ready", Duration.ofSeconds(90), () -> consumers() == 1);
                faults.cutCommit(cut, 1); // Skip the claim, cut the finish and refuse any readback.
                publish(job);
                await("READY reply lost after all PUTs", Duration.ofSeconds(90), () -> faults.droppedCommits() == 1);
                version = faults.frameVersion();
                assertThat(version).isNotNull();
                assertThat(faults.readyCalls()).isOne();
                assertThat(framePresent(job.prefix(), version, "w320")).isTrue();
                assertThat(framePresent(job.prefix(), version, "w640")).isTrue();
            } finally {
                killChild(child);
            }
        }
        await("broker requeued after crash", () -> ready(QUEUE) == 1 && consumers() == 0);
        boolean committed = cut == OrchestrationPostgresFaults.Cut.AFTER_COMMIT;
        assertThat(state(job).ready()).isEqualTo(committed);
        assertThat(state(job).processing()).isEqualTo(!committed);
        String sibling = "video-assets/" + job.asset() + "/attempt-10/";
        byte[] marker = {1, 2, 3};
        workerStorage.putObject(PutObjectArgs.builder().bucket("vod-thumbnails")
                .object(sibling + "frames/" + version + "/w320.webp")
                .stream(new ByteArrayInputStream(marker), (long) marker.length, -1L).build());
        try (var worker = startWorker(config, null)) {
            await("restart acknowledges the terminal delivery", () -> ready(QUEUE) == 0 && consumers() == 1);
            assertThat(calls()).isOne();
            if (committed) {
                assertThat(state(job).ready()).isTrue();
                assertStoredFrames(job);
                assertStoredHls(job);
            } else {
                assertThat(state(job).failed("WORKER_INTERRUPTED")).isTrue();
                assertMissingHls(job.prefix() + "master.m3u8");
                assertThat(framePresent(job.prefix(), version, "w320")).isFalse();
                assertThat(framePresent(job.prefix(), version, "w640")).isFalse();
            }
            assertThat(framePresent(sibling, version, "w320")).isTrue();
            assertRawRetained(job);
            assertNoJobDirectories();
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    private boolean framePresent(String prefix, UUID version, String variant) throws Exception {
        var request = GetObjectArgs.builder().bucket("vod-thumbnails")
                .object(prefix + "frames/" + version + "/" + variant + ".webp").build();
        try (var response = backendStorage.getObject(request)) {
            return response.read() != -1;
        } catch (ErrorResponseException error) {
            if ("NoSuchKey".equals(error.errorResponse().code())) return false;
            throw error;
        }
    }

    @Test
    void stopBeforeReadyRollsBackPublicationAndReconcilesRealWritesBeforeAcknowledging() throws Exception {
        Job job = seed(media.path(H264_AAC_MP4), 1);
        try (var faults = new OrchestrationPostgresFaults();
                var worker = startWorker(settings("ffprobe", reserve()), faults)) {
            faults.holdFirstReady();
            try {
                publish(job);
                await("all HLS uploaded before READY", () -> faults.readyCalls() == 1);
                try (var db = database.getConnection()) {
                    update(db, """
                            UPDATE encoding_jobs SET stop_requested_at=clock_timestamp(), revision=revision+1
                            WHERE id=? AND status='PROCESSING' AND stop_requested_at IS NULL
                            """, job.job());
                }
                assertThat(state(job).processing()).isTrue();
            } finally {
                faults.releaseReady();
            }
            // The PUT tail precedes cancellation. The separate cleanup tail starts after the last DELETE.
            await("writer stopped and paired cancellation committed", () -> state(job).job().equals("CANCELLED"));
            await("cleanup requests drained and reservation released", () -> !reservationExists(job));
            assertThat(state(job).asset()).isEqualTo("CANCELLED");
            assertThat(state(job).master()).isNull();
            assertThat(launchTime(job)).isNull();
            assertRawRetained(job);
            assertMissingHls(job.prefix() + "master.m3u8");
            assertNoJobDirectories();
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    @Test
    void rejectsInsufficientDiskBeforeMediaWorkAndRetainsRaw() throws Exception {
        Job job = seed(media.path(H264_AAC_MP4), 1);
        long impossibleReserve = Files.getFileStore(scratch).getTotalSpace() / MIB + 1;
        int initialDlq = ready(QUEUE + ".dlq");
        try (var worker = startWorker(settings("ffprobe", impossibleReserve), null)) {
            publish(job);
            await("disk check persists FAILED and acknowledges the delivery",
                    () -> state(job).failed("INSUFFICIENT_DISK") && ready(QUEUE) == 0);
            assertThat(state(job).started()).isNull();
            assertRawRetained(job);
            assertThat(calls()).isZero();
            assertNoJobDirectories();
            assertMissingHls(job.prefix() + "master.m3u8");
            assertThat(ready(QUEUE + ".dlq")).isEqualTo(initialDlq);
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    @Test
    void truncatedFaststartAndCoverArtAreFailedWithoutExposingPartialHls() throws Exception {
        Job truncated = seed(media.path(TRUNCATED_FASTSTART_MP4), 1);
        Job cover = seed(media.path(COVER_ART_ONLY_MP4), 1);
        seedHls(truncated.prefix() + "master.m3u8");
        int initialDlq = ready(QUEUE + ".dlq");
        try (var worker = startWorker(settings("ffprobe", reserve()), null)) {
            publish(truncated);
            await("first job terminal", () -> state(truncated).failed("ENCODE_FAILED"));
            publish(cover);
            await("output validation and stream selection reject generated negatives",
                    () -> state(truncated).failed("ENCODE_FAILED") && state(cover).failed("UNSUPPORTED_MEDIA")
                            && ready(QUEUE) == 0);
            assertThat(calls()).isEqualTo(1);
            assertNoJobDirectories();
            assertMissingHls(truncated.prefix() + "master.m3u8");
            assertMissingHls(cover.prefix() + "master.m3u8");
            assertThat(ready(QUEUE + ".dlq")).isEqualTo(initialDlq);
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    @Test
    void realSplitPublishesPrivatePgsAndReportsFailedAudioWithoutLeakingTheHold() throws Exception {
        Job rich = seed(media.withPgs(H264_AAC_MP4, sandbox.resolve("rich.mkv")), 1);
        Job bad = seed(media.withPgs(com.vodplatform.worker.testsupport.MediaFixture.MP2_AUDIO_MKV,
                sandbox.resolve("bad.mkv")), 1);
        try (var worker = startWorker(settings("ffprobe", reserve()), null)) {
            publish(rich);
            await("first job ready", () -> state(rich).ready());
            publish(bad);
            await("both reports persisted", () -> state(rich).ready() && state(bad).failed("UNSUPPORTED_MEDIA"));
            assertThat(calls()).isEqualTo(2); // one split, one HLS encode
            assertThat(readHls(rich.prefix() + "sidecars/pgs-2.sup")).startsWith((byte) 'P', (byte) 'G');
            assertThat(readHls(rich.prefix() + "master.m3u8")).isNotEmpty();
            assertRawRetained(rich);
            try (var db = database.getConnection();
                    var statement = db.prepareStatement("""
                            SELECT good.source_streams -> 2 ->> 'outcome', bad.source_streams -> 1 ->> 'reason',
                                   bad.source_streams -> 2 ->> 'reason', bad.source_streams -> 2 ->> 'outcome'
                            FROM video_assets good, video_assets bad WHERE good.id = ? AND bad.id = ?
                            """)) {
                statement.setObject(1, rich.asset());
                statement.setObject(2, bad.asset());
                try (var rows = statement.executeQuery()) {
                    assertThat(rows.next()).isTrue();
                    assertThat(rows.getString(1)).isEqualTo("PRESERVED");
                    assertThat(rows.getString(2)).isEqualTo("UNSUPPORTED_CODEC");
                    assertThat(rows.getString(3)).isEqualTo("PGS_NOT_PRESERVED");
                    assertThat(rows.getString(4)).isEqualTo("DROPPED");
                }
            }
            await("reservation tails end", () -> !reservationExists(rich) && !reservationExists(bad));
            assertNoJobDirectories();
        }
        assertNothingRequeuedAfterClosingWorker();
    }

    @Test
    void realDeadlocksShareOneReadyBudgetAcrossALostCommitAndOutageAndHoldUntilFencedStop() throws Exception {
        Job stuck = seed(media.path(H264_AAC_MP4), 1);
        Job waiting = seed(media.path(AUDIO_ONLY_MP4), 1);
        int dlq = ready(QUEUE + ".dlq");
        var config = settings("ffprobe", reserve());
        // Leave PostgreSQL's deadlock detector time to select the first waiter.
        config.put("WORKER_JDBC_STATEMENT_TIMEOUT_MS", "6000");
        config.put("WORKER_JDBC_READ_TIMEOUT_SECONDS", "10");
        try (var faults = new OrchestrationPostgresFaults();
                var worker = startWorker(config, faults);
                var blocker = database.getConnection()) {
            faults.holdFirstReady();
            publish(stuck);
            await("upload complete, before first READY lock", () -> faults.readyCalls() == 1);
            publish(stuck);
            blocker.setAutoCommit(false);
            lockJob(blocker, stuck);
            faults.cutCommit(OrchestrationPostgresFaults.Cut.BEFORE_COMMIT, 0);
            faults.releaseReady();
            abortReady(blocker, stuck);
            blocker.rollback();
            await("lost second READY commit, database unreachable", () ->
                    faults.droppedCommits() == 1 && faults.refusedConnections() > 0);
            assertThat(state(stuck).processing()).isTrue();
            assertThat(launchTime(stuck)).isNull();

            // Readback needs the job lock too. Gate the next write only, after readback returns RETRY.
            faults.holdFirstReady();
            faults.resume();
            await("readback sees rolled back completion", () -> faults.readyCalls() == 3);
            lockJob(blocker, stuck);
            faults.releaseReady();
            abortReady(blocker, stuck);
            abortReady(blocker, stuck);
            blocker.rollback();

            // Longer than both the storage tail and a ledger reconciliation period.
            Thread.sleep(8_000);
            try (var db = database.getConnection()) {
                update(db, """
                        UPDATE encoding_jobs SET heartbeat_at=clock_timestamp()-interval '46 seconds'
                        WHERE id=? AND status='PROCESSING'
                        """, stuck.job());
            }
            // Wait past another pulse. Operator recovery must not keep reporting a healthy writer.
            Thread.sleep(13_000);
            try (var db = database.getConnection(); var check = db.prepareStatement("""
                    SELECT heartbeat_at < clock_timestamp()-interval '45 seconds'
                    FROM encoding_jobs WHERE id=? AND status='PROCESSING'
                    """)) {
                check.setObject(1, stuck.job());
                try (var row = check.executeQuery()) {
                    assertThat(row.next()).isTrue();
                    assertThat(row.getBoolean(1)).isTrue();
                }
            }
            assertThat(faults.readyCalls()).isEqualTo(4);
            assertThat(state(stuck).processing()).isTrue();
            assertThat(launchTime(stuck)).isNull();
            assertThat(ready(QUEUE)).isOne();
            assertThat(state(waiting).job()).isEqualTo("QUEUED");
            assertThat(ready(QUEUE + ".dlq")).isEqualTo(dlq);
            assertThat(calls()).isOne();
            assertReservation(stuck, true, false);
            var master = readHls(stuck.prefix() + "master.m3u8");
            var playlist = HlsPlaylist.parse(new String(master, StandardCharsets.UTF_8));
            assertThat(playlist.segments()).isNotEmpty();
            for (var segment : playlist.segments()) {
                assertThat(readHls(stuck.prefix() + segment.uri())).isNotEmpty();
            }
        }
        await("unacknowledged delivery returned on fenced stop", () -> consumers() == 0 && ready(QUEUE) == 2);
        assertReservation(stuck, true, false);
        assertThat(state(stuck).processing()).isTrue();
        assertThat(readHls(stuck.prefix() + "master.m3u8")).isNotEmpty();
        try (var recovered = startWorker(config, null)) {
            await("startup resolves stopped writer", () -> state(stuck).failed("WORKER_INTERRUPTED"));
            publish(waiting);
            await("next claim after recovery", () -> state(waiting).failed("UNSUPPORTED_MEDIA"));
        }
    }

    private static void lockJob(java.sql.Connection blocker, Job job) throws Exception {
        try (var lock = blocker.prepareStatement("SELECT id FROM encoding_jobs WHERE id = ? FOR UPDATE")) {
            lock.setObject(1, job.job());
            try (var rows = lock.executeQuery()) {
                assertThat(rows.next()).isTrue();
            }
        }
    }

    private static void abortReady(java.sql.Connection blocker, Job job) throws Exception {
        // Test-only inversion. READY has locked the asset, and is waiting for our job.
        var point = blocker.setSavepoint();
        try (var query = blocker.createStatement()) {
            await("READY blocked at job", () -> {
                try (var rows = query.executeQuery("""
                        -- A heartbeat can also be waiting for the job. Only READY already holds the asset.
                        SELECT EXISTS (SELECT FROM pg_locks waiter
                            WHERE NOT waiter.granted AND pg_backend_pid() = ANY(pg_blocking_pids(waiter.pid))
                              AND EXISTS (SELECT FROM pg_locks held WHERE held.pid=waiter.pid AND held.granted
                                  AND held.relation='public.video_assets'::regclass AND held.mode='RowShareLock'))
                        """)) {
                    rows.next();
                    return rows.getBoolean(1);
                }
            });
        }
        try (var lock = blocker.prepareStatement("""
                SELECT id FROM video_assets WHERE id = ? FOR UPDATE
                """)) {
            lock.setObject(1, job.asset());
            try (var rows = lock.executeQuery()) {
                assertThat(rows.next()).isTrue();
            }
        }
        blocker.rollback(point);
    }

    private Timestamp launchTime(Job job) throws Exception {
        try (var db = database.getConnection();
                var query = db.prepareStatement("""
                        SELECT t.first_playable_at, e.first_playable_at, e.first_playable_kind
                        FROM titles t JOIN episodes e ON e.title_id = t.id
                        JOIN video_assets a ON a.episode_id = e.id WHERE a.id = ?
                        """)) {
            query.setObject(1, job.asset());
            try (var rows = query.executeQuery()) {
                assertThat(rows.next()).isTrue();
                Timestamp time = rows.getTimestamp(1);
                assertThat(rows.getTimestamp(2)).isEqualTo(time);
                assertThat(rows.getString(3)).isEqualTo(time == null ? null : "LAUNCH");
                return time;
            }
        }
    }

    private void declareQueue() throws IOException {
        String dlx = QUEUE + ".dlx";
        String dlq = QUEUE + ".dlq";
        publishChannel.exchangeDeclare(dlx, "direct", true);
        publishChannel.queueDeclare(dlq, true, false, false, null);
        publishChannel.queueDeclare(QUEUE, true, false, false,
                Map.of("x-dead-letter-exchange", dlx, "x-dead-letter-routing-key", dlq));
        publishChannel.queueBind(dlq, dlx, dlq);
    }

    private void publish(Job job) throws Exception {
        // This fixture has no API relay. Nominate just the head and also exercise old/duplicate payloads.
        try (var db = database.getConnection(); var dispatch = db.createStatement()) {
            dispatch.execute("SELECT * FROM encoding_dispatch(10000,1800)");
        }
        var message = new EncodingJobMessage(job.job(), job.asset(), job.attempt());
        var properties = new AMQP.BasicProperties.Builder().contentType("application/json")
                .messageId(job.job().toString()).deliveryMode(2).build();
        publishChannel.basicPublish("", QUEUE, true, properties, new EncodingJobMessageCodec().encode(message));
        publishChannel.waitForConfirmsOrDie(10_000);
    }

    private int ready(String queue) throws IOException {
        return admin.queueDeclarePassive(queue).getMessageCount();
    }

    private int consumers() throws IOException {
        return admin.queueDeclarePassive(QUEUE).getConsumerCount();
    }

    private void assertNothingRequeuedAfterClosingWorker() throws Exception {
        await("worker consumer closed", () -> consumers() == 0);
        assertThat(ready(QUEUE)).as("closing the listener did not requeue a terminal delivery").isZero();
    }

    private Job seed(Path fixture, int attempt) throws Exception {
        UUID movie = UUID.randomUUID();
        UUID episode = UUID.randomUUID();
        UUID asset = UUID.randomUUID();
        String rawKey = "s5w7/" + asset + (fixture.toString().endsWith(".mkv") ? ".mkv" : ".mp4");
        try (var stream = Files.newInputStream(fixture)) {
            backendStorage.putObject(PutObjectArgs.builder().bucket(RAW).object(rawKey)
                    .stream(stream, Files.size(fixture), -1L).contentType("video/mp4").build());
        }
        Job job = new Job(UUID.randomUUID(), asset, attempt, rawKey);
        try (var connection = database.getConnection()) {
            connection.setAutoCommit(false);
            update(connection, """
                    INSERT INTO titles(id, title, slug, description, status, created_at, updated_at, content_type)
                    VALUES (?, 'Fixture', ?, 'Fixture', 'DRAFT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'MOVIE')
                    """, movie, "s5w7-" + movie);
            update(connection, """
                    INSERT INTO episodes(id, title_id, ordinal, display_label, status, created_at, updated_at)
                    VALUES (?, ?, 1, '1', 'DRAFT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    """, episode, movie);
            update(connection, """
                    INSERT INTO video_assets(id, episode_id, raw_bucket, raw_object_key, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'QUEUED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                    """, asset, episode, RAW, rawKey);
            insert(connection, job, "QUEUED");
            connection.commit();
        }
        return job;
    }

    private Job insertAttempt(Job current, int attempt, String status) throws Exception {
        Job job = new Job(UUID.randomUUID(), current.asset(), attempt, current.rawKey());
        try (var connection = database.getConnection()) {
            insert(connection, job, status);
        }
        return job;
    }

    private static void insert(java.sql.Connection connection, Job job, String status) throws Exception {
        update(connection, """
                INSERT INTO encoding_jobs(id, video_asset_id, status, attempt, queued_at, published_at)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, NULL)
                """, job.job(), job.asset(), status, job.attempt());
    }

    private static void update(java.sql.Connection connection, String sql, Object... args) throws Exception {
        try (var statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) statement.setObject(i + 1, args[i]);
            assertThat(statement.executeUpdate()).isEqualTo(1);
        }
    }

    private void assertReservation(Job job, boolean expected, boolean hold) throws Exception {
        assertThat(reservationExists(job)).isEqualTo(expected);
        try (var connection = database.getConnection();
                var statement = connection.prepareStatement(
                        "SELECT admission_hold FROM disk_ledger_holders WHERE role = 'WORKER'");
                var result = statement.executeQuery()) {
            assertThat(result.next()).isTrue();
            assertThat(result.getBoolean(1)).isEqualTo(hold);
        }
    }

    private boolean reservationExists(Job job) throws Exception {
        try (var connection = database.getConnection();
                var statement = connection.prepareStatement(
                        "SELECT FROM disk_reservations WHERE subject_id = ? AND holder_role = 'WORKER'")) {
            statement.setObject(1, job.job());
            try (var rows = statement.executeQuery()) {
                return rows.next();
            }
        }
    }

    private Snapshot state(Job job) throws Exception {
        try (var connection = database.getConnection(); var statement = connection.prepareStatement("""
                SELECT a.status, j.status, a.hls_master_object_key, a.failure_reason, j.error_message,
                       j.started_at, a.duration_seconds, a.width, a.height, a.hls_bucket, j.finished_at
                FROM video_assets a JOIN encoding_jobs j ON j.video_asset_id = a.id
                WHERE a.id = ? AND j.id = ?
                """)) {
            statement.setObject(1, job.asset());
            statement.setObject(2, job.job());
            try (var rows = statement.executeQuery()) {
                assertThat(rows.next()).isTrue();
                return new Snapshot(rows.getString(1), rows.getString(2), rows.getString(3), rows.getString(4),
                        rows.getString(5), rows.getTimestamp(6), rows.getInt(7), rows.getInt(8), rows.getInt(9),
                        rows.getString(10), rows.getTimestamp(11));
            }
        }
    }

    private void assertStoredHls(Job job) throws Exception {
        Snapshot result = state(job);
        assertThat(result.master()).isEqualTo(job.prefix() + "master.m3u8");
        assertThat(result.bucket()).isEqualTo(HLS);
        assertThat(result.duration()).isEqualTo(13);
        assertThat(result.width()).isEqualTo(640);
        assertThat(result.height()).isEqualTo(360);
        assertThat(result.finished()).isNotNull();
        assertThat(result.failure()).isNull();
        assertThat(result.error()).isNull();
        Path hls = Files.createTempDirectory(sandbox, "check-hls-");
        Files.createDirectory(hls.resolve("segments"));
        byte[] master = readHls(result.master());
        Files.write(hls.resolve("master.m3u8"), master);
        var playlist = HlsPlaylist.parse(new String(master, StandardCharsets.UTF_8));
        for (var segment : playlist.segments()) {
            assertThat(segment.uri()).matches("segments/[A-Za-z0-9._-]+\\.ts");
            Files.write(hls.resolve(segment.uri()), readHls(job.prefix() + segment.uri()));
        }
        assertThat(HlsOutputCheck.d27Violations(hls, MediaFixtures.sourceSeconds(H264_AAC_MP4))).isEmpty();
    }

    private void assertStoredFrames(Job job) throws Exception {
        // V26 hides every draft frame. Keep the real viewer check and release this synthetic fixture first.
        assertThat(launchTime(job)).isNull();
        try (var db = database.getConnection()) {
            db.setAutoCommit(false);
            UUID reviewer = UUID.randomUUID();
            update(db, """
                    INSERT INTO users(id,email,password_hash,display_name,status,created_at,updated_at)
                    VALUES (?,?,'disabled-fixture','Fixture','ACTIVE',now(),now())
                    """, reviewer, reviewer + "@example.test");
            update(db, "INSERT INTO subtitle_sets VALUES (?,0)", job.asset());
            update(db, """
                    INSERT INTO vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,mode,
                            digests,reviewer,evidence)
                    SELECT id,1,episode_id,?,0,'APPROVED','HARD','{}',?,'{"decision":"APPROVE","mode":"HARD"}'
                    FROM video_assets WHERE id=? AND status='READY'
                    """, String.valueOf(job.attempt()), reviewer, job.asset());
            update(db, "UPDATE video_assets SET timeline_id=gen_random_uuid() WHERE id=?", job.asset());
            update(db, """
                    UPDATE episodes SET active_video_asset_id=?, activation_generation=1
                    WHERE id=(SELECT episode_id FROM video_assets WHERE id=?)
                    """, job.asset(), job.asset());
            update(db, """
                    UPDATE episodes SET status='PUBLISHED'
                    WHERE id=(SELECT episode_id FROM video_assets WHERE id=?)
                    """, job.asset());
            update(db, """
                    UPDATE titles SET status='PUBLISHED'
                    WHERE id=(SELECT e.title_id FROM episodes e JOIN video_assets a ON a.episode_id=e.id WHERE a.id=?)
                    """, job.asset());
            db.commit();
        }
        assertThat(launchTime(job)).isNotNull();
        try (var connection = database.getConnection();
                var statement = connection.prepareStatement("""
                    SELECT v.variant, v.object_key, v.byte_length, v.sha256
                    FROM viewer_image_variants v JOIN video_assets a ON a.episode_id = v.owner_id
                    WHERE a.id = ? AND v.kind = 'frame' ORDER BY v.width
                    """)) {
            statement.setObject(1, job.asset());
            var variants = new java.util.ArrayList<String>();
            try (var rows = statement.executeQuery()) {
                while (rows.next()) {
                    String key = rows.getString(2);
                    variants.add(rows.getString(1));
                    assertThat(key.startsWith(job.prefix() + "frames/")).isTrue();
                    var request = GetObjectArgs.builder().bucket("vod-thumbnails").object(key).build();
                    try (var response = backendStorage.getObject(request)) {
                        byte[] bytes = response.readAllBytes();
                        assertThat(bytes.length).isEqualTo(rows.getInt(3));
                        var digest = java.security.MessageDigest.getInstance("SHA-256");
                        assertThat(digest.digest(bytes)).isEqualTo(rows.getBytes(4));
                    }
                }
            }
            assertThat(variants).containsExactly("w320", "w640");
        }
    }

    private byte[] readHls(String key) throws Exception {
        try (var response = backendStorage.getObject(GetObjectArgs.builder().bucket(HLS).object(key).build())) {
            return response.readAllBytes();
        }
    }

    private void assertMissingHls(String key) throws Exception {
        await("failed attempt prefix absent in Silo", () -> {
            try {
                readHls(key);
                return false;
            } catch (ErrorResponseException error) {
                if ("NoSuchKey".equals(error.errorResponse().code())) return true;
                throw error;
            }
        });
    }

    private void seedHls(String key) throws Exception {
        byte[] body = "#EXTM3U\n".getBytes(StandardCharsets.UTF_8);
        workerStorage.putObject(PutObjectArgs.builder().bucket(HLS).object(key)
                .stream(new ByteArrayInputStream(body), (long) body.length, -1L).build());
    }

    private void assertRawRetained(Job job) throws Exception {
        assertThat(workerStorage.statObject(StatObjectArgs.builder().bucket(RAW).object(job.rawKey()).build()).size())
                .isPositive();
    }

    private Map<String, String> settings(String probe, long reserveMb) {
        var settings = new LinkedHashMap<String, String>(Map.ofEntries(
                Map.entry("SPRING_DATASOURCE_URL", "jdbc:postgresql://postgres:5432/" + DATABASE),
                Map.entry("SPRING_DATASOURCE_USERNAME", required("POSTGRES_WORKER_USER")),
                Map.entry("SPRING_DATASOURCE_PASSWORD", required("POSTGRES_WORKER_PASSWORD")),
                Map.entry("WORKER_JDBC_CONNECT_TIMEOUT_SECONDS", "1"),
                Map.entry("WORKER_JDBC_READ_TIMEOUT_SECONDS", "2"),
                Map.entry("WORKER_JDBC_STATEMENT_TIMEOUT_MS", "1000"),
                Map.entry("RABBITMQ_HOST", "rabbitmq"),
                Map.entry("RABBITMQ_PORT", "5672"),
                Map.entry("RABBITMQ_USERNAME", required("RABBITMQ_WORKER_USERNAME")),
                Map.entry("RABBITMQ_PASSWORD", required("RABBITMQ_WORKER_PASSWORD")),
                Map.entry("RABBITMQ_ENCODING_QUEUE", QUEUE),
                Map.entry("MINIO_ENDPOINT", MINIO),
                Map.entry("MINIO_ACCESS_KEY", required("MINIO_WORKER_ACCESS_KEY")),
                Map.entry("MINIO_SECRET_KEY", required("MINIO_WORKER_SECRET_KEY")),
                Map.entry("MINIO_BUCKET_THUMBNAILS", "vod-thumbnails"),
                Map.entry("WORKER_POST_ENCODE_TIMEOUT_SECONDS", "20"),
                Map.entry("MINIO_BUCKET_RAW", RAW), Map.entry("MINIO_BUCKET_HLS", HLS),
                Map.entry("MINIO_CONNECT_TIMEOUT_MS", "1000"), Map.entry("MINIO_READ_TIMEOUT_MS", "5000"),
                Map.entry("MINIO_WRITE_TIMEOUT_MS", "5000"),
                Map.entry("WORKER_CONCURRENCY", "1"), Map.entry("WORKER_PREFETCH", "1"),
                Map.entry("WORKER_TEMP_DIR", scratch.toString()),
                Map.entry("FFMPEG_PATH", ffmpeg.toString()), Map.entry("FFPROBE_PATH", probe),
                Map.entry("WORKER_FFPROBE_TIMEOUT_SECONDS", "15"),
                Map.entry("WORKER_FFMPEG_TIMEOUT_MIN_SECONDS", "30"),
                Map.entry("WORKER_FFMPEG_TIMEOUT_FACTOR", "10"),
                Map.entry("WORKER_MAX_DURATION_SECONDS", "10800"), Map.entry("WORKER_MAX_WIDTH", "1920"),
                Map.entry("WORKER_MAX_INPUT_STREAMS", "32"), Map.entry("WORKER_MAX_AUDIO_TRACKS", "4"),
                Map.entry("WORKER_MAX_HEIGHT", "1080"), Map.entry("WORKER_MAX_STREAMS", "8"),
                Map.entry("HLS_SEGMENT_SECONDS", "6"), Map.entry("HLS_TARGET_HEIGHT", "720"),
                Map.entry("HLS_VIDEO_MAXRATE_KBPS", "4000"), Map.entry("WORKER_FFMPEG_THREADS", "1"),
                Map.entry("WORKER_OUTPUT_BUDGET_KBPS", "5000"),
                Map.entry("WORKER_DISK_WAIT_SECONDS", "2"), Map.entry("DISK_HEADROOM_MB", Long.toString(reserveMb))));
        settings.put("SPRING_MAIN_WEB_APPLICATION_TYPE", "none");
        settings.put("SPRING_MAIN_BANNER_MODE", "off");
        return settings;
    }

    private static ConfigurableApplicationContext startWorker(Map<String, String> settings,
            OrchestrationPostgresFaults faults) {
        return launchFixture(settings, faults == null ? null : faults.port());
    }

    /** Separate JVM so the test can kill the real worker before it can read back a lost COMMIT. */
    public static void main(String[] args) {
        launchFixture(Map.of(), Integer.parseInt(args[0]));
    }

    private static ConfigurableApplicationContext launchFixture(Map<String, String> settings, Integer proxyPort) {
        return new SpringApplicationBuilder(VodWorkerApplication.class).web(WebApplicationType.NONE)
                .registerShutdownHook(false).initializers(context -> {
                    context.getEnvironment().getPropertySources().addFirst(
                            new MapPropertySource("orchestration-fixture", new LinkedHashMap<>(settings)));
                    if (proxyPort != null) context.getBeanFactory().addBeanPostProcessor(new BeanPostProcessor() {
                        @Override
                        public Object postProcessBeforeInitialization(Object bean, String beanName) {
                            if (bean instanceof PGSimpleDataSource source) {
                                OrchestrationPostgresFaults.route(source, proxyPort);
                            }
                            return bean;
                        }
                    });
                }).run();
    }

    private Process startChild(Map<String, String> settings) throws IOException {
        return startChild(settings, null);
    }

    private Process startChild(Map<String, String> settings, Integer proxyPort) throws IOException {
        String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        var command = proxyPort == null
                ? new ProcessBuilder(java, "-cp", childClasspath, VodWorkerApplication.class.getName())
                : new ProcessBuilder(java, "-cp", childClasspath, getClass().getName(), proxyPort.toString());
        command.environment().putAll(settings);
        return command.redirectErrorStream(true).redirectOutput(sandbox.resolve("worker-child.log").toFile()).start();
    }

    private static void killChild(Process child) throws InterruptedException {
        var descendants = child.descendants().toList();
        child.destroyForcibly();
        descendants.forEach(ProcessHandle::destroyForcibly);
        assertThat(child.waitFor(10, TimeUnit.SECONDS)).isTrue();
    }

    private Path script(String name, String content) throws IOException {
        Path executable = Files.writeString(sandbox.resolve(name), "#!/bin/sh\n" + content);
        Files.setPosixFilePermissions(executable, PosixFilePermissions.fromString("rwx------"));
        return executable;
    }

    private static String quote(Path path) {
        return "'" + path.toString().replace("'", "'\"'\"'") + "'";
    }

    private static long reserve() {
        return Long.parseLong(System.getenv().getOrDefault("WORKER_TEST_DISK_RESERVE_MB", "512"));
    }

    private int calls() throws IOException {
        try (var calls = Files.list(encodeCalls)) {
            return Math.toIntExact(calls.count());
        }
    }

    private void assertNoJobDirectories() throws Exception {
        await("job directory removed", () -> {
            try (var paths = Files.list(scratch)) {
                return paths.noneMatch(path -> path.getFileName().toString().startsWith("job-"));
            }
        });
    }

    private static Connection connectRabbit(String role) throws Exception {
        var factory = new ConnectionFactory();
        factory.setHost("rabbitmq");
        factory.setPort(5672);
        factory.setUsername(required(role + "_USERNAME"));
        factory.setPassword(required(role + "_PASSWORD"));
        factory.setConnectionTimeout(10_000);
        factory.setHandshakeTimeout(20_000);
        factory.setChannelRpcTimeout(10_000);
        factory.setAutomaticRecoveryEnabled(false);
        return factory.newConnection();
    }

    private static MinioClient storage(String role) {
        return MinioClient.builder().endpoint(MINIO).region("us-east-1")
                .credentials(required(role + "_ACCESS_KEY"), required(role + "_SECRET_KEY")).build();
    }

    private static String required(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) throw new IllegalStateException("Missing fixture setting " + name);
        return value;
    }

    private static void await(String description, Callable<Boolean> condition) throws Exception {
        await(description, Duration.ofSeconds(30), condition);
    }

    private static void await(String description, Duration wait, Callable<Boolean> condition) throws Exception {
        long expires = System.nanoTime() + wait.toNanos();
        while (System.nanoTime() < expires) {
            if (condition.call()) return;
            Thread.sleep(100);
        }
        throw new AssertionError("Timed out waiting for " + description);
    }

    private record Job(UUID job, UUID asset, int attempt, String rawKey) {
        String prefix() { return "video-assets/" + asset + "/attempt-" + attempt + "/"; }
    }

    private record Snapshot(String asset, String job, String master, String failure, String error, Timestamp started,
                            int duration, int width, int height, String bucket, Timestamp finished) {
        boolean ready() { return "READY".equals(asset) && "READY".equals(job); }
        boolean processing() { return "PROCESSING".equals(asset) && "PROCESSING".equals(job); }
        boolean failed(String code) {
            return "FAILED".equals(asset) && "FAILED".equals(job) && code.equals(failure) && code.equals(error)
                    && finished != null;
        }
    }
}
