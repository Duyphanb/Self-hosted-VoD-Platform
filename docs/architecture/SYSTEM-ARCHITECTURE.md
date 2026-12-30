# System Architecture

Status: Frozen for MVP implementation

## Architecture Decision Summary

The VoD Platform is a modular monolith plus worker system.

- `backend` is the Spring Boot core API and owns business workflows.
- `worker` is a separate runtime for media processing only.
- `frontend` is the React web client served through Nginx in the MVP runtime.
- PostgreSQL is the source of truth for domain data.
- No cache service is deployed (#234). PostgreSQL serves search and all durable user state, including playback progress ([ADR-011 D9](adr/ADR-011.md#playback-progress-d9-d14)).
- RabbitMQ is used only for asynchronous video encoding jobs.
- MinIO is private object storage for raw video and generated HLS artifacts.
- Nginx is the single public edge for local Compose and VPS runtime traffic.

This is not a microservices architecture. Backend and worker are separate runtimes inside one modular system, not independently owned services.

## Frozen HLS Delivery Path

MVP HLS delivery uses one path only:

```text
Browser
  -> Nginx /hls/*
  -> backend HLS authorization/proxy endpoint
  -> MinIO private HLS object
```

Rules:

- Nginx is the public edge for HLS requests and forwards them to backend.
- Backend validates the JWT and episode/video access for HLS playlist and segment requests.
- Backend reads the HLS object from MinIO and streams it back through Nginx.
- The frontend HLS player must send the same bearer access token on HLS requests, in the `Authorization` header only. It is hls.js only, with no native HLS playback; [ADR-011](adr/ADR-011.md) defines token refresh during playback and the player behaviour.
- No public MinIO, direct object-storage, signed URL, or presigned playback path exists in MVP.

This path favors security and clarity over maximum streaming throughput. It is acceptable for the single-quality MVP and single VPS target.

## Runtime View

```text
Browser
  |
  v
Nginx
  |-- /                  -> frontend static app
  |-- /api/v1/*          -> backend JSON API
  |-- /hls/*             -> backend HLS proxy

backend
  |-- PostgreSQL         -> users, titles, episodes, playback, jobs, ratings
  |-- RabbitMQ           -> encoding job publish
  |-- MinIO              -> raw upload and HLS read proxy

worker
  |-- RabbitMQ           -> encoding job consume
  |-- PostgreSQL         -> status and metadata update
  |-- MinIO              -> read raw video, write HLS artifacts
  |-- FFprobe            -> media metadata extraction
  |-- FFmpeg             -> single-quality HLS generation
```

## Module Boundaries

| Module | Responsibility | Must Not Own |
|---|---|---|
| `frontend` | Routing, UI state, auth guards, playback UI, admin screens | Business authorization decisions |
| `backend` | Auth, RBAC, catalog APIs, upload orchestration, queue publish, HLS authorization/proxy, progress APIs | FFmpeg execution |
| `worker` | Queue consume, media probing, single-quality HLS transcoding, HLS upload, status transitions | User-facing APIs |
| `deploy` | Compose, Nginx, runtime wiring, local/VPS config | Application business logic |
| `docs` | Requirements, architecture, testing, deployment decisions | Generated implementation output |

## Backend Internal Modules

Backend modules (implemented unless marked planned):

- `auth`: registration, login, refresh, logout, current user
- `user`: profile and account metadata
- `catalog`: franchise, title, episode, genre, people, credits and aliases
- `upload`: video upload validation and raw object storage
- `encoding`: video asset status and job publication. Admin retry is planned for [Issue 9.3](../requirements/BACKLOG.md#issue-93-backend-encoding-retry-api).
- `playback`: playback info and access checks
- `stream`: authenticated HLS playlist/segment proxy
- `progress` saves and reads playback positions, applies completion rules and tracks progress generations.
  It supports Continue Watching, history reads and deletion, restart, marking an episode watched or unwatched
  and hiding a title from Continue Watching under [ADR-022](adr/ADR-022.md).
- `library` provides tracking statuses, the library list, personal ratings, statistics and private custom lists
  under [ADR-022](adr/ADR-022.md). It depends on `catalog` and `progress`. Neither module depends on `library`.
- `search` implements PostgreSQL name tiers, full-text search, typo fallback and name-only title suggestions.
  Catalogue writes keep the search-owned name and document tables current. The similar titles API (#359) uses
  local genre and credit assignments and hydrates catalogue cards in one snapshot. The personal Home row
  uses the authenticated viewer’s signals under [ADR-015](adr/ADR-015.md) (#368, #369).
- `shared`: API error model and `ApiException`, generic API exception handling, the single app-wide `Clock`, reusable validation constraints; no JPA or security; feature modules may depend on it, and it depends on no feature module
- `common`: Spring Boot assembly module: application entry point, configuration, Flyway migration scripts, health endpoints and full-context integration tests; it depends on each implemented backend module

The `shared` module and the assembly role of `common` were approved by the repository owner on 2026-10-18 (#113).

## Worker Internal Modules

Implemented worker modules:

- `queue`: versioned IDs-only RabbitMQ consumer, prefetch 1, AUTO acknowledgement after terminal persistence and poison DLQ routing
- `probe`: FFprobe command execution and result parsing
- `transcode`: FFmpeg single-quality HLS command construction and execution
- `storage`: MinIO read/write operations for raw and HLS assets
- `status`: direct JDBC status updates and failure recording in PostgreSQL
- `cleanup`: owned temp cleanup per job/startup and failed/lost-finish/orphan attempt-prefix cleanup

Worker concurrency is fixed at 1 for MVP.

Exactly one worker replica may run, with no overlap on recreation. Listener startup follows temp sweep and conditional failure of orphaned PROCESSING pairs. [ADR-010](adr/ADR-010.md) defines claim/finish, deadlines, recovery and topology. Catalog obtains derived `videoStatus` through a catalog-defined port or set-based SQL, avoiding an encoding/catalog dependency cycle and N+1 reads; the worker does not write `titles`.

## Primary Data Flows

### Upload And Queue

1. Admin submits a video upload to `/api/v1/admin/episodes/{episodeId}/video`.
2. Nginx streams video unbuffered. P17 also streams the two [subtitle multipart operations](INFRASTRUCTURE.md#upload-transport) without spooling under a separate 1,114,112-byte ceiling. For video the backend authorizes headers before parsing, reserves disk in the shared ledger before parsing ([ADR-016](adr/ADR-016.md) D5, refusal is 503 `UPLOAD_CAPACITY_UNAVAILABLE`), spools to dedicated temp disk and validates size, non-empty file, declared MIME and signature family.
3. Backend generates a new asset ID and stores `{titleId}/{videoAssetId}.{ext}` in private `vod-raw`, streaming with known length.
4. In one transaction serialized per episode (episode row lock), insert the new asset and attempt-1 job as `QUEUED`, with `published_at NULL`. The partial unique in-flight index rejects a concurrent loser with 409 `VIDEO_UPLOAD_IN_PROGRESS`; an uncommitted failure compensates only this request's raw key.
5. Commit before publishing the version-1 IDs-only persistent message with mandatory/returns and correlated confirms; set `published_at` on confirm without rewriting status.
6. Return `202 Accepted` even if publication fails; the backend relay republishes unpublished QUEUED jobs after the grace window. UPLOADED is reserved; QUEUED has no age timeout.

### Encoding

1. Worker consumes one RabbitMQ job.
2. Worker validates IDs/latest attempt and conditionally claims the QUEUED job/asset pair in a short JDBC transaction. Duplicates/older valid attempts are skipped and acknowledged; malformed/version/ID mismatches go to DLQ.
3. Worker reads the raw object from MinIO into worker temp storage.
4. Worker runs restricted FFprobe with metadata caps and a process deadline.
5. Worker runs restricted FFmpeg with a duration-derived deadline and generates one HLS variant, then deletes its downloaded raw copy.
6. Worker uploads `master.m3u8` and `.ts` segments under `video-assets/{videoAssetId}/attempt-{n}/` in private `vod-hls`.
7. Worker conditionally finishes both PROCESSING rows to `READY` (HLS keys/metadata) or `FAILED` (safe code) in one JDBC transaction, then AUTO-acks. No transaction spans media work. DB outages retry in-process; failed/lost-finish prefixes and temp files are cleaned best effort.

### Playback And Progress

1. User requests `/api/v1/episodes/{episodeId}/playback`.
2. Backend verifies JWT and title/episode visibility first (404), then queries current: greatest `(created_at, id)` READY asset. No current returns 409 `VIDEO_NOT_READY`.
3. Backend returns playback metadata, resume position, and canonical HLS manifest path under `/hls/*`.
4. Frontend player requests the manifest and segments through Nginx, sending the bearer token.
5. Backend authorizes each HLS request against the visible title/episode and current READY asset, returning 404 for non-current IDs, and derives storage keys from the stored attempt master key. A replacement may interrupt an old stream.
6. Frontend sends progress to `/api/v1/episodes/{episodeId}/progress` every 10 seconds while playing, and on pause, seek, end and page hide.
7. Backend commits each update to PostgreSQL before responding: a forward-only upsert of `playback_progress` plus the `watch_history` write, with the position clamped to the current asset and `finished` derived by the server ([ADR-011 D9-D12](adr/ADR-011.md#playback-progress-d9-d14)).

## Consistency Model

- PostgreSQL is authoritative for users, roles, catalog data, playback progress, watchlist, history, ratings, video assets, and encoding jobs.
- RabbitMQ is the only encoding job handoff between backend and worker.
- MinIO stores raw and HLS media objects; object keys are referenced from PostgreSQL.
- Encoding is asynchronous; an uploaded video is not playable until status is `READY`.
- `encoding_jobs` is the durable handoff record (`published_at` outbox); DB commit precedes RabbitMQ publish and delivery is at-least-once. Paired conditional transitions prevent status regression and duplicate encoding.
- Current/newest are derived per [ADR-010](adr/ADR-010.md); `videoStatus` stays READY while a working current exists, even when a replacement is pending/failed. Retry accepts only newest FAILED; archive keeps media. Minimal automatic compensation and manual superseded purge follow that ADR.

## API Boundary

Public browser traffic uses only:

- Nginx `/` for the frontend app
- Nginx `/api/v1/*` to backend JSON APIs
- Nginx `/hls/*` to backend HLS proxy

The frontend must not call PostgreSQL, RabbitMQ, MinIO, or internal Docker service URLs.

## Constraints

- No microservices split for MVP.
- No Kafka, Elasticsearch, Kubernetes, DRM, live streaming, payments, or learned or collaborative recommendation engine scope; rule-based discovery rows without scores are in scope ([ADR-015](adr/ADR-015.md), owner decision of 2026-11-25).
- No multi-quality HLS in MVP.
- No presigned upload or presigned playback URLs in MVP.
- No implementation code in architecture batches.

## MVP Freeze

This architecture is frozen for MVP implementation. Future changes must update the affected architecture docs and ADRs in the same bounded task.
