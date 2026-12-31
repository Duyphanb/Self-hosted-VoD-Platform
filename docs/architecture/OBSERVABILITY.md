# Observability Architecture

Status: Frozen for MVP implementation

## Goals

The MVP uses lightweight observability suitable for local Docker Compose and one Oracle VPS. Prometheus, Grafana, Loki, and distributed tracing are deferred.

Required visibility:

- service health
- API failures
- upload lifecycle
- encoding lifecycle
- HLS access failures
- playback-progress saves
- deployment smoke status

## Health Checks

| Component | Health Signal |
|---|---|
| nginx | HTTP 200 for `/` and proxy reachability for `/api/v1/health` |
| backend | `/api/v1/health` for process smoke checks; aggregate `/actuator/health` for deployment readiness, internally or through Nginx |
| worker | Spring Boot Actuator health plus startup log confirming FFmpeg and FFprobe availability |
| PostgreSQL | Compose health check using database readiness |
| RabbitMQ | broker health check |
| MinIO | MinIO health endpoint |

Backend readiness must verify PostgreSQL, RabbitMQ, and MinIO. No cache service is deployed (#234), so readiness checks none.

The deployment readiness signal is the aggregate `/actuator/health`, including storage and the other dependency contributors as their integrations exist. Nginx proxies that endpoint; CI checks it through the edge after full-stack startup. `/api/v1/health` remains a lightweight process smoke signal. Spring's availability-only `/actuator/health/readiness` group is not the deployment readiness signal: its default membership omits dependency contributors such as storage and DB.

The #169 backend storage contributor authenticates with the scoped backend identity and GETs the never-written key `video-assets/readiness-probe/attempt-0/never-written` in the configured HLS bucket. The non-UUID asset segment cannot be a real generated asset. `NoSuchKey` means UP because authentication and allowed object access succeeded; access/signature errors, transport failure and timeout mean DOWN with a fixed safe detail. The separate health client caps its connect/read/write/call and DNS wait budgets at 2000 ms, disables SDK status retries and has its own dispatcher so uploads do not queue readiness. The shared application client's interceptor allows up to five status attempts per dispatched call with full-jitter exponential backoff (100 ms base, delay ceilings of 0.2, 0.4, 0.8 and 1.6 s). `CompleteMultipartUpload` can send up to 25 HTTP requests across the SDK's five completion attempts.

The aggregate health endpoint reached through Nginx checks the backend identity only. The internal worker `/actuator/health` checks storage with the scoped worker identity against a never-written raw key and checks PostgreSQL with the worker role. The worker's container TCP healthcheck only verifies that its process is listening.

Readiness has an outer 2000 ms deadline and at most one actual probe. Concurrent callers share its result with only the time remaining to that original deadline, while completed results are cached for one second from logical completion. A request flood therefore causes at most one new Silo probe per cache TTL. If the deadline expires, callers receive safe DOWN and the single daemon worker retains that in-flight operation until it actually ends; its late success cannot overwrite the timeout result. No additional probe tasks accumulate. Native DNS lookups also use a bounded shared pool. The probe needs no bucket HEAD or ListBucket grant; the server's `/minio/health/live` probe remains separate. Unrelated health/CORS suites stub storage, while a real-indicator Spring test checks aggregate HTTP 503 DOWN without details against a closed loopback port. Bean wiring tests assert the short transport budgets and separate dispatcher; the opt-in Silo smoke verifies correct credentials → UP and wrong secret → DOWN. [INFRASTRUCTURE.md](INFRASTRUCTURE.md#storage-identities-and-policies) records the client safeguards and configuration.

## Logging

Logging requirements:

- use SLF4J in backend and worker
- no `System.out.println`
- include timestamp, level, logger, message, and `requestId` where present
- do not log JWTs, refresh tokens, passwords, raw secrets, or sensitive request bodies
- do not log search terms or URL query strings: since ADR-015 SR-2 (#279), the search text travels only in request bodies, and Nginx's access logs record the path without its query string and neither Nginx server writes a request-scoped error log, because Nginx appends the request line to every error (the access log carries the upstream fields instead), and Tomcat's logging of requests it rejects while parsing is disabled ([ADR-015 D15](adr/ADR-015.md#d15-privacy-logs-and-caching)); the backend already logs no request parameter
- include `videoAssetId` and `encodingJobId` in worker lifecycle logs

Important backend events:

- registration success/failure category
- login success/failure category
- admin upload accepted/rejected
- raw object stored
- encoding job published
- publication confirm/return/timeout and relay republish with job/asset IDs; distinguish committed QUEUED pending publication from a rejected upload
- raw compensation success/failure (WARN on failure), without secret-bearing diagnostics
- HLS authorization failure (request ID and asset ID, never the token) and HLS storage read failure
- progress save failure (a successful save is not logged per request; it would be one line every 10 seconds per viewer)
- admin retry requested

Important worker events:

- job received
- status transition to `PROCESSING`
- FFprobe success/failure
- FFmpeg success/failure
- HLS upload success/failure
- status transition to `READY` or `FAILED`
- temp cleanup success/failure
- duplicate/stale attempt skipped and poison message dead-lettered
- startup orphan marked FAILED `WORKER_INTERRUPTED`, attempt cleanup outcome and bytes freed from temp sweep
- one event per attempt-prefix/manual object deletion, with IDs and safe outcome
- DB-outage retries with capped backoff delays, separate from process deadline/resource-cap failure

## Metrics

MVP metrics come from Spring Boot Actuator plus simple application counters when practical.

Required metric categories:

- HTTP request count and latency
- auth failure count
- upload accepted/rejected count
- encoding job queued count
- encoding job `READY`/`FAILED` count
- encoding duration
- worker active job count
- progress save count and failure count (the HTTP request metrics of the progress endpoint)
- search latency

Metrics do not require Prometheus in MVP.

Metric categories are targets; implementation priority follows feature priority.

## Failure Visibility

The worker records encoding failures with `encodingJobId` and `videoAssetId`. The planned admin asset view in Issue 9.1
(#168) will expose these failures through the episode-scoped projection.

Required failure fields:

- video asset ID
- current status
- latest job attempt
- failure code and safe failure reason
- queued, started, and finished timestamps
- retry eligibility: newest `(created_at, id)` asset of its episode and FAILED only; superseded rows are historical, may reference purged objects, and must be labelled accordingly in the admin view

The planned `VideoAssetAdmin` projection carries `id`, `status`, `latestAttempt`, `failureCode`, `failureReason`,
`queuedAt`, `startedAt`, `finishedAt`, `retryEligible` and `superseded` ([ADR-011 D17](adr/ADR-011.md#contract-reconciliation-d15-d18)).
Its server computes `retryEligible` and `superseded` using all assets of the episode before paginating the response.

Failure messages shown in UI must be safe summaries. Stack traces stay in server logs only.

Redaction rule (ADR-011 D18): `video_assets.failure_reason` and `encoding_jobs.error_message` store only the failure code name, at most 32 ASCII characters. They never store free text, local paths, object keys, host names or FFmpeg/FFprobe output. The planned admin response maps the code to the fixed message below and maps an unknown stored value to `INTERNAL_ERROR`. Viewer-facing screens show neither the code nor the message. Bounded diagnostics stay in the worker logs with `encodingJobId` and `videoAssetId`.

| Failure code | Safe message shown to admins |
|---|---|
| `PROBE_FAILED` | The file could not be read as a video. Check that it is a complete, valid video file, then upload it again. |
| `PROBE_TIMEOUT` | Reading the file's metadata took too long. Try again; if it fails again, re-encode the source file. |
| `UNSUPPORTED_MEDIA` | The file has no usable video stream, or contains a stream that is not supported, such as bitmap subtitles or an unsupported codec. Remux it without those streams, then upload it again. |
| `MEDIA_LIMIT_EXCEEDED` | The video exceeds a configured limit: duration, resolution, stream count, subtitle track size or encoded output size. Upload a version within the limits. |
| `ENCODE_FAILED` | Encoding failed or produced incomplete output. Try again; if it fails again, re-encode the source file. |
| `ENCODE_TIMEOUT` | Encoding exceeded its time limit. Try again when the server is less busy. |
| `INSUFFICIENT_DISK` | The server did not have enough free disk space. Free some space, then try again. |
| `STORAGE_ERROR` | Object storage was unavailable during processing. Try again. |
| `WORKER_INTERRUPTED` | The worker stopped while processing this video. Try again. |
| `INTERNAL_ERROR` | An unexpected processing error occurred. Try again; if it persists, check the worker logs for this asset. |

"Try again" means the admin retry (Sprint 9); before it exists, upload the file again.

Sprint 5 fixes the worker failure-code enum ([ADR-010 D28](adr/ADR-010.md#sprint-5-worker-media-decisions-d25-d28)): `PROBE_FAILED`, `PROBE_TIMEOUT`, `UNSUPPORTED_MEDIA`, `MEDIA_LIMIT_EXCEEDED`, `ENCODE_FAILED`, `ENCODE_TIMEOUT`, `INSUFFICIENT_DISK`, `STORAGE_ERROR`, `WORKER_INTERRUPTED` and `INTERNAL_ERROR`. ADR-011 D18 adopts it with the messages and redaction rule above (#107). A DB outage at claim/finish keeps retrying in-process with capped backoff delays regardless of outage duration; it is never a media FAILED or DLQ reason. QUEUED age alone is not evidence of a stuck job. `published_at NULL` on QUEUED means relay pending; queued/started/finished times and publication outcomes support diagnosis. Do not log uncapped FFmpeg output, tokens, storage credentials or sensitive request bodies.

## Correlation

MVP uses `X-Request-ID`.

- Nginx replaces the client header with `$request_id`, forwards that value to the backend and returns it once on
  public responses, including edge errors. It hides the upstream response header.
- Before multipart, CORS and security checks the backend reuses a header matching `[A-Za-z0-9._-]{1,64}` or
  generates a UUID. It returns `X-Request-ID` and uses that value for `ApiError.requestId`.
- The backend log pattern includes `[requestId=%X{requestId}]`. Servlet REQUEST, ASYNC and ERROR dispatches
  bind the same request attribute to the MDC. MVC and auth-state tasks carry only that MDC key. Each scope
  restores the previous value on exit. Requests rejected before the servlet filters run have only edge correlation.
- Correlation adds no per-segment or progress-save success events. Auth event categories and consumption of the
  optional AMQP header by the worker are separate parts of #139.
- Worker logs include `encodingJobId` and `videoAssetId`.
- Queue payloads include `encodingJobId` and `videoAssetId`.
- The versioned IDs-only envelope is `{schemaVersion: 1, encodingJobId, videoAssetId, attempt}`; optional `x-request-id` is an AMQP header, not a Java class/type header. [ADR-010](adr/ADR-010.md#message-consumer-and-recovery-d18-d21) is the schema/claim/ack authority; backend and worker parse the same golden fixture in implementation tests.

### Encoding queue (ADR-010 D29–D36)

Correlate the job ID, asset ID, attempt and fixed dispatch, confirm, claim, finish or reconciliation outcome.
Use `encoding_waiting.eligible_seconds` for p50, p95 and maximum eligible wait, and compare effective with
base priority for promotions. Count held separately. A public health check or an empty disk ledger cannot
establish writer quiescence. A heartbeat older than `ENCODING_STALE_SECONDS` raises a reconciliation warning.
Never log ownership values, credentials, object keys, paths, filenames or broker bodies. The admin projection
uses the D28 safe mapping, including INTERNAL_ERROR for unrecognized stored errors. No automatic retry.

## Dashboards

No Grafana dashboard is required for MVP.

Admin UI must still show:

- uploaded assets
- encoding status
- failure reason
- retry action when eligible

## Deferred Observability

Deferred until MVP is stable:

- Prometheus
- Grafana
- Loki
- distributed tracing
- alerting rules
- long-term log aggregation

## Smoke Evidence

Before demo readiness, collect evidence for:

- Nginx serves frontend
- Nginx proxies `/api/v1/health`
- backend health is healthy
- worker starts and confirms FFmpeg/FFprobe availability
- RabbitMQ is reachable
- MinIO buckets exist
- PostgreSQL migrations applied
- HLS manifest and segment requests use correct MIME types
