# Infrastructure Architecture

Status: Frozen for MVP implementation

## Deployment Model

The MVP uses Docker Compose for both local development and the Oracle Cloud Free Tier VPS demo. Kubernetes is out of scope.

Nginx is the only public edge in both local Compose and VPS runtime.

## Runtime Components

| Component | Runtime | Purpose | Public? |
|---|---|---|---|
| `nginx` | Nginx | Frontend static serving, API proxy, HLS proxy, HTTPS on VPS | Yes |
| `frontend` | React build artifact | Browser UI built by Vite and served by Nginx | No direct container exposure |
| `backend` | Java 21 Spring Boot | Core API, auth, upload, HLS proxy, progress, admin APIs | Internal behind Nginx |
| `worker` | Java 21 Spring Boot with FFmpeg/FFprobe from Debian trixie packages ([ADR-010 D25](adr/ADR-010.md#sprint-5-worker-media-decisions-d25-d28)) | Video processing | Internal only |
| `postgres` | PostgreSQL | Source-of-truth database | Internal only |
| `rabbitmq` | RabbitMQ 4.4 (Docker official alpine image, digest pinned; see Broker runtime image) | Encoding job queue | Internal only |
| `minio` | PGSTY Silo (MinIO-compatible, digest pinned) | Private object storage | Internal only; console disabled |
| `media-sandbox` (opt-in, [ADR-016 D8](adr/ADR-016.md#d8-the-media-sandbox-interface)) | The worker image with the sandbox command | Isolated media jobs with no network, IPC or credentials. P13 adds admin image operations | No network at all |

## Public Routing

Nginx routes public browser traffic:

| Public Path | Upstream |
|---|---|
| `/` | frontend static build |
| `/api/v1/*` | backend |
| `/hls/*` | backend HLS proxy |
| `/actuator/health` | backend health endpoint, exposed only if deployment needs it |

`/hls/*` through Nginx to the backend HLS proxy is the only MVP browser playback path; MinIO is never public.

## Local Network

Compose service names are stable DNS names:

- `nginx`
- `backend`
- `worker`
- `postgres`
- `rabbitmq`
- `minio`

Application configuration must use service names instead of hardcoded IP addresses.

Compose defines three bridge networks (#94/#106). `vod_edge` carries only `nginx` and `frontend`.
`vod_proxy` carries only `nginx` and `backend`; it is IPv4-only and not internal, preserving backend
egress. `vod_internal` is `internal: true` and carries the data stores, worker, one-shot init/Flyway
jobs and backend. The frontend cannot resolve or reach the backend; Nginx cannot resolve or reach
internal services or the worker. A service attached only to the internal network has no egress or
published port. See [Service identities and network](#service-identities-and-network).

The proxy IPAM defaults are `VOD_PROXY_SUBNET=10.94.250.0/29`,
`VOD_PROXY_NGINX_IP=10.94.250.2` and `VOD_PROXY_BACKEND_IP=10.94.250.3`. Change all three together
to an unused subnet with distinct usable addresses, excluding network, gateway (normally `.1`) and
broadcast. Both addresses are static: the backend starts first and must not allocate Nginx's
trusted address; recreating backend also preserves Nginx's resolved upstream address. This does
not close the broader Nginx DNS/recovery issue #57. Disposable backend/Nginx smoke projects choose
their own random /29 in `10.94.0.0/16`, excluding the deployment default, with bounded retries on
Docker pool overlap. See the [proxy network runbook](../deployment/README.md#proxy-network-configuration).

## Port Baseline

| Service | Internal Port | Public Local Port | VPS Exposure |
|---|---:|---|---|
| Nginx HTTP | 80 | `localhost:80` | 80 |
| Nginx HTTPS | 443 | not required locally | 443 |
| Backend | 8080 | none | none |
| PostgreSQL | 5432 | none | none |
| RabbitMQ | 5672 | none | none |
| RabbitMQ management | 15672 | none by default | none |
| Silo S3 API (`minio`) | 9000 | none | none |

Development-only direct port exposure may be added in a local override file, not in the MVP base Compose file. Such an override must also attach the service to a non-internal network, because the internal data network cannot publish ports; the disposable test overlays add their own network for this.

## Persistent Volumes

Required named volumes:

- `postgres_data`
- `rabbitmq_data`
- `minio_data`
- `worker_temp` (Issue 5.8)

Redis is absent from both Compose stacks (#234). Playback progress is committed directly to PostgreSQL, and search uses PostgreSQL only. See [ADR-011 D9](adr/ADR-011.md#playback-progress-d9-d14) for the conditions for reintroducing a cache and the [upgrade note](../deployment/README.md#redis-removal-upgrade-234) for legacy volumes.

In the base stack, `worker_temp` is the worker's only configured writable volume under its read-only root (Issue 5.8). Compose mounts this named, disk-backed volume (never tmpfs) on `/tmp`, so it holds `WORKER_TEMP_DIR` (`/tmp/vod-worker`, owned by the worker's uid 10001) and the JVM's `java.io.tmpdir` (`/tmp`, where embedded Tomcat keeps its base directory). A new volume copies the image's `/tmp` on first use. Keeping `WORKER_TEMP_DIR` below `/tmp` is an operator requirement. Most other paths are on the read-only root, where the worker refuses to start, but Docker keeps its implicit writable `/dev/shm` tmpfs even with `read_only: true`, and the worker does not reject a path there; that path would put job files in memory instead of on disk. `worker-stack-smoke.py` asserts the deployed value is below `/tmp`. The volume shares the Docker data root's filesystem, so the disk ledger and D27 watchdog measure the real free space, and the reserve also protects the co-located PostgreSQL and Silo data. The volume needs no backup: it holds only owned `job-*` working copies, which the startup sweep removes, plus JVM scratch files. Backend `TEMP_UPLOAD_DIR` is separate and stays in the backend container layer.

The four required volumes and the backend upload spool share one capacity domain, the Docker data root. Under [ADR-016](adr/ADR-016.md) D1-D7 (#190), the
backend and the worker reserve disk in a PostgreSQL ledger before they write (upload spool and raw PUT, worker download,
encode and HLS upload), against the live free space minus `DISK_HEADROOM_MB` and the growth other
holders still owe; the D27 watchdog stays as the last line of defence. #137 checks that the Docker root and these
volumes are one device.

### Optional sandbox exchange

The sandbox overlay adds `media_sandbox`, a fixed-size tmpfs shared by the worker and the sandbox.
This memory-backed volume is outside the disk ledger. The two services exchange one job at a time
using files named `{jobId}.{name}` directly in the volume root. See
[ADR-016 D8](adr/ADR-016.md#d8-the-media-sandbox-interface).

## MinIO Buckets

PGSTY Silo provides this contract under the existing `minio` service name; see the [ADR-004 addendum](adr/ADR-004.md#runtime-addendum). Server and initialization share one verified digest. `MINIO_BROWSER: "off"` disables the console in local and production stacks; no storage port is published. The server curl `/minio/health/live` probe is unchanged; application credentials now use the [scoped mapping and positive timeouts](#storage-identities-and-policies) below, with an authenticated backend storage readiness probe. [Backup/restore and a temporary local console](../deployment/README.md#object-storage-backup-and-restore) are documented separately.

| Bucket | Purpose | Access |
|---|---|---|
| `vod-raw` | Original uploaded files | Private |
| `vod-hls` | HLS playlists and `.ts` segments | Private, read by backend HLS proxy |
| `vod-thumbnails` | Title artwork and attempt frames | Private, viewer read only in PR1 |

Key layout: raw `{movieId}/{videoAssetId}.{ext}`; HLS `video-assets/{videoAssetId}/attempt-{n}/master.m3u8` and `.../segments/*.ts`. Backend derives the private attempt prefix from the READY asset's stored master key; public HLS paths are unchanged. In media keys, `{videoAssetId}` is the lowercase canonical UUID text, `{n}` is `encoding_jobs.attempt` in decimal without padding, and an attempt prefix is `video-assets/{videoAssetId}/attempt-{n}/`, including the final `/`. `master.m3u8` is a single VOD media playlist with MPEG-TS segments (ADR-010 D27). Retention/compensation follows [ADR-010](adr/ADR-010.md#hls-objects-and-cleanup-d22-d23); manual purge/orphan audit follows the [runbook](../deployment/README.md#media-purge-and-orphan-audit). Buckets remain private.

## Environment Configuration

All runtime configuration comes from environment variables. `.env.example` is the safe template for the Compose `--env-file` and must not contain real secrets. It lists only variables that a Compose file interpolates or that Compose itself reads (`COMPOSE_PROJECT_NAME`). The production configuration smoke enforces this (#234).

Required configuration groups:

- `APP_*` and public URL
- `SERVER_PORT`
- `SPRING_*`
- `JWT_*`
- `POSTGRES_*`
- `RABBITMQ_*`
- `MINIO_*`
- upload size, MIME allowlist and `TEMP_UPLOAD_DIR`
- `FFMPEG_PATH`, `FFPROBE_PATH`, `WORKER_TEMP_DIR`, `WORKER_CONCURRENCY`, `WORKER_PREFETCH`, `HLS_SEGMENT_SECONDS`, `HLS_TARGET_HEIGHT`, `HLS_VIDEO_MAXRATE_KBPS` and `WORKER_FFMPEG_THREADS`
- the worker media safeguards `WORKER_FFPROBE_TIMEOUT_SECONDS`, `WORKER_FFMPEG_TIMEOUT_*`, `WORKER_MAX_*`, `WORKER_OUTPUT_BUDGET_KBPS` and `WORKER_DISK_WAIT_SECONDS`, plus `DISK_HEADROOM_MB` for both backend and worker
- `NGINX_HTTP_PORT` and `NGINX_HTTPS_PORT`; the HTTPS work (#250) adds its domain and certificate variables when a Compose file reads them
- production JVM options: optional `BACKEND_JAVA_TOOL_OPTIONS` and `WORKER_JAVA_TOOL_OPTIONS` overrides of the overlay's `JAVA_TOOL_OPTIONS` defaults (#124; see the [deployment preflight](../deployment/README.md#production-credential-preflight))

Frontend public runtime values should point at Nginx paths:

- API base: `/api/v1`
- HLS base: `/hls`

### Storage identities and policies

Issue #169 implements the [ADR-004 SDK choice](adr/ADR-004.md#runtime-addendum). `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` in the host environment remain root credentials for the server, bootstrap and explicit operator maintenance inside a one-off internal `minio-init` container (the production gate validates them without contacting storage). Applications never receive them. `MINIO_BACKEND_ACCESS_KEY`/`MINIO_BACKEND_SECRET_KEY` and `MINIO_WORKER_ACCESS_KEY`/`MINIO_WORKER_SECRET_KEY` are independent dedicated identities; Compose maps each pair to the corresponding application's existing `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` variables. Production requires all six values, rejects published defaults and reused identities/secrets, validates access keys of at least three characters with no `=`, `,` or edge whitespace, and secrets of at least eight characters. Keep dedicated users free of additional policies/groups.

`deploy/minio-init.sh` creates/secures the three buckets, overwrites and re-enables the configured users, updates their `vod-backend`/`vod-worker` policies and attaches each policy idempotently. It passes credentials to `mc` through stdin and suppresses tool output; failures name only the provisioning step. It does not remove old identities or reconcile extra memberships. Existing initialized volumes are retained; supply the new independent application credentials and rerun init before starting apps. Follow [rotation/revocation](../deployment/README.md#storage-identity-rotation-and-revocation), including removal of retired users and post-restore IAM reconciliation. Never remove a volume to adopt these accounts.

Resource notation below uses the configured bucket names; default raw/HLS buckets are `vod-raw`/`vod-hls`:

| Identity | Actions | Resources |
|---|---|---|
| Backend raw writer/compensation | `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload` | `arn:aws:s3:::<raw>/*` |
| Backend HLS reader | `s3:GetObject` | `arn:aws:s3:::<hls>/video-assets/*/attempt-*/*` |
| Backend image reader | `s3:GetObject` | Individual kind and filename patterns in [image storage](#image-storage) |
| Worker raw reader | `s3:GetObject` | `arn:aws:s3:::<raw>/*` |
| Worker attempt writer/cleanup | `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload` | `arn:aws:s3:::<hls>/video-assets/*/attempt-*/*` |
| Both identities (explicit Deny) | `admin:CreateServiceAccount`, `admin:ChangeMyPassword` | Self-service operations, denied without a resource restriction |

Only object ARNs are needed for these operations; no bare bucket ARN is present. No ListBucket, GetBucketLocation, bucket creation, anonymous policy, general IAM administration, thumbnail writes, backend raw GET, backend HLS write/delete, or worker raw write/delete is granted. The self-service service-account/password actions require the explicit Deny above because Silo otherwise permits them for the caller's own identity. Silo cannot block a regular user's STS AssumeRole through policy; incident revocation must remove the parent user, as the [runbook](../deployment/README.md#incident-response-and-retired-users) describes. The fixed SDK region `us-east-1` avoids bucket-region discovery permissions; path-style access uses `MINIO_ENDPOINT` (default `http://minio:9000`). These policies scope worker output to attempt-shaped paths, not per-job ownership; trusted DB keys and application access checks remain required.

Without listing, worker exact-attempt cleanup is supported by Silo's DeleteObject extension `x-minio-force-delete: true` on `video-assets/{id}/attempt-{n}/`. The trailing `/` is required: deleting `attempt-1/` must retain sibling `attempt-10/`; broader prefixes such as `video-assets/` are denied. This is a Silo extension, not portable AWS S3 behavior. A future AWS S3 adapter would need an explicitly approved prefix-conditioned `s3:ListBucket` permission and list/delete implementation. Issue 5.7 implements this mechanism through a dedicated attempt-prefix delete that validates the prefix and sends `x-minio-force-delete: true`, never the generic object delete (which deletes nothing for a prefix). Its tests verify absence through a backend or root reader identity, because the worker cannot read or list HLS and a 204 does not prove deletion. #169 pins this policy behavior in smoke without adding ListBucket. Root operator purge/audit with listing is a separate [runbook procedure](../deployment/README.md#media-purge-and-orphan-audit).

The backend adapter accepts a caller-owned InputStream, known non-negative length and non-null content type; it never reads the whole object into an array and does not close the caller's input. The caller must close a returned GET stream to release HTTP resources. Negative length, null stream and null content type are rejected before I/O. SDK/transport failures become fixed safe IOExceptions with no cause. The SDK redacts signing credentials, but diagnostic messages retain the internal URL, bucket and object key, so the adapter drops those diagnostics.

`StorageProperties` maps `MINIO_*` through application configuration, validates an HTTP(S) origin, non-blank credentials and positive timeouts, and has no credential defaults. Compose and `.env.example` supply local placeholders. `MINIO_CONNECT_TIMEOUT_MS=10000`, `MINIO_READ_TIMEOUT_MS=60000` and `MINIO_WRITE_TIMEOUT_MS=60000` feed the named OkHttp setters. The shared application client has no total call deadline: connect/read/write timeouts bound stalls, and a steadily read GET body may continue longer than any individual timeout. The read timeout bounds a stalled read, not total download duration. The PUT backstop below prevents the SDK abort deadlock without a total-body deadline; Issue 5.2 must preserve this behavior for 500 MB–2 GB raw downloads.

`BoundedStorageDns` separately bounds each resolver wait by the connect budget (capped at 2000 ms for health). A JVM-wide daemon pool permits at most 16 actual DNS lookups, with direct handoff and no queued lookup tasks. When all workers are busy, callers wait for a handoff slot within their original DNS deadline, so a healthy cold-pool burst can drain instead of failing immediately. Execution then gets only that deadline's remaining budget; slot admission and lookup do not each receive a fresh timeout. A stuck/full pool eventually returns a fixed safe failure. Timed-out lookups are cancelled best effort; if native DNS ignores interruption, its worker remains occupied until that lookup ends, so repeated failures cannot create unlimited resolver threads. Idle workers expire after 30 seconds. Clients do not close the shared pool.

The shared client has an explicit dispatcher with 64 global/32 per-host requests and a fair internal backstop of eight concurrent PUTs. The invariant is `active PUTs < maxRequestsPerHost`, leaving headroom for SDK abort callbacks, GET and DELETE. Raising dispatcher limits alone is insufficient: minio-java 9.0.3 synchronously joins abort from a failed multipart callback before releasing that call's slot. Eight PUTs have an estimated 64–96 MiB SDK part-buffer budget; review measured about 65 MiB of additional live heap. Budget this against the effective JVM max heap rather than the full 768 MiB container limit: about 483 MiB (`Runtime.maxMemory()`) with SerialGC on 1 CPU under the production overlay's `-XX:MaxRAMPercentage=65` (#124), up from about 185 MiB with the earlier 25% default. This is an internal SDK/heap safeguard above expected MVP load; global upload rate/connection limits remain deferred by ADR-010. A caller waiting for a PUT permit gets at most `MINIO_CONNECT_TIMEOUT_MS` before the same safe storage IOException.

The shared client retries `Http.RETRIABLE_STATUS_CODES` up to five attempts per dispatched HTTP call. Full-jitter exponential backoff has a 100 ms base and delay ceilings of 0.2, 0.4, 0.8 and 1.6 s. The SDK separately allows five `CompleteMultipartUpload` attempts, so completion can send up to 25 HTTP requests. The interceptor uses the same dispatcher slot for its attempts and preserves the PUT/abort headroom. Persistent failures map to a safe IOException. Readiness disables these retries.

Backend storage readiness uses a separate short-budget client/dispatcher and an authenticated GET of `video-assets/readiness-probe/attempt-0/never-written` in `MINIO_BUCKET_HLS`. Its non-UUID asset segment cannot collide with a generated real asset. The key is never written. `NoSuchKey` proves authenticated access and means UP; access/signature errors, transport failure or timeout mean DOWN with a fixed safe detail. The health client's connect/read/write/call timeouts are capped at 2000 ms and SDK retries are disabled. A dedicated single daemon worker runs at most one actual Silo GET. Concurrent callers share that probe and its original outer 2000 ms deadline; each join uses only the remaining time. Completed results are cached for one second from logical completion, limiting repeated requests to at most one new probe per cache TTL. A timed-out underlying call remains the sole in-flight operation until it actually ends, with DOWN reused meanwhile; a late UP cannot replace the deadline failure. Callers cannot accumulate probe tasks. It requires no bucket HEAD, listing or additional grant. Aggregate `/actuator/health` is the deployment readiness signal; see [OBSERVABILITY.md](OBSERVABILITY.md#health-checks).

Issue 5.2 uses a separate worker client with the worker's scoped credentials. It obtains raw size with authenticated object metadata before later free-space planning, streams raw reads and writes known-length HLS objects. It uses the same 10 s connect and 60 s read/write stall budgets, a bounded DNS pool and PUT admission, and the same retry policy. A steady raw transfer has no total deadline. Worker readiness uses a separate client to GET the never-written `readiness-probe/never-written` key in `MINIO_BUCKET_RAW` with a 2 s probe deadline, one in-flight request, and no status retries. HLS read/list access and a schema size column are unnecessary.

The worker's direct JDBC data source uses the scoped PostgreSQL worker identity, with `WORKER_JDBC_CONNECT_TIMEOUT_SECONDS=5` for connect/login, `WORKER_JDBC_READ_TIMEOUT_SECONDS=10` for socket reads, and `WORKER_JDBC_STATEMENT_TIMEOUT_MS=5000` for the PostgreSQL session statement timeout. Set all three through the environment. Worker `/actuator/health` includes authenticated storage and a JDBC `SELECT 1` on the internal worker port. The status write transactions belong to Issue 5.3.

`storage-runtime-smoke.py` runs init twice and requires the same exact scoped policy documents, attachments and identities after each run, proves privacy, scoped operations, self-service/bucket/list denials, exact-prefix force-delete behavior and secret-free logs, with provenance/SBOM checks retained. Its caller must create a fresh disposable project and trap cleanup, including failures. `storage-sdk-smoke.py` owns its fresh project and cleanup: it waits for the server, requires a successful one-shot init, then exercises the production Java configuration with generated 128 MiB objects under `-Xmx64m`. It checks GET/PUT/DELETE and IAM denials, failed multipart aborts for both scoped identities (root verifies no incomplete upload remains), and readiness UP/DOWN for correct/wrong credentials. PASS requires executed, unskipped successful surefire tests and an in-test smaller-than-object heap assertion. Redacted first-failure diagnostics survive cleanup errors. Cleanup must remove only the disposable resources created for that run. CI runs both checks and checks aggregate `/actuator/health` through Nginx after full-stack startup. Normal backend tests skip the explicitly opt-in Silo test; no-Docker regressions cover failed multipart concurrency, a steady GET longer than the stall budgets, status retries, bounded DNS bursts/stalls and readiness coalescing/cache/deadlines. A real-indicator Spring test checks HTTP 503 DOWN without details against a closed loopback endpoint.

### Service identities and network

Issue #106 extends the #169 storage split to PostgreSQL and RabbitMQ, and splits the network. Bootstrap identities stay with the servers, their one-shot initialization and explicit operator maintenance; each application receives only its own identity. Production requires every value below, rejects the published development defaults, a user name that another identity of the same service reuses, and a secret that any other identity reuses, within or across services (including the storage secrets and `JWT_SECRET`). Preflight reports variable names only. The decision is recorded in [SECURITY.md](SECURITY.md#service-identities-and-network-isolation); rotation is in the [deployment runbook](../deployment/README.md#service-identity-rotation).

| Identity | Variables | Used by | Rights |
|---|---|---|---|
| PostgreSQL bootstrap superuser | `POSTGRES_USER`, `POSTGRES_PASSWORD` | `postgres` (cluster creation), `postgres-init`, operator maintenance through the container's local socket | Superuser. Never given to Flyway or an application |
| Schema owner | `POSTGRES_OWNER_USER`, `POSTGRES_OWNER_PASSWORD` | `flyway` | Owns every relation in `public`; `USAGE, CREATE` on `public` |
| Backend role | `POSTGRES_BACKEND_USER`, `POSTGRES_BACKEND_PASSWORD` | `backend` | `SELECT, INSERT, UPDATE, DELETE` by default on application tables and `USAGE, SELECT` on their sequences. Restrict [private drafts](SECURITY.md#private-editor-drafts) to `SELECT, INSERT, UPDATE`. No DDL, `TRUNCATE`, temporary table or `flyway_schema_history` access |
| Worker role | `POSTGRES_WORKER_USER`, `POSTGRES_WORKER_PASSWORD` | `worker` | `SELECT` and column-scoped `UPDATE` on `encoding_jobs` and `video_assets`, `EXECUTE` on `public.finish_ready` before S5, disk-ledger privileges per ADR-016 |
| RabbitMQ bootstrap administrator | `RABBITMQ_USERNAME`, `RABBITMQ_PASSWORD` | broker definitions, operator maintenance | `administrator` tag, full access to vhost `/` |
| Backend broker user | `RABBITMQ_BACKEND_USERNAME`, `RABBITMQ_BACKEND_PASSWORD` | `backend` | No tag. On `/`: configure `<queue>`, `<queue>.dlx`, `<queue>.dlq`; write `amq.default`, `<queue>.dlx`, `<queue>.dlq`; read `<queue>`, `<queue>.dlx` |
| Worker broker user | `RABBITMQ_WORKER_USERNAME`, `RABBITMQ_WORKER_PASSWORD` | `worker` | As the backend user without `amq.default`, so it cannot publish jobs |

No PostgreSQL role has a superuser, role-creation, database-creation, replication or RLS-bypass attribute or a role membership. Role names are lowercase letters, digits and `_`, do not start with `pg_` and have at most 63 characters, because the scripts quote them into SQL.

`deploy/postgres-init.sh` runs as the bootstrap superuser after PostgreSQL is healthy and before Flyway. It creates or updates the three login roles and their passwords, refuses to continue while a configured role holds a membership in any other role (for example `pg_read_all_data` or a sibling application role, whose privileges the revocations below would not remove), revokes `PUBLIC` access to every connectable database and to schema `public`, grants `CONNECT` on the application database to the three roles only, and transfers the relations that the bootstrap user created before #106 to the owner; linked sequences and indexes follow their tables. Passwords reach psql through the environment (`\getenv`), the session turns statement logging off, and a failure names only its step. Flyway then migrates as the owner with `deploy/flyway/afterMigrate.sql`, a Compose-only callback that runs after every migrate, including a run with nothing pending. It revokes every table and sequence privilege from the two application roles and grants exactly the rights above, so the migrate that creates a table also grants it. Both steps are idempotent, and rerunning `postgres-init` updates the role passwords. The CI `Flyway schema migration` job migrates without the callback, so the committed schema snapshot is unchanged. The backend and worker default `SPRING_DATASOURCE_URL` to `jdbc:postgresql://${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`, the expression `FLYWAY_URL` uses; production rejects an explicit URL that differs.

**R4 P24a (V18, #360).** When the schema owner changes, `postgres-init.sh` also transfers the three V18
functions. Before S5, the migration owns creation and default privilege revocation for the
READY-finish function and introduces the encoding status guard. The role callback provisions the exact worker
`EXECUTE` and direct column grants on each applicable run, replacing table-wide encoding updates. The S5
migration retires the catalog-capable function/grant and updates the media-only worker rights when the
canonical asset changes to activation. Exercise fresh installation, populated upgrade, rerun and negative
privilege checks with the actual role split. See [SECURITY](SECURITY.md#first-availability-postgresql-privileges-adr-015-r4).

Search SR-2 (PR #279, V10) requires `pg_trgm` 1.6 in schema `public` ([ADR-015 D16](adr/ADR-015.md#d16-extensions-and-deployment)). `postgres-init.sh` runs `CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public` as the bootstrap superuser, including on existing volumes, and checks its schema and version before Flyway; the restricted owner keeps `CONNECT` only. V10 runs the same `CREATE EXTENSION IF NOT EXISTS` and check, which installs the extension only where a superuser migrates (Testcontainers); on Compose its `CREATE` is a no-op. V10 adds no trigram index.

`deploy/rabbitmq-entrypoint.sh` renders the three users and their permissions as definitions on a tmpfs readable only by the broker user, and configures `load_definitions`. RabbitMQ imports them at every boot, which overwrites the configured users' passwords, tags and permissions, and then skips its own default-user seeding. A changed broker secret therefore needs a broker restart. Import never deletes a user; remove a retired one with `rabbitmqctl delete_user`. The permission patterns are anchored to the configured queue name, which the script validates with the `EncodingQueueTopology` rule. AMQP requires `read` on a queue declared with a dead-letter exchange and `write` on that exchange, so both users can consume or purge the source queue and route to the DLX, which ADR-010's identical declarations need. The split keeps the worker from publishing jobs and both users away from every other entity, the DLQ contents, other virtual hosts and management. DLQ inspection stays an operator task.

`service-identity-smoke.py` upgrades a database migrated the pre-#106 way on a fresh disposable project. It checks ownership and the exact grants, idempotent reruns, the allowed and denied operations of each role, a password rotation and the network membership. With `--running-stack`, CI checks the healthy full stack: JDBC sessions use only application roles, broker connections only application users, and Nginx reaches the backend but no internal service by name or address. `rabbitmq-publisher-smoke.py` declares the topology as the worker user and runs `EncodingBrokerPermissionTests`: both users declare it, the backend publishes, the worker consumes and dead-letters, and every other probed operation is refused with 403. `production-config-smoke.sh` and `test_production_config_check.py` cover the preflight rules.

The #94 running-stack probes also prove frontend cannot reach backend by name or either address,
and a `vod_internal` peer cannot forge forwarded origin (403 with GET/POST positive controls).
Static topology checks cover base and production, proxy IPAM/static addresses and trust equal to
Nginx's `/32`.

### Upload and encoding settings

These are the approved settings to wire into `.env.example`, application configuration and Compose in Issues 4.2/4.4/4.6/5.1/5.7/5.8; this document does not claim those bindings exist yet.

| Setting | Rule / default |
|---|---|
| `MAX_UPLOAD_SIZE_MB` | 2048 MiB; both Spring file/request limits, Nginx upload literal and SPA constant must match |
| `TEMP_UPLOAD_DIR` | `/tmp/vod-uploads`, dedicated backend container-layer directory; threshold 0B, no named volume/tmpfs |
| `ENCODING_PUBLISH_CONFIRM_TIMEOUT_MS` | 5000; confirms plus mandatory returns |
| `ENCODING_RELAY_INTERVAL_SECONDS` | 10; relay ignores jobs younger than twice confirm timeout |
| `RABBITMQ_ENCODING_QUEUE` | `video-encoding-queue`; direct DLX `<queue>.dlx`, DLQ/routing key `<queue>.dlq` |
| `WORKER_CONCURRENCY`, `WORKER_PREFETCH` | 1 each; exactly one non-overlapping worker replica |
| `WORKER_TEMP_DIR` | `/tmp/vod-worker`, on the disk-backed `worker_temp` volume mounted on `/tmp` ([Persistent Volumes](#persistent-volumes)); must stay below `/tmp`; two-step free-disk check; owned `job-*` children swept before listener startup |
| `WORKER_FFPROBE_TIMEOUT_SECONDS` | Positive bound, to be measured using #124 |
| `WORKER_FFMPEG_TIMEOUT_MIN_SECONDS`, `WORKER_FFMPEG_TIMEOUT_FACTOR` | Deadline `max(min, factor * duration)`; values to be measured using #124 |
| `WORKER_MAX_DURATION_SECONDS`, `WORKER_MAX_WIDTH`, `WORKER_MAX_HEIGHT`, `WORKER_MAX_STREAMS` | 10800, 1920, 1080 and 8 (owner policy, ADR-010 D26). Width and height cap the long and short side in either orientation; no 4K sources |
| `HLS_SEGMENT_SECONDS` | 6; integer 2-10; drives both `-hls_time` and the forced keyframes |
| `HLS_TARGET_HEIGHT` | 720; even integer 240-1080; output fits a box of this short side and a long side of 16/9 of it (1280×720, or 720×1280 for portrait), never upscaled |
| `HLS_VIDEO_MAXRATE_KBPS` | 4000; passed as `-maxrate:v 4000k -bufsize:v 8000k` (the `k` suffix is required; ADR-010 D27) |
| `WORKER_FFMPEG_THREADS` | 1; integer 1-16; FFmpeg `-threads` and `-filter_threads`; revisit from #124 |
| `WORKER_OUTPUT_BUDGET_KBPS`, `DISK_HEADROOM_MB`, `WORKER_DISK_WAIT_SECONDS` | 5000, 5120 and 1800. Both roles use the same headroom. See [disk maintenance](../deployment/README.md#disk-admission-and-maintenance) and #137 for A1 calibration. |
| `MINIO_API_REQUESTS_MAX` | Fixed at 96 on Silo. Immediate 429 at capacity. Both roles retain a 15-second tail and budget 480 MiB in headroom ([ADR-016 D4](adr/ADR-016.md#d4-holders-fencing-and-reclaim)). |
| `WORKER_MAX_INPUT_STREAMS`, `WORKER_MAX_AUDIO_TRACKS` | 32 input streams and 4 usable audio tracks ([ADR-016 D12](adr/ADR-016.md#d12-settings), #357). |
| `MEDIA_SANDBOX_DIR`, `MEDIA_SANDBOX_EXCHANGE_MB` | Opt-in sandbox overlay only (#355). The exchange directory defaults to `/media-sandbox` and the tmpfs to 256 MiB. |
| `WORKER_POST_ENCODE_TIMEOUT_SECONDS` | Positive post-encode stage timeout, delivered in #374. Development Compose defaults to 20 seconds. Production requires an explicit value. |

Media settings have no application defaults: the worker fails startup when one is missing or invalid. The first PR that makes a setting required writes its value into `.env.example` and both Compose files, because CI starts the stack with `--env-file /dev/null`; tests inject explicit test values. The timeouts come from #124, which runs the Issue 5.5 command line in the worker image on arm64 at the product caps with a high-entropy source (ADR-010 D28). Document bounded storage/JDBC waits per operation in Issue 5.7. DB outage at claim/finish holds delivery and retries in-process with capped backoff delays, never FAILED or DLQ; it has no retry-exhaustion shutdown path. Worker `stop_grace_period` is 30s. Before the listener starts: sweep owned temp dirs, conditionally fail orphaned PROCESSING job/asset pairs, delete their attempt prefixes, then start consumption. No backend PROCESSING reconciler or QUEUED age timeout. Recovery assumes one backend relay and one non-overlapping worker.

#74 selected the RabbitMQ 4.4 series. Use classic durable queues with DLX/DLQ (identical backend/worker declarations), AUTO acknowledgement after terminal persistence, `default-requeue-rejected=false` and prefetch 1. RabbitMQ 4.3+ classic queues evaluate no consumer timeout, so no consumer-timeout setting, policy or queue argument exists, and a DB outage at claim/finish holds the delivery for as long as it lasts (D20). Issue 5.1 verifies a long encode with a second queued job and DB-outage handling on a test broker with a 60000 ms node-wide `consumer_timeout`.

### Broker runtime image

#74 selects the RabbitMQ 4.4 series, community-supported until 2027-07-31 (https://www.rabbitmq.com/release-information). `deploy/docker-compose.yml` pins the Docker official `rabbitmq:<4.4.x>-alpine` multi-arch index digest (amd64 and arm64) with a version comment and sets `hostname: rabbitmq`: the broker stores data under its node name, which defaults to the hostname, so a recreated container without a fixed hostname starts an empty node on the same volume. The image carries SBOM and provenance attestations; container OS scanning stays with #54.

The production overlay mounts `deploy/rabbitmq/90-vod-prod.conf`, which sets `total_memory_available_override_value` to the broker's 512M memory limit, so the memory alarm is based on the container limit instead of the host RAM (owner decision, 2026-11-10). Change the two together.

Update procedure:
1. Watch rabbitmq-server GitHub releases and security advisories, and the release-information page.
2. On a 4.4 patch, a relevant advisory or an official image rebuild (checked weekly), bump the tag and index digest.
3. Run the broker smoke and the full-stack CI; record `rabbitmqctl version` and the Erlang version in the PR.
4. Before the series leaves community support, upgrade along a supported path of the upgrade guide, enabling all stable feature flags before and after.
5. Back up the `rabbitmq_data` volume before any upgrade. RabbitMQ does not support downgrades, and 4.4 classic-queue store files cannot be read by 4.3 or earlier; roll back by restoring the backup with the previous digest.

### Optional chapter discovery

[ADR-016 D8 and D9](adr/ADR-016.md#chapter-metadata-9d) keep the full seekable input in the existing
worker. Only bounded demux metadata crosses the private exchange. No new mount, reader service, bucket
or network route is required. With the overlay off, status is UNAVAILABLE and manual timing import
remains available. Keep the upload envelope including multipart overhead. Follow the
[V38 cutover](../deployment/README.md#marker-and-chapter-cutover-v38).

### Worker runtime image

[ADR-010 D25](adr/ADR-010.md#sprint-5-worker-media-decisions-d25-d28) selects the worker image: `debian:trixie-slim` pinned by digest, Debian `ffmpeg` and `openjdk-21-jre-headless` from trixie and trixie-security, a non-root runtime user, for amd64 and arm64. The base and packages landed first, with the #123 harness: `worker/Dockerfile` pins the trixie-slim index digest in a `runtime-base` stage, so the 5.4/5.5 command tests and the #124 arm64 measurement all run the D25 binary. On 2026-11-03 it installed ffmpeg `7:7.1.5-0+deb13u1` and openjdk-21-jre-headless `21.0.13+9-1~deb13u2`. Its `ffmpeg-test` stage adds a JDK and Maven on top of `runtime-base` for the FFmpeg-tagged tests (`deploy/tests/worker-ffmpeg-tests.sh`) and is never deployed.

Issue 5.8 hardening:

- **User:** the deployed stage runs as `USER 10001:10001` (`vodworker`, `/usr/sbin/nologin`, no home). The `ffmpeg-test` stage keeps its own callers' user.
- **Version floor:** `ARG FFMPEG_MIN_VERSION` in `worker/Dockerfile` records the ffmpeg floor of `7:7.1.6-0+deb13u1` for [DSA-6684-1](https://security-tracker.debian.org/tracker/DSA-6684-1). Any build, amd64 or arm64, fails below it. The [stream selection tests](../testing/STREAM-SELECTION.md) record the installed packages on amd64.
- **Image check:** `deploy/tests/worker-image-check.sh <image>` asserts a non-root `id -u`/`id -g` and the floor with `dpkg --compare-versions`, then logs `dpkg-query -W` and the ffmpeg/ffprobe versions. It runs in the CI Skeleton job, the #124 arm64 workflow and the weekly rebuild.
- **Compose:** `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true` and `deploy.resources.limits.pids: 256`. The pids limit sits under `deploy` because the production overlay extends those limits with CPU and memory, and Compose rejects a service-level `pids_limit` next to them. The only configured writable volume is `worker_temp` on `/tmp` ([Persistent Volumes](#persistent-volumes)). `deploy/tests/test_worker_hardening.py` renders both files and asserts each setting.
- **Running stack:** `deploy/tests/worker-stack-smoke.py`, in the CI full-stack step, inspects the running container. It checks the controls, that writes to image paths fail and writes to both temp paths succeed, and that `/tmp` is not tmpfs. It then uploads a generated clip through Nginx and requires READY HLS in `vod-hls`.
- **pids sizing:** the limit counts threads.
  - Measured on 2026-11-12 (amd64, Docker Desktop): the idle worker container holds 59 tasks. The running stack peaked at 83 while encoding a 320×180 clip at `WORKER_FFMPEG_THREADS=1`.
  - A standalone ffmpeg 7.1.5 encode with the D27 shape (1080p source scaled to 720p, libx264, AAC, HLS) peaked at 34 threads with `-threads 1 -filter_threads 1` and at 101 threads with `16`, the setting's maximum.
  - The worst case is therefore about 59 + 101 plus a few job threads (process drainers, disk watchdog, upload), roughly 175, which leaves about 80 of headroom at 256.
  - Embedded Tomcat can add request threads only under concurrent requests to the unpublished health port.
  - Recheck the peak (`/sys/fs/cgroup/pids.peak` in the container) if FFmpeg's threading changes or `WORKER_FFMPEG_THREADS` rises above 1 in production. A failed thread start ends the JVM through `-XX:+ExitOnOutOfMemoryError` in production, and `restart: unless-stopped` brings it back with startup recovery.

Update procedure:
1. Watch debian-security-announce for ffmpeg and openjdk-21 advisories.
2. On an advisory, and weekly, bump the base digest and build with `--pull --no-cache`.
3. Raise the recorded minimum ffmpeg version when the advisory requires it. CI asserts it with `dpkg --compare-versions` and asserts a non-root `id -u`.
4. Run the #123 media tests (`sh deploy/tests/worker-ffmpeg-tests.sh`, part of the `Worker Maven build and test` CI job) on amd64 and in the #124 `arm64 worker` workflow.
5. Record the `dpkg-query -W` versions in the PR.
6. Roll back by redeploying the previous image tag.

`.github/workflows/worker-image-weekly.yml` is the weekly rebuild. Every Tuesday, and on manual dispatch, it builds the image with `--pull --no-cache` on amd64 and natively on arm64, runs `worker-image-check.sh` and the FFmpeg-tagged tests, and fails the run when a new package breaks them. It detects regressions and available package updates only: it never pushes, tags or deploys an image. Production images are rebuilt, verified and deployed explicitly through the procedure above.

## Nginx Responsibilities

Nginx must:

- serve the frontend build
- proxy `/api/v1/*` to backend
- proxy `/hls/*` to backend HLS proxy
- forward `Authorization` and `X-Request-ID` headers to backend
- overwrite `X-Forwarded-For` with the single `$remote_addr`, `X-Forwarded-Host` with `$host`,
  `X-Forwarded-Proto` with `$scheme`, and `X-Forwarded-Port` with the browser's explicit Host port
  (including bracketed IPv6), otherwise 80 for HTTP or 443 for HTTPS; clear RFC `Forwarded`
- terminate HTTPS on VPS
- apply basic security headers
- enforce upload body size at least as strictly as backend configuration on the upload route; keep the 1 MiB default outside the dedicated video, ADR-020 D5 image and P17 subtitle operations below
- return correct HLS MIME types when applicable

Every backend proxy, including health and HLS, sets these forwarded headers; the nested upload
location inherits them. The published port can differ from the container's `$server_port`, which
must not be used as the browser port. Tomcat applies the headers only from its configured Nginx
proxy address (Nginx's `/32` on `vod_proxy`); the backend port must never be published. See [forwarded-header security](SECURITY.md#forwarded-headers-and-same-origin-requests).
Before placing a load balancer or CDN ahead of Nginx, configure `real_ip` and review the
`X-Forwarded-For` trust boundary (#51, #136). HSTS stays deferred at the edge; Spring's HSTS is disabled.

Delivered by PR #279 ([ADR-015 D15](adr/ADR-015.md#d15-privacy-logs-and-caching), Issue 7.5 / #263): the edge logs requests with a format that records the path (`$uri`) but never the query string, the full request line or the Referer (`$request`, `$request_uri`, `$args`, `$http_referer`), in every location including the named error locations; the SPA's static server turns its access log off. Nginx appends the request line, query included, to every error it logs for a request, at any severity, and any URL can carry a query string, so each Nginx `server` block sends its error log to `/dev/null` and every location inherits it; the access log adds the upstream's address, status, connect time and response time, so a refused or timed-out upstream still shows up per request with its request ID. Errors outside any request stay in the main error log. The backend also disables Tomcat's logging of requests it rejects while parsing, which would include the request target (ADR-015 D15).

HLS MIME baseline:

- `.m3u8`: `application/vnd.apple.mpegurl`
- `.ts`: `video/mp2t`

### Upload transport

Approved in #52/#116 and shipped in #182 (Issue 4.6). The upload route moved from movies to episodes in #274 (ADR-013 S2).

- Set global `client_max_body_size 1m`.
- Preserve the separate [ADR-020 D5](adr/ADR-020.md) image POST streaming exception with its 8,454,144-byte request ceiling and dedicated multipart parser.
- From P17 apply [ADR-019 D2](adr/ADR-019.md#d2-ingress-contract-and-parser) to exactly
  POST `/api/v1/admin/video-assets/{videoAssetId}/subtitles` and PUT on its `/{trackId}`
  child. Anchor both UUID paths. Do not widen sibling, offset, viewer or wrong-method routes.
  Use `client_max_body_size 1114112`, HTTP/1.1 upstream, request buffering off and the same
  forwarded headers and safe errors as the parent. The backend checks the envelope and
  1 MiB file independently while streaming after authorization, without disk staging or
  video ledger admission. Test a valid exact-cap file with overhead, one byte over each
  limit, chunked bodies, wrong methods, adjacent paths and zero temp files at both layers.
- Inside `location /api/v1/`, the video upload regex matches only `^/api/v1/admin/episodes/[^/]+/video$`. Backend UUID validation remains authoritative. Its own `proxy_pass http://backend_upstream;` has no URI part, as required for a regex location. The route inherits the parent's `proxy_http_version 1.1`, all `proxy_set_header` directives and `error_page` mappings.
- Only that video location has `client_max_body_size 2048m`, `proxy_request_buffering off`, `proxy_read_timeout 600s`. Content-Length bodies stream with buffering off; HTTP/1.1 upstream also prevents buffering chunked requests. This is transport handling, not a resumable/chunked browser upload feature.
- `client_body_timeout`, `send_timeout` and `proxy_send_timeout` use their 60s inactivity defaults. Tomcat uses a 60s connector timeout and leaves the separate upload timeout disabled. The 600s read setting bounds how long Nginx waits between upstream reads after sending the body.
- Spring `max-file-size` and `max-request-size` both use `${MAX_UPLOAD_SIZE_MB:2048}MB`; `location=${TEMP_UPLOAD_DIR:/tmp/vod-uploads}`, `file-size-threshold=0B`. Nginx `m` and Spring `MB` mean MiB. Multipart overhead counts against the request ceiling; no MAX+1 bean/headroom is selected.
- Smoke assertions check the literal Nginx value and SPA limit constant against `.env.example`. The template documents that coupling, and production preflight fails closed if `MAX_UPLOAD_SIZE_MB` differs.
- Backend creates/validates the dedicated spool and non-recursively removes only stale regular Tomcat `upload_*.tmp` files before the connector starts. Never sweep a general temp directory or follow symlinks. Request cleanup removes completed/aborted multipart files. Header auth precedes parsing; map `MaxUploadSizeExceededException` to 413 `PAYLOAD_TOO_LARGE`.

Once the body was fully sent, the SPA reports an unknown upload result for any 5xx or network error, without inferring acceptance from MovieDetail.videoStatus, unless the backend `ApiError` `code` is `AUTH_STATE_UNAVAILABLE` (503, before multipart parsing), `UPLOAD_STORAGE_UNAVAILABLE` (503) or `UPLOAD_DATABASE_ERROR` (500), as amended in [ADR-010 D1](adr/ADR-010.md). Those mean the upload was not accepted (no committed asset/job pair), so the SPA shows a failure and allows manual retry. Edge 502/503/504, `UPLOAD_OUTCOME_UNKNOWN`, `INTERNAL_ERROR` and unmapped 500s stay unknown. No automatic body resubmit: deliberate re-upload yields 409 while an asset is in-flight, or creates a newer asset (extra storage reclaimed by manual purge) if the first finished. The direct newest-asset view belongs to #168; no new endpoint is introduced here.

Under `/api/v1/`, map edge-generated 413/502/503/504 through separate named error locations (or an equivalent status-preserving map) to `application/json` `ApiError`: `timestamp=$time_iso8601`, numeric original `status`, safe fixed `message`, `requestId=$request_id`, and codes `PAYLOAD_TOO_LARGE`, `UPSTREAM_UNAVAILABLE` (502/503), `UPSTREAM_TIMEOUT` (504). Use the same request ID sent upstream as `X-Request-ID`; keep `proxy_intercept_errors off` so backend JSON is not replaced. Ensure an early body-limit error selects the JSON mapping. Do not use a single named return that flattens every status to 413.

#52 runtime evidence: small/auth routes reject >1 MiB; upload permits a valid 2 MiB request and rejects >2048 MiB; edge errors match JSON schema/status/request ID; HLS/health routing stays unchanged. The stub needs its own `client_max_body_size 0` and a marker/202 upload response (stock Nginx's 1m would reject the accepted case). Use deterministic unavailable and accept-without-response stubs for 502/504; a test-only short timeout can accelerate the 504, with an assertion that production stays 600s. Add backend-direct oversize/413, unauthorized-before-parse/no-temp-file and cancelled-upload tests. Issue 4.6/4.7 records a synthetic 2,000,000,000-byte transport/storage rehearsal in a `workflow_dispatch` job on a GitHub-hosted runner; it is not VPS evidence and proves neither encoding, ARM throughput nor VPS disk headroom. The genuine 2 GB upload on the target ARM VPS moves to #180, which blocks public deployment: client duration over WAN, saving wait after 100%, temp-spool peak, memory peak, actual VPS disk size/data root and concurrent-upload temp-disk headroom with the `limit_conn`/fallback decision, all **to be measured**. Under [ADR-016](adr/ADR-016.md) D5 the disk ledger refuses an upload that would not fit before its body is parsed, so #180 no longer decides a disk fallback; it still measures time, memory and the 2 GB run. No such run is claimed here.

## VPS Deployment Baseline

Target:

- Oracle Cloud Free Tier Ampere A1
- 2 OCPU
- 12 GB RAM
- Ubuntu Linux
- Docker and Docker Compose
- Nginx container in the Compose stack
- HTTPS through Let's Encrypt

Deployment must preserve named volumes across releases.

## CI and deployment direction

The [CI workflow](../../.github/workflows/ci.yml) runs these checks:

- run backend tests
- run worker tests
- run frontend lint/build/tests
- validate Docker builds for frontend, backend, and worker

Image publication, if added, must run after the checks pass. Future CD must:

- connect to VPS by SSH
- pull images
- run `docker compose up -d`
- preserve volumes
- run smoke checks

## Deferred Infrastructure

Deferred until MVP is stable:

- Kubernetes
- managed AWS production stack
- S3/CloudFront migration
- Prometheus/Grafana/Loki stack
- autoscaling
- multi-node deployment

<a id="planned-image-storage"></a>

## Image storage

[ADR-020 D3–D6](adr/ADR-020.md) uses private vod-thumbnails. PR1 (#373) grants the backend only the two derivative GET families below.
#374 adds worker PutObject and DeleteObject for attempt-scoped frame variants (PR2). P13 implements the PR3 permissions below. IDs and versions are canonical server UUIDs, n is the
positive decimal attempt without padding, kind and variant are closed D2 enums. Derive keys from validated DB
records. Use separate object patterns per kind and allowed filename, never bucket-wide read.

| Object key | Backend | Worker |
|---|---|---|
| titles/{titleId}/{kind}/{version}/{variant}.webp | GetObject (PR1) | PutObject, DeleteObject (PR3) |
| video-assets/{assetId}/attempt-{n}/frames/{version}/{variant}.webp | GetObject (PR1) | PutObject, DeleteObject (PR2) |
| staging/title-images/{jobId}/source | PutObject, AbortMultipartUpload, DeleteObject (PR3) | GetObject, DeleteObject (PR3) |
| sources/title-images/{titleId}/{kind}/{version}/source | none | PutObject, AbortMultipartUpload, GetObject for verification, DeleteObject for failed promotion only (PR3) |

Use single PUT for derivatives. Bound original parts to 5 MiB and abort failed multipart on the exact key.
No application listing, anonymous access or source under a readable derivative prefix. Policy patterns cannot
enforce job ownership or DB publication state. Fence in the adapter and publication path, verify forbidden
operations with real identities and sibling attempts, and check actual deletion through separate operator inventory.
Use independent backup authority. The sandbox has no storage identity. Preserve existing self-service denies.
PR3 tests the narrow Nginx image location and parser cap separately from video. Each implementing slice wires
its environment settings, both Compose files, safe example and startup checks. Keep the extra lane off.
