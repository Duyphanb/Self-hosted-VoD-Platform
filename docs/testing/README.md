# Testing Docs

Use this folder for verification evidence and hardening guides.

## Editorial collections and Home

- [P26 verification](EDITORIAL.md) covers editorial administration, viewer queries, images, Home stability and rollback.

## Media experiments

- [Subtitle preparation and timing](AI-VIETSUB-BENCHMARK.md) covers speech recognition, translation, timing recovery and wrong-source controls.
- [720p and 1080p video quality](VIDEO-QUALITY-BENCHMARK.md) records the desktop comparison and remaining target-VM checks.

## Planned Contents

- manual E2E checklist
- Postman collection notes
- Newman run plan
- smoke test checklist
- known limitations
- test evidence index

## Current Hardening Guides

- [Sprint 2 Auth closeout](SPRINT-2-CLOSEOUT.md)
- [Dependency security](DEPENDENCY-SECURITY.md)
- [Upload transport/storage rehearsal](UPLOAD-REHEARSAL.md)
- [Worker encode measurement (#124)](WORKER-ENCODE-MEASUREMENT.md) (template until the arm64 run is recorded)

## Upload edge checks

Run `python -m unittest discover -s deploy/tests -p 'test_*.py'` from the repository root
for the static route, inheritance and limit-equality checks. With Docker available, run
`python deploy/tests/nginx-edge-smoke.py`; it creates and removes its own
`vod-auth-audit-*` network and containers. No application JVM or existing Compose volumes
are used. It checks Nginx syntax, Content-Length/chunked streaming, route body limits,
edge JSON errors, unchanged backend error bodies, and HLS/health routing.
Scratch files use the system temporary directory and are removed on exit. For a
Docker Desktop bind mount, set `VOD_SMOKE_TMP` to an existing host directory that
Docker can access (for example a temporary directory on D: on Windows). Only the
smoke's generated child directory is removed; the supplied parent is retained.

`sh deploy/tests/production-config-smoke.sh` checks the production preflight separately,
including rejection of an upload limit that differs from the frozen 2048 MiB edge limit.
The regular CI `Skeleton build checks` job runs all three checks. The manual synthetic
2,000,000,000-byte rehearsal is **not VPS evidence**; actual VPS measurements and concurrent
upload headroom remain the public-deployment gate in
[#180](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/180).

## Configuration and document guards (#234, #283)

The production configuration smoke uses `docker compose config --variables` to check that
`.env.example` lists each setting once and that Compose interpolates it or reads it directly
(`COMPOSE_PROJECT_NAME`). The `unittest discover` run includes `test_doc_links.py`, which detects
missing files and anchors in relative Markdown links, and missing ADR status lines and index rows.
The pull request template asks authors to update the ADR status and index rows when a slice ships.

## Service identity checks (#106)

These checks prove that each service can do only its own operations
([Service identities and network](../architecture/INFRASTRUCTURE.md#service-identities-and-network)).
`python deploy/tests/service-identity-smoke.py --project <name>` owns a fresh disposable
Compose project and removes it on exit. It migrates a database the pre-#106 way, then runs
`postgres-init` and Flyway and checks ownership, exact grants, idempotent reruns, the refusal
of a configured role that holds another role's membership, the allowed
and denied statements of the owner, backend and worker roles, a password rotation and network membership. With `--running-stack` it inspects an already healthy
full stack instead: JDBC sessions use only application roles, broker connections only
application users, and Nginx reaches the backend but no
internal service. Its negative network probes start at once after their positive controls; each
still waits its full resolver or connect timeout (#285).
`python deploy/tests/rabbitmq-publisher-smoke.py --project <name>` runs the
opt-in `EncodingBrokerPermissionTests` against the scoped broker users, and the storage smokes
keep the #169 checks. `sh deploy/tests/production-config-smoke.sh` and
`deploy/tests/test_production_config_check.py`/`test_service_identities.py` cover the preflight
and Compose wiring without Docker state. CI runs all of them.

## Worker delivery hold on RabbitMQ 4.4 (#191)

`EncodingQueueLongHoldBrokerTests` is opt-in. It starts a test Spring AMQP
listener with AUTO acknowledgement, one consumer and prefetch 1. A gated handler
holds the first delivery for three 61-second intervals. `rabbitmqctl` verifies
the same channel and consumer, one unacknowledged delivery and one ready delivery.
Releasing the gate lets the handler return. The container acknowledges the first
delivery and the broker sends the second on the same channel without redelivery.
The gate models waiting for terminal persistence. Production JDBC retry and
startup recovery require their own integration checks.

Run from the repository root in a dedicated PowerShell session with Docker
Desktop and Maven available. The broker uses the Compose image pin, a loopback
port, and temporary storage. The node-wide 60000 ms timeout applies only to this
test container.

```powershell
$image = [regex]::Match((Get-Content -Raw deploy/docker-compose.yml),
    'docker\.io/library/rabbitmq:4\.4\.\d+-alpine@sha256:[0-9a-f]{64}').Value
if (-not $image) { throw 'RabbitMQ image pin is missing' }
$name = 's5w6-191-hold-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$env:RABBITMQ_DEFAULT_USER = 'hold_test'
$env:RABBITMQ_DEFAULT_PASS = [guid]::NewGuid().ToString('N')
$broker = docker run --rm -d --name $name --label 'com.vodplatform.s5w6.consumer-hold=true' `
    --publish '127.0.0.1::5672' --tmpfs '/var/lib/rabbitmq:rw' `
    --env RABBITMQ_DEFAULT_USER --env RABBITMQ_DEFAULT_PASS `
    --env 'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=-rabbit consumer_timeout 60000' $image
if ($LASTEXITCODE -or $broker -notmatch '^[a-f0-9]{64}$') { throw 'Disposable broker start failed' }
try {
    $deadline = (Get-Date).AddSeconds(90)
    while (-not (docker logs $broker 2>&1 | Select-String -SimpleMatch 'Server startup complete' -Quiet)) {
        if ((Get-Date) -ge $deadline) { throw 'Disposable broker readiness timed out' }
        Start-Sleep -Seconds 2
    }
    $mapping = docker port $broker '5672/tcp'
    if ($mapping -notmatch '^127\.0\.0\.1:(\d+)$') { throw 'Broker port is not loopback-only' }
    $env:ENCODING_TEST_RABBITMQ_LONG_HOLD_PORT = $Matches[1]
    $env:ENCODING_TEST_RABBITMQ_LONG_HOLD_CONTAINER = $broker
    $env:ENCODING_TEST_RABBITMQ_LONG_HOLD_USERNAME = $env:RABBITMQ_DEFAULT_USER
    $env:ENCODING_TEST_RABBITMQ_LONG_HOLD_PASSWORD = $env:RABBITMQ_DEFAULT_PASS
    $env:ENCODING_TEST_RABBITMQ_LONG_HOLD = 'true'
    $env:JAVA_TOOL_OPTIONS = '-Djdk.net.unixdomain.tmpdir=F:/Temp'
    mvn -B -ntp -f worker/pom.xml -pl queue -am '-Dmaven.repo.local=F:/m2/repository' `
        '-Dtest=EncodingQueueLongHoldBrokerTests' '-Dsurefire.failIfNoSpecifiedTests=false' test
    if ($LASTEXITCODE) { throw 'Worker long-hold broker test failed' }
} finally {
    docker rm -f $broker | Out-Null
}
```

Surefire must report one executed test with zero skips, failures or errors for
`EncodingQueueLongHoldBrokerTests`.

## Worker PostgreSQL and object storage (#192)

`WorkerJdbcPostgresTest` and `WorkerObjectStorageSiloTests` are opt-in. Run them
through the evidence launcher from the repository root with Docker Desktop and
Maven available. Use a unique disposable project.

```powershell
$env:Path = 'F:\Docker\DockerDesktop\resources\bin;' + $env:Path
$env:JAVA_TOOL_OPTIONS = '-Djdk.net.unixdomain.tmpdir=F:/Temp'
$project = 's5w6-192-' + [guid]::NewGuid().ToString('N').Substring(0,12)
python deploy/tests/worker-dependency-smoke.py --project $project --maven-repository F:/m2/repository
```

The launcher provisions the scoped identities on disposable PostgreSQL and Silo,
publishes only loopback test ports, requires fresh unskipped Surefire results, and
removes its Compose resources. The tests exercise the worker's JDBC role and
statement deadline, authenticated raw metadata and reads, HLS writes verified
through the backend identity, and scoped access denials. The worker-build job
runs the same launcher.

## Backend PostgreSQL tests (#119)

`mvn -B -ntp verify` in `backend/` needs Docker. Every Spring context test in `backend/common`
implements `PostgresTestDatabase` (`src/test/java/com/vodplatform/common/support/`), so its context
runs on one PostgreSQL 16 Testcontainers database that the whole test JVM shares:

- The image is the digest the CI schema-migration service pins (`deploy/tests/test_migration_guards.py`
  keeps them equal), initialised with the ICU `vi` collation like Compose and CI.
- Flyway applies the committed migrations (V1 onward, with naming validation) when each context
  starts, and Hibernate only validates the entity mappings (`ddl-auto=validate`).
  `PostgresMigrationTests` checks both. Flyway is a test-scope dependency only; at runtime the
  Flyway container still owns the schema. `flyway.version` in `backend/pom.xml` pins the Compose
  migrator's version instead of Boot's managed one, and `deploy/tests/test_migration_guards.py` keeps
  the migrator, CI, the migration smokes and these tests on that one version (#285).
- The container's `@ServiceConnection` details replace `spring.datasource.*` and `spring.flyway.*`,
  so an exported `SPRING_DATASOURCE_URL` cannot point a test at a developer database
  (`PostgresTestDatabaseIsolationTests`). `PostgresTestDatabaseCoverageTests` fails when a
  `@SpringBootTest` class does not implement the interface directly. A subclass declares it again,
  because JUnit reads the skip condition only from directly implemented interfaces.
- The contexts share one database: a test removes the rows it commits (or rolls back with
  `@Transactional`) and uses the `ROLE_USER`/`ROLE_ADMIN` rows seeded by V2 and V3.
- PostgreSQL-only behaviour now runs in the JVM: the `ux_users_email_identity` 409 for a
  case-variant registration racing an uncommitted account (`EmailIdentityPostgresTests`, ADR-008),
  and the upload in-flight index, lock wait and ambiguous-commit suites (`UploadPostgresTests`,
  `UploadEndpointPostgresTests`).

On a machine without Docker, `mvn -B -ntp verify -DskipPostgresTests` reports these tests as
skipped. CI never sets the property, and the `Backend Maven build and test` job requires executed
reports, with no skipped test, for the PostgreSQL-specific suites.

The `@DataJpaTest` slices in `auth`, `catalog` and `encoding` still run on H2 with entity-generated
schemas; those modules cannot see the migrations. Their PostgreSQL suites run against an already
migrated database instead: `CreationOrderPostgresTest` (catalog creation order, lock waits and
deadlock retries) with `CATALOG_TEST_POSTGRES_URL` (credentials in the URL), and
`VideoAssetPostgresTest` with `ENCODING_TEST_POSTGRES_URL`, `_USER` and `_PASSWORD` (the exact
loopback database `vod_upload_test`). The `Flyway schema migration` CI job runs both against its
migrated service, with `ENCODING_TEST_POSTGRES_REQUIRED=true`, and requires their executed reports.
Without those variables both suites are skipped.

## Image builds and Maven downloads (#133)

The backend and worker images compile from sources, never from host build output: each `.dockerignore`
keeps host `target/` output, IDE files and logs out of the context (other untracked files in `backend/`
or `worker/` still enter a local build), and
`python deploy/tests/maven-build-context-smoke.py` (Docker required) checks that in the
`Skeleton build checks` job. Each Dockerfile resolves dependencies from the POMs in its own layer, so
a source-only change reuses that layer and downloads nothing; a BuildKit cache mount shortens a local
rebuild after a POM change. `.mvn/maven.config` in `backend/` and `worker/` raises the Maven resolver's
retry budget for Maven Central 429 and 503 answers from 3 to 8 retries, a linear 5 to 40 second
backoff unless Central sends `Retry-After`; it applies to developer builds, CI jobs and image builds.
Every CI job that runs Maven keeps its own `~/.m2/repository` cache, keyed by the job and the POMs,
and restores the job's previous repository after a POM change.

A fresh CI runner starts with empty BuildKit cache mounts, so the `Skeleton build checks` job also
carries the backend and worker image repositories between runs (#323). It restores the copies that an
earlier run saved with `actions/cache`, keyed by the Dockerfiles, `.mvn/` and the POMs.
`python3 deploy/tests/maven-image-cache.py seed` copies them into the Dockerfiles' go-offline cache
mounts before the image builds. When the key is new, `export` copies the mounts back out afterwards,
reports how many artifact files the builds added, and the job saves the copies. A pull request run
saves only into its own cache scope. Artifacts the
POMs no longer use stay in the carried copies. The Dockerfiles do not depend on any of this: a local
build without a saved copy resolves from Maven Central.

## Media sandbox (#302, P08)

[ADR-016 D8](../architecture/adr/ADR-016.md#d8-the-media-sandbox-interface) uses one worker slot. The
base stack leaves the sandbox off. Add `-f deploy/docker-compose.sandbox.yml` after the base Compose file
to opt in. Build the project's worker **before** starting the sandbox. Its local image tag is
`${COMPOSE_PROJECT_NAME}-worker`. Keep both services on the same image and stop the old supervisor before
recreating it. Keep one replica of each. The worker holds the exchange while the sandbox restarts.
Stopping both discards the tmpfs. There is no durable image job or redispatch in P08.

The shared `MEDIA_SANDBOX_DIR` defaults to `/media-sandbox`. Use a dedicated path separate from `/tmp`.
`MEDIA_SANDBOX_EXCHANGE_MB` defaults to 256 MiB. Docker retains named volume options, so test another size
with a fresh project. The worker checks the tmpfs type and size. The supervisor runs as uid 10002, gid 10001
on a sticky mount owned by uid 10001. The all-zero UUID denotes its locked generation file. All other UUIDs
identify jobs. An empty request or status reserves the destination exclusively until the final rename.
Only a nonempty message is published. Linux O_RDWR and positional reads prevent a substituted FIFO from blocking collection.
Cleanup never traverses a planted directory. Nonempty ones remain under a random all-zero UUID control name
on the same bounded tmpfs until both containers unmount it.
The worker reserves a 36-byte fence (uid 10001, mode 0640) before publishing each request. It overwrites the same page
through the open handle on timeout, even when the tmpfs has no free blocks or inodes. Normal settlement
removes the marker last. After a worker crash, an unfinished marker conservatively requires a new supervisor
generation even if a terminal result has since appeared. A fence lowers worker health and blocks only
sandbox dispatch. Keep the worker running and restart the sandbox. The worker waits for a new generation
and terminal results before admitting more sandbox jobs. Before launching the decoder the supervisor
takes a shared lock on the pending marker. It retains that lock past a late terminal until the worker
retires the marker and another dispatch starts, or the supervisor exits. The marker inode distinguishes
successive uses of the same job UUID. A changed generation string alone cannot release this lock.
The worker requires a successful exclusive lock probe before cleaning a fenced job.

Docker init reaps orphaned descendants. The supervisor waits for the leader and drains its process group
before deciding the terminal result. A cancel visible at the final check takes precedence over timeout.
Failure to confirm group exit stops the supervisor without publishing. This rule covers the setsid group.
D8 still treats all exchange contents as untrusted.

Run on Linux with cgroup v2 and a local Docker engine, from the repository root.

```sh
mvn -B -ntp -f worker/pom.xml verify
python3 deploy/tests/test_worker_hardening.py
docker build -t vod-p08-worker worker
python3 deploy/tests/media-sandbox-smoke.py vod-p08-worker
```

The smoke creates its own Compose project, exercises cgroup rejection (including a deliberate OOM in a
disposable copy), fills only the capped exchange, and uses the worker test classes from the Maven build.
It stops a real FFmpeg process for cancellation and crash recovery, then reconstructs the second crash state.
A disposable Compose copy substitutes a test executable that leaves a child in the group. Separate worker
JVMs exercise a late status and forged generation after inode and block exhaustion while that supervisor
is stopped by SIGSTOP. Only a real sandbox restart allows recovery. The same copy covers leader exit,
cancel, deadline and both events pending together. The normal service and worker image keep the D25 executable.
`CHECK_FRAME` converts a fixed-size RGB test card to BMP to exercise both sides without a public API, storage
writes or image ingestion. The 0.5 CPU, 512 MiB, 64 PID limits need A1 qualification in #137. Image operations,
their fenced SANDBOX_JOB ledger integration and static WebP checks belong to #303.

## Worker media tests (#123)

Test media is generated at test time; no media file is committed. `worker/test-support`
generates each `MediaFixture` with FFmpeg's lavfi sources into the test's temporary directory:

| Fixtures | Stands for |
| --- | --- |
| `h264-aac.mp4` (High), `vp9-opus.webm`, `h264-high10-flac.mkv`, `portrait-h264-aac.mp4`, `silent-h264.mp4`, `hevc-main10-hdr-ac3.mkv` | The valid corpus: 13 s, 640x360 (360x640 portrait), PQ/BT.2020 tags on the HDR source |
| `rotated-90.mp4`, `rotated-minus-90.mkv`, `rotated-180.mp4`, `rotate-tag-90.mkv` | Valid rotated copies of `h264-aac.mp4` (#194): a Display Matrix of 90, -90 or 180 degrees (counterclockwise), or only the legacy `ROTATE` tag that the Matroska muxer writes (clockwise, so `90` probes as 270; #195) |
| `ebml-under-mp4-key.mp4`, `text-under-mp4-key.mp4`, `hls-playlist-under-mp4-key.mp4`, `ffconcat-under-mkv-key.mkv` | Content that does not match its key; the forced demuxer refuses it |
| `truncated-moov-at-end.mp4`, `truncated-faststart.mp4` | Truncation: the first never probes, the second probes but encodes short |
| `audio-only.mp4`, `cover-art-only.mp4`, `video-with-cover-art.mp4`, `mpeg2-video.mkv`, `mp2-audio.mkv`, `rotated-45.mp4`, `nine-streams.mkv`/`.mp4`, `over-cap-2560x1440.mp4` | Well-formed files ADR-010 D26 rejects (no video, PNG cover art, a video or audio decoder outside the allowlist, a rotation that is not a right angle, caps) |

`FakeMediaTool` in the same module stands in for a media binary in process tests: it runs on the
test JVM's own `java` for the cross-platform runner tests, or as a POSIX shell script for tests
that need one executable path such as `FFPROBE_PATH`. Its spawning modes start a child and record
both PIDs, so a test can prove that no process is left behind: the child shares the tool's output
pipes, and in the exiting modes the tool exits and leaves the child running, with or without its pipes.

The default `mvn -B -ntp verify` in `worker/` excludes the `ffmpeg` JUnit tag and runs the
unit tests of the playlist reader and the ADR-010 D27 output checks, and those of the probe module:
the bounded process runner against `FakeMediaTool` (deadline and interrupt kill of the tool and its
child, a child that outlives the tool, closed stdin, the PATH/LANG/HOME environment, concurrent
bounded draining), the D26 parsing rules on FFprobe JSON, the settings and the command. The runner
lists the tool's descendants every 100 ms while it runs, so it can kill one that outlives the tool;
the detached-child test runs on POSIX systems only, because a Windows child inherits the tool's pipes.
`sh deploy/tests/worker-ffmpeg-tests.sh`
(Linux, or Git Bash with Docker Desktop) builds the worker image's `ffmpeg-test` stage, runs
`mvn -Pffmpeg-tests test` inside it so the tests use the runtime image's own ffmpeg/ffprobe, and then
requires every `*FfmpegTests` class to have run with no skipped test. Name new FFmpeg-tagged
classes `*FfmpegTests` so this evidence check covers them. The CI `Worker Maven build and test` job
runs the script, and `python deploy/tests/committed-media-check.py`, which rejects tracked files
that are media by name (any case) or by content signature.

What the tests pin for FFmpeg 7.1.5 (the ADR-010 D25 binary):
- The D27 reference encode passes the output checks on the whole valid corpus: exit 0 under
  `-xerror`, 6/6/1 s segments and an EXTINF sum within 1 s of the probed duration. This is the
  evidence ADR-010 D27 asks for before Issue 5.5; Issue 5.5's command builder replaces the reference.
- The truncated faststart file exits non-zero but still leaves a VOD playlist ending in
  `#EXT-X-ENDLIST`; the duration check rejects it as well.
- Output `-color_primaries`/`-color_trc` options alone leave PQ/BT.2020 tags on the 8-bit output;
  the reference retags BT.709 with the `setparams` filter. Issue 5.5 needs this.
- `-max_streams 8` makes FFprobe fail on a nine-track MP4 but drop the ninth Matroska track and exit 0.
  Issue 5.4 (decided in #194) still passes `WORKER_MAX_STREAMS` and treats the demuxer's own report as
  the cap violation: an FFprobe log line containing `exceeds max_streams` (mov: "Number of streams
  exceeds max_streams parameter", matroska: "Number of tracks exceeds max_streams") fails the probe as
  `MEDIA_LIMIT_EXCEEDED`, also after exit 0. Every log line is inspected while it is drained, so a
  flood of other errors cannot hide it. `FfprobeServiceFfmpegTests` proves it on both nine-stream files.
- The D26 decoder names: where a codec has several decoders FFmpeg opens the first registered one,
  so SubRip uses `srt`, ASS `ssa`, MP3 `mp3float` and AV1 `libdav1d`. `DecoderAllowlistFfmpegTests`
  probes an encoded sample of each of the 24 families with the production FFprobe command, and again
  without that family's entry, which must fail with "Codec (name) not on whitelist".
- FFprobe opens a decoder for every stream, cover art included: the PNG cover art of
  `video-with-cover-art.mp4` fails `-codec_whitelist` ("Codec (png) not on whitelist"), so a file with
  embedded cover art fails the strict probe on its own. The D9 inventory now sends the real video
  through the selected-copy path and drops the cover. See [stream selection evidence](STREAM-SELECTION.md).

The probe module's FFmpeg-tagged `FfprobeServiceFfmpegTests` runs the FFprobe service over this corpus:
valid families and rotations, key/content mismatch in both directions, moov-at-end truncation,
disguised playlists, audio-only, cover-art-only, cover art beside a real video, decoders outside the
allowlist, a 45-degree rotation, the size, duration and stream caps, and a deadline and an interrupt
that kill the `FakeMediaTool` shell fake and its child.

## arm64 worker job and encode measurement (#124)

The non-required `arm64 worker` workflow builds the images natively on `ubuntu-24.04-arm`. It runs the
FFmpeg-tagged tests above, `jvm-limits-smoke.py` under the production overlay, and the Silo storage smoke.
It then runs `worker-encode-measurement.py`, which measures FFprobe and the D27 reference encode in the worker
image at the production worker limits. [WORKER-ENCODE-MEASUREMENT.md](WORKER-ENCODE-MEASUREMENT.md) describes
both scripts and holds the record the arm64 run fills in. `python -m unittest discover -s deploy/tests -p 'test_*.py'`
covers their parsing, fits and safety checks without Docker. The measurement keeps its copy of the reference
command equal to `ReferenceHlsEncodeFfmpegTests.referenceArguments`.

## Purpose

- prove the upload -> transcode -> playback flow
- map tests back to requirements and architecture
- document manual checks that are not automated yet
- support local and VPS demo readiness

## Chrome upload-to-playback smoke

Issue #125 uses the real backend, Nginx, PostgreSQL, worker and installed Google Chrome.
From the repository root, install the pinned frontend dependencies and start the test:

```sh
npm --prefix frontend ci
python deploy/tests/chrome-playback-smoke.py
```

On Windows, start Docker Desktop first. Use a writable temporary directory on a drive with sufficient free space.
The driver selects a loopback port, a private proxy subnet, and a unique project name for every run.
Use the driver to supply the fixture environment and private output directory to `test:e2e:chrome`.
The driver removes its Compose resources, image tags and browser directory. The `test:e2e` command runs
the Chromium/Firefox fixtures.

The browser checks codec support before signing in and verifies decoded audio during playback. Chrome adds
transport latency to keep segments available after JWT expiry and delays progress response delivery during
the recovery window. The test checks that one refresh supplies the bearer for both retries, plays through
the recovered segment's playlist interval, and reloads with a new credential issued by cookie bootstrap.
Set `VOD_CHROME_TEST_CPU_RATE=4` to slow Chrome scheduling.
Setup uses a 32 MiB upload limit and a 360-second READY deadline.

**Chrome playback smoke** runs on pull requests and pushes to `main`, and can also run manually via
`workflow_dispatch`. Its job, `chrome-playback`, is a required check on `main`: the owner decided this on
[#255](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/255) after five consecutive passing
pull-request runs (median job time about six minutes). A run that fails at the late-response gate because
runner scheduling slipped (see below) may be re-run; link the failed run on the pull request.
The workflow installs Google Chrome and requires no application credentials. Its output is limited to
named checkpoints and allowlisted browser observations. The CI Newman wrapper prints static collection
item and assertion names on failure and removes its temporary report before returning.

The smoke requires the new bearer to be in use before the late progress 401. The gate fails if runner
scheduling prevents that ordering from being observed. Unit tests cover two callers joining an in-flight
refresh. Reload checks use of the distinct bearer from bootstrap and leave the refresh POST's cookie,
bearer and body shape implicit. Session tests cover token storage. A second cancellation during local teardown
can interrupt cleanup. A forced kill can leave Newman's temporary raw report on the disposable CI runner
until the runner is discarded.

## Catalog edit versions (#288)

Run the [V34–V35 upgrade and recovery checks](../deployment/README.md#catalog-versions-and-private-drafts-v34v35) on isolated data.
Use the same PostgreSQL 16 fixtures for the V33 baseline and upgraded build. Record the commit, application build, fixture
size, locks and both transactions' read and commit order. Keep measured request and query counts separate for
1, 100, 101 and over 200 rows. Never record request bodies or session credentials.

- Run backend `mvn verify` with Docker and the [OpenAPI contract](../architecture/API-CONTRACT.yaml). Race two
  connections using the same base for each editable entity, edit versus archive, both complete orders, and a
  transfer versus reorder. Test A → B → A, a missing reference, rename with unchanged title version, page
  membership changes, no-ops, rollback, unrelated edits and automatic withdrawal. Check every affected counter,
  link, search row and Home event. Verify first empty pin consumption separately from subsequent no-ops.
- Run frontend unit and browser checks for a failed read after conflict, manual reapplication, a second
  conflict, member changes, account isolation, late responses, keyboard focus and Vietnamese input. Compare
  the approved Studio layouts at 320, 390, 768, 1024 and 1440 px, zoom 200% and forced colors. A matching value
  written by somebody else must leave an uncertain result unresolved.
- For [private drafts](../architecture/adr/ADR-013.md#d19-private-editor-drafts), race two initial writes,
  a delayed PUT after discard and a delayed DELETE after a newer edit. Verify the version survives discard
  and a no-op preserves the timestamp. Reject a mismatched parent, unknown fields and oversized JSON.
  Check no-store, owner isolation, 401/403/503, cancellation on logout or demotion and zero changes to
  catalog, QA, activation, search or Home. Repeat with two tabs and two devices, delayed acknowledgements,
  offline input, reload, restore and separate failures of Save and cleanup. Verify draft conflicts stay
  distinct from catalog and editorial conflicts. Check the [service roles](../architecture/SECURITY.md#private-editor-drafts)
  before and after owner rotation with `deploy/tests/service-identity-smoke.py`.
- Use a fresh dedicated Compose project for `python deploy/tests/catalog-runtime-smoke.py --project <project>
  --base-url <loopback-origin>` before seeding any titles, genres or people. Run the
  [Postman collections](postman/README.md) through the safe Newman wrapper. Test publication through the real
  worker and [Chrome smoke](SERIES.md#verification). The 9B upload target revision is independent of edit versions.

### PostgreSQL comparison for #288

The pre-change run used commit `65e3ce0ca8eaca46f309530a21d9f200a6afcd60` with V33 and two PostgreSQL 16.15
sessions. Both editors read the same state. Session A held the target lock until PostgreSQL reported session B
waiting on A through `pg_blocking_pids`. A committed first. Each pair used its original input.

| Operation | V33 observation | Regression check |
| --- | --- | --- |
| Two replacements of one title, franchise, episode, genre or person | 200 then 200 | The second edit sees a stale version even if the values match again |
| Archive then a stale title edit | 204 then 200 | The stale edit cannot restore the title |
| Genre rename then submit the old label | 200 then 200, old genre recreated | Assignment retains its UUID and a missing UUID requires reselection |
| Two orders of the same children, both parent types | 204 then 204 | The second order fails its parent version check |
| Reorder then a stale position | 204 then 409 | Both affected parents are checked on transfer |
| Unlink between page reads | Mixed membership across pages | Follow-up reads supply the first page's order version |
| Concurrent collection or Home updates | 200 then 409 | Keep this existing protection and test true no-ops separately |

See `CatalogRevisionIntegrationTests`, `CreationOrderPostgresTest`, `AdminEditorialIntegrationTests`,
`EditorDraftIntegrationTests` and `catalogAdminApi.test.ts`. On isolated V33 and V35 databases the same synthetic
series and franchise produced these counts. Each list requests 100 rows at a time. The statement counter is
Hibernate's prepared statement count for both ordered lists combined. The detail column covers a series read
without an assigned franchise. These counts exclude authentication, picker queries and the private draft API.
Opening a draft-enabled editor adds a separate GET for its slot.

| Members per list | HTTP pages per list | V33 statements | V35 statements | Detail statements on each build |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 8 | 8 | 4 |
| 100 | 1 | 10 | 10 | 4 |
| 101 | 2 | 18 | 18 | 4 |
| 201 | 3 | 28 | 28 | 4 |

## Development catalogue fixture

Use Python 3.10+ and a local development Compose stack. Register a local account through the app first. Pass the Compose project name shown by `docker compose ls`. The default is `vod-platform`. Use the configured loopback HTTP origin in place of `http://localhost` if needed. The client connects to IPv4 even for `localhost` and sends the configured origin verbatim for the login allowlist.

```bash
python deploy/catalog_fixture.py make-admin --project vod-platform --email admin@example.test
python deploy/catalog_fixture.py seed --base-url http://localhost --email admin@example.test
python deploy/catalog_fixture.py seed --base-url http://localhost --email admin@example.test --count 500
```

The wrapper runs the documented [First Administrator procedure](../deployment/README.md#first-administrator) on the local Compose Postgres container. The seed signs in with a password prompt and uses the admin API for every catalogue write. The four curated titles are the first four of the 500-title set. Under ADR-019, new fixtures are published TV seasons with one private DRAFT episode each. The seed uses Vietnamese, Japanese and romaji names across the display title and aliases. Existing fixture movies from before P17 keep their type and episode. Record the fixture version when reporting timings. Earlier movie-only measurements use a different workload. Slugs start with `vod-fixture-`. Reruns keep existing titles and aliases, add any missing fixture aliases, and stop on a conflicting title slug. The fixture includes metadata and episodes. There are no media uploads.

From V34 the seed reads existing genre IDs and creates missing fixture genres separately. It never sends genre
names as title assignments. An interrupted empty season can be completed only after reading a still-empty
episode list and sending that list's `orderVersion` as `expectedOrderVersion`. A changed list or conflicting
genre stops the run. Verify that a second run creates no titles, episodes or genres, rewrites no complete aliases
and leaves versions unchanged.

For timings, start a fresh local project named `vod-sr4-*`. Prepare an environment file outside the checkout using [the local stack configuration](../../README.md#run-the-local-stack), with independent disposable secrets and these example settings. Pick an unused port and proxy subnet.

```dotenv
NGINX_HTTP_PORT=127.0.0.1:18087
APP_BASE_URL=http://localhost:18087
CORS_ALLOWED_ORIGINS=http://localhost:18087
VOD_PROXY_SUBNET=10.97.214.0/29
VOD_PROXY_NGINX_IP=10.97.214.2
VOD_PROXY_BACKEND_IP=10.97.214.3
```

In the commands below, replace `/path/to/sr4.env` with that file's path. After bringing up Nginx, register two separate disposable accounts through the app, then promote the seed account.

```bash
docker compose --env-file /path/to/sr4.env -p vod-sr4-demo -f deploy/docker-compose.yml up -d --build --wait nginx
python deploy/catalog_fixture.py make-admin --project vod-sr4-demo --email admin@example.test
python deploy/catalog_fixture.py seed --base-url http://localhost:18087 --email admin@example.test --count 500
python deploy/catalog_fixture.py measure --project vod-sr4-demo --base-url http://localhost:18087 --email viewer@example.test > sr4-timings.jsonl
```

The last command restarts only this project's backend once per cold sample and leaves PostgreSQL up. The JSONL
output records each elapsed time by endpoint, mode, trial and UTC start time, followed by summaries. Keep it with the
machine and commit details. The default 10 cold samples per endpoint report p50 and the observed maximum. Use at least
20 cold samples to report p95 and at least 100 for p99. To run only list and search with 30 restarts each, add
`--endpoint list --endpoint search --cold-samples 30` to the measure command.

See [the SR-4 record](SPRINT-7-SEED-TIMINGS.md) for the workload, cold/warm definitions and measured margins.
See [the cold-start follow-up](CATALOG-COLD-START.md) for the capped restart study and Dockerfile verification.

## Boundary

Do not put requirements or architecture source-of-truth here. Link back to `docs/requirements/` and
`docs/architecture/` when needed.
