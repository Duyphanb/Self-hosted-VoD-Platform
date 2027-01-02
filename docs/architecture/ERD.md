# Entity Relationship Design

Status: Frozen for MVP implementation

## Scope

> **[ADR-019](adr/ADR-019.md) amendment.** P17 binds the reviewed set and anchors to asset, attempt and revisions. S5 adds activation checks. At #377 store versioned marker drafts and confirmed sets independently with D7 provenance. No existing migration changes.

This ERD is the MVP schema baseline. It supports auth, RBAC, movie metadata, upload, encoding, playback, search, library tracking, history, progress, and rating. Flyway V12 replaced the watchlist with [library tracking statuses](#library-and-tracking-adr-022) under [ADR-022](adr/ADR-022.md).

Out of scope for this ERD:

- comments
- payments
- recommendations
- multi-quality HLS variants
- subtitles (see ADR-019 and V26 below)
- analytics dashboards

## Naming And Types

- Table and column names use `snake_case`.
- Primary keys use `uuid` unless noted otherwise.
- Timestamps use `timestamptz`.
- Schema changes are managed through Flyway only.
- Existing committed migrations must not be edited.
- CI enforces this: it fails a change that edits, renames or deletes a committed migration, validates Flyway migration naming, and compares the migrated schema with `deploy/tests/schema-snapshot.sql` on a digest-pinned PostgreSQL image. A pull request that adds a migration regenerates the snapshot with `python3 deploy/tests/schema-snapshot.py --update` (Docker required) and commits it.
- API responses use DTOs, not JPA entities.

## Status Values

Status values must match the domain glossary.

| Entity | Column | Values |
|---|---|---|
| `users` | `status` | `ACTIVE`, `DISABLED` |
| `titles` | `status` | `DRAFT`, `PUBLISHED`, `ARCHIVED` |
| `titles` | `content_type` | `MOVIE`, `TV_SEASON`, `OVA`, `ONA`, `SPECIAL` |
| `episodes` | `status` | `DRAFT`, `PUBLISHED`, `ARCHIVED` |
| `video_assets` | `status` | `UPLOADED`, `QUEUED`, `PROCESSING`, `READY`, `FAILED`, `CANCELLED` |
| `encoding_jobs` | `status` | `QUEUED`, `PROCESSING`, `READY`, `FAILED`, `CANCELLED` |

`encoding_jobs.status = READY` means the job completed successfully and the linked video asset has HLS output; it is playable only while it is the episode's current asset ([ADR-010](adr/ADR-010.md)).

### Asset and job lifecycle

Per [ADR-010](adr/ADR-010.md), insert a new asset and attempt-1 job together as `QUEUED` after raw storage. `UPLOADED` is reserved (retained in the enum, CHECK and in-flight index), not a committed upload state. QUEUED means the durable job is waiting; broker publication may be pending (`published_at IS NULL`).

```mermaid
stateDiagram-v2
    [*] --> QUEUED: raw stored, asset and job committed
    QUEUED --> PROCESSING: conditional paired claim
    QUEUED --> FAILED: disk reservation refused past the wait bound (ADR-016 D6, planned)
    QUEUED --> CANCELLED: admin wins before claim
    PROCESSING --> CANCELLED: stop reconciled by fenced writer
    PROCESSING --> READY: conditional paired finish and HLS keys
    PROCESSING --> FAILED: safe failure or startup WORKER_INTERRUPTED
    FAILED --> QUEUED: newest asset only, new job attempt
```

See [ADR-010 D29–D36](adr/ADR-010.md#sprint-9b-amendment-for-394-d29d36). Only a new attempt can
retry the newest FAILED asset. QUEUED can fail on capacity refusal. A cancellation is terminal and keeps
RAW. A stop request or stale heartbeat keeps the PROCESSING slot until reconciliation. Startup recovery
requires a non-overlapping predecessor that has stopped. No QUEUED timeout or timed lease takeover.

Newest uses the greatest `(created_at, id)` per episode for operational status and retry only.
V36 binds current media to `episodes.active_video_asset_id`. The release view checks the exact
approval. Only the newest FAILED asset is retryable. A candidate has no timeline. A retained asset
has a timeline and is neither retired nor active. See [ADR-013 D7](adr/ADR-013.md).

Assign asset `created_at` inside the asset/job insert transaction, after the raw PUT and acquisition of the per-episode row lock, never at asset ID generation or request start. This keeps overlapping uploads ordered by the serialized insert when deriving newest.

## Logical ERD

```mermaid
erDiagram
    users ||--o{ user_roles : has
    roles ||--o{ user_roles : assigned
    users ||--o{ refresh_tokens : owns
    users ||--o{ auth_sessions : signs_in
    users ||--o{ studio_editor_drafts : owns
    auth_sessions o|--o{ refresh_tokens : rotates

    titles ||--o{ title_genres : categorized
    genres ||--o{ title_genres : used_by
    titles ||--o{ title_credits : credited
    people ||--o{ title_credits : contributes
    titles ||--o{ episodes : contains
    episodes ||--o{ video_assets : has
    video_assets ||--o{ encoding_jobs : processed_by

    users ||--o{ playback_progress : tracks
    episodes ||--o{ playback_progress : tracked_for
    users ||--o{ library_entries : tracks
    titles ||--o{ library_entries : tracked_as
    users ||--o{ continue_watching_hidden : hides
    titles ||--o{ continue_watching_hidden : hidden_as
    users ||--o| progress_generations : fences
    users ||--o{ watch_history : watches
    episodes ||--o{ watch_history : watched_as
    users ||--o{ ratings : rates
    titles ||--o{ ratings : rated_as
```

## Tables

### `users`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | User ID |
| `email` | varchar(320) | unique, not null | Login identifier |
| `password_hash` | varchar(255) | not null | BCrypt hash |
| `display_name` | varchar(100) | not null | Public display name |
| `status` | varchar(20) | not null, check | `ACTIVE`, `DISABLED` |
| `auth_epoch` | integer | not null, default 0 | JWT session version for account-wide revocation |
| `created_at` | timestamptz | not null | Creation timestamp |
| `updated_at` | timestamptz | not null | Last update timestamp |

Indexes:

- unique `ux_users_email` on `email`
- unique `ux_users_email_identity` on `lower(email)` using the database collation; lookup uses the identical expression. Original spelling is retained. No dot/plus-tag folding. See [ADR-008](adr/ADR-008.md).
- `ix_users_status` on `status`

### `roles`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | smallserial | PK | Role ID |
| `name` | varchar(50) | unique, not null | `ROLE_USER`, `ROLE_ADMIN` |

Indexes:

- unique `ux_roles_name` on `name`

### `user_roles`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `user_id` | uuid | PK, FK -> `users.id` on delete cascade | User |
| `role_id` | smallint | PK, FK -> `roles.id` restrict delete | Role |

Constraints:

- primary key: (`user_id`, `role_id`)

### `auth_sessions`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Session ID (`sid` in JWT) |
| `user_id` | uuid | FK -> `users.id` on delete cascade, not null | Owner |
| `created_at` | timestamptz | not null | Sign-in timestamp |
| `expires_at` | timestamptz | not null | Absolute expiry across all rotations |
| `revoked_at` | timestamptz | null | First revocation timestamp |

Indexes cover `(user_id, created_at, id)` for the session cap and `(LEAST(expires_at, revoked_at), id)` for pruning.

### `refresh_tokens`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Token record ID |
| `user_id` | uuid | FK -> `users.id` on delete cascade, not null | Owner |
| `token_hash` | varchar(255) | unique, not null | Hash only |
| `session_id` | uuid | FK -> `auth_sessions.id` on delete cascade, nullable | Null only for legacy rows |
| `expires_at` | timestamptz | not null | Expiration |
| `revoked_at` | timestamptz | null | Revocation timestamp |
| `created_at` | timestamptz | not null | Creation timestamp |

Indexes:

- unique `ux_refresh_tokens_token_hash` on `token_hash`
- `ix_refresh_tokens_user_id` on `user_id`
- `ix_refresh_tokens_expires_at` on `expires_at`
- `ix_refresh_tokens_session_id` on `session_id`

### video_assets.chapter_candidates

V38 adds nullable JSONB of at most 128 KiB, written only on worker completion for the matching job and
attempt. Null means no collection. The result records jobId, attempt, status, ordered chapters and timing
provenance when mapped. Only FOUND has points. Other outcomes are NONE, UNAVAILABLE, LIMIT, TIMEOUT,
INVALID or UNMAPPED. Keep until controlled asset purge. Never backfill or return raw probe output.

### video_marker_sets

V38 stores one optional row per video asset and READY attempt. A missing row has revision zero.
The monotonically increasing edit revision protects writes and activation. A separate confirmed revision
tracks the effective snapshot. A draft does not replace the last confirmed value. Bound each JSONB
snapshot to 128 KiB. OWN wins over carried, including an empty object with an empty chapters array.
A carry also records the immediate source asset, attempt and confirmed revision. Keep asset IDs immutable.
Retention follows the asset. Restore these rows, the asset/job pair and the matching HLS manifest together.

### `studio_editor_drafts`

V35, [ADR-013 D19](adr/ADR-013.md#d19-private-editor-drafts). One row per admin and canonical slot.

| Column | Type | Constraints | Purpose |
|---|---|---|---|
| `user_id` | uuid | PK, FK -> `users.id` on delete cascade | Owner from the authenticated principal |
| `slot` | varchar(128) | PK, nonempty | Form and target, with parent ID where needed |
| `version` | bigint | not null, default 0, nonnegative | Independent draft version, retained on discard |
| `payload` | jsonb | nullable, object when present | Private typed form data |
| `saved_at` | timestamptz | nullable | UTC database save time |

Require `payload` and `saved_at` to be null together or present together. A stored payload requires a
positive version. A discard clears both fields while
retaining the row and advancing its version. The only ownership link is to `users`. Validate the target
on access without writing catalog, editorial, search or media data. Apply the
[private draft grants](SECURITY.md#private-editor-drafts) on bootstrap and after migration.

### `titles`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Movie ID |
| `title` | varchar(255) | not null | Movie title |
| `slug` | varchar(255) | unique, not null | URL-safe identifier supplied by the admin; routes use `id` |
| `description` | text | not null | Catalog description |
| `release_year` | int | null | Release year |
| `maturity_rating` | varchar(20) | null | Optional content rating; the API accepts `P`, `K`, `T13`, `T16`, `T18` (no DB check) |
| `poster_object_key` | varchar(512) | null | Deferred thumbnail/poster object key |
| `status` | varchar(20) | not null, check | `DRAFT`, `PUBLISHED`, `ARCHIVED` |
| `content_type` | varchar(20) | not null, check | `MOVIE`, `TV_SEASON`, `OVA`, `ONA`, `SPECIAL`; V8 backfilled `MOVIE`, no default. S3 allows other types to be created as drafts; publication of non-`MOVIE` titles is blocked until S4 |
| `part_label` | varchar(100) | null | Optional label for a franchise strip, such as "Season 2" |
| `created_at` | timestamptz | not null | Creation timestamp |
| `updated_at` | timestamptz | not null | Last update timestamp |

Indexes:

- unique `ux_titles_slug` on `slug`
- `ix_titles_status` on `status`
- `ix_titles_release_year` on `release_year`

### `episodes`

The playable unit ([ADR-013 D1](adr/ADR-013.md#d1-hierarchy-and-ownership)). V8 gave every existing title one `PUBLISHED`
episode at ordinal 1 with a new random UUID, and a new `MOVIE` title is created with that episode in the same
transaction.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Episode ID; never the title's UUID |
| `title_id` | uuid | FK -> `titles.id` on delete restrict, not null | Never changes after creation |
| `ordinal` | int | not null, check `ordinal > 0` | Order inside the title |
| `display_label` | varchar(50) | null | Shown label, for example `12`, `12.5`, `SP1`; V8 wrote `1` |
| `name` | varchar(255) | null | Episode name |
| `synopsis` | text | null | Episode synopsis |
| `status` | varchar(20) | not null, check | `DRAFT`, `PUBLISHED`, `ARCHIVED`; always `PUBLISHED` for the episode of a `MOVIE` title |
| `created_at` | timestamptz | not null | Creation timestamp |
| `updated_at` | timestamptz | not null | Last update timestamp |

Constraints:

- unique `ux_episodes_title_ordinal` on (`title_id`, `ordinal`), deferrable, initially immediate

### `genres`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Genre ID |
| `name` | varchar(100) | unique, not null | Genre name, trimmed with whitespace collapsed |
| `slug` | varchar(120) | unique, not null | Derived from `name` with the slug rule in [ADR-009](adr/ADR-009.md). Unique across genres. Assignments use the UUID |

Indexes:

- unique `ux_genres_name` on `name`
- unique `ux_genres_slug` on `slug`

### `title_genres`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `title_id` | uuid | PK, FK -> `titles.id` on delete cascade | Movie |
| `genre_id` | uuid | PK, FK -> `genres.id` restrict delete | Genre |

Constraints:

- primary key: (`title_id`, `genre_id`)

### `people`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Person ID |
| `name` | varchar(255) | not null | Actor or director name; not unique |
| `slug` | varchar(255) | unique, not null | Server-generated from `name` with the slug rule (base at most 240 characters) and a `-2`, `-3`, ... suffix on collision |

Indexes:

- unique `ux_people_slug` on `slug`
- `ix_people_name` on `name`

### `title_credits`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `title_id` | uuid | PK, FK -> `titles.id` on delete cascade | Movie |
| `person_id` | uuid | PK, FK -> `people.id` restrict delete | Person |
| `credit_role` | varchar(20) | PK, check | `ACTOR`, `DIRECTOR` |
| `sort_order` | int | null | Display order |

Indexes:

- `ix_title_credits_person_id` on `person_id`
- `ix_title_credits_role` on `credit_role`

### `video_assets`

One new row per upload, never an upsert. Raw key: `{titleId}/{videoAssetId}.{ext}` (titles kept the movie UUIDs, so older keys have the same shape), with the extension derived from the validated MIME/signature family. HLS keys are attempt scoped: `video-assets/{videoAssetId}/attempt-{n}/master.m3u8` and sibling `segments/*.ts`; HLS fields are written only in the READY transaction. Public HLS URLs do not contain the attempt.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Video asset ID |
| `episode_id` | uuid | FK -> `episodes.id` on delete restrict, not null | Owning episode |
| `raw_bucket` | varchar(100) | not null | MinIO raw bucket |
| `raw_object_key` | varchar(512) | not null | Raw video object key |
| `hls_bucket` | varchar(100) | null | MinIO HLS bucket |
| `hls_master_object_key` | varchar(512) | null | Master playlist object key |
| `status` | varchar(20) | not null, check | `UPLOADED`, `QUEUED`, `PROCESSING`, `READY`, `FAILED`, `CANCELLED` |
| `duration_seconds` | int | null | Source media duration from FFprobe (ADR-010 D26) |
| `width` | int | null | Source display width from FFprobe (coded size swapped for a 90/270-degree rotation); not the HLS output size |
| `height` | int | null | Source display height from FFprobe (coded size swapped for a 90/270-degree rotation); not the HLS output size |
| `codec` | varchar(100) | null | Source primary video codec from FFprobe; the HLS output is always H.264 (ADR-010 D27) |
| `bitrate` | int | null | Source container bitrate (FFprobe `format.bit_rate`), if available; not the HLS output bitrate |
| `failure_reason` | text | null | ADR-010 D28 failure code name only (at most 32 ASCII characters), never free text; safe messages are in [OBSERVABILITY.md](OBSERVABILITY.md#failure-visibility) |
| `created_at` | timestamptz | not null | Creation timestamp |
| `updated_at` | timestamptz | not null | Last update timestamp |

Indexes:

- `ix_video_assets_episode_id` on `episode_id`
- `ix_video_assets_episode_ready` on (`episode_id`, `created_at` DESC, `id` DESC) where `status = 'READY'`
- `ix_video_assets_status` on `status`
- unique `ux_video_assets_raw_object` on (`raw_bucket`, `raw_object_key`)
- unique `ux_video_assets_hls_master` on (`hls_bucket`, `hls_master_object_key`) where `hls_master_object_key` is not null
- unique partial `ux_video_assets_episode_in_flight` on `episode_id` where `status IN ('UPLOADED', 'QUEUED', 'PROCESSING')` (V8). Match this index name to 409 `VIDEO_UPLOAD_IN_PROGRESS`; compensate the losing request's raw object.
- `current_episode_assets` provides the activated non-retired READY tuple per episode.

### `encoding_jobs`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Job ID |
| `video_asset_id` | uuid | FK -> `video_assets.id` on delete cascade, not null | Target asset |
| `status` | varchar(20) | not null, check | `QUEUED`, `PROCESSING`, `READY`, `FAILED`, `CANCELLED` |
| `attempt` | int | not null, check `attempt >= 1` | Starts at 1 per asset; increments on retry |
| `error_message` | text | null | ADR-010 D28 failure code name only, as `video_assets.failure_reason` |
| `queued_at` | timestamptz | not null | Queue timestamp |
| `published_at` | timestamptz | null, no default | V5: confirmed broker publication; NULL means pending for a QUEUED job |
| `started_at` | timestamptz | null | Worker start timestamp |
| `finished_at` | timestamptz | null | Completion timestamp |
| `base_priority` | smallint | 0..2, default 1 | LOW, NORMAL, HIGH |
| `held` | boolean | default false | Excluded from dispatch |
| `revision` | bigint | nonnegative, default 0 | Admin compare-and-set |
| `eligible_ms`, `eligible_since` | bigint | accrued >= 0, nullable start | Accrued and open-clock start in ms |
| `claim_id`, `worker_incarnation` | uuid | nullable | Worker-only ownership evidence |
| `heartbeat_at`, `stop_requested_at`, `reconciled_at` | timestamptz | nullable | Liveness, stop intent, cancellation proof |

Indexes:

- `ix_encoding_jobs_video_asset_id` on `video_asset_id`
- `ix_encoding_jobs_status` on `status`
- unique `ux_encoding_jobs_asset_attempt` on (`video_asset_id`, `attempt`)
- V31 unique `ux_encoding_one_writer` on a constant for PROCESSING and `ix_encoding_waiting` on (`queued_at`, `id`) for QUEUED.

### `encoding_queue_control` and `encoding_waiting`

V32 adds deferred constraint triggers on both tables. A PROCESSING to FAILED transition requires
the matching failed pair, latest attempt, claim, worker incarnation and a consistent failure code at commit.

V31 adds exactly one control row keyed by `singleton=true`. The three independent flags are `paused`,
`disk_paused` (mirrors the media domain) and `backup_blocked`. Gate transitions update `revision`, `open_ms`
and `changed_at`. The selector stores `aging_seconds`, `dispatch_job_id` (nullable FK, ON DELETE SET NULL),
`dispatch_generation` and `dispatch_at`. The view ranks the eligible pairs globally by effective tier, job time
and UUID. V33 samples one clock value per ranking after dispatch or claim obtains its locks. A held job has
no rank. A scheduled relay reconsiders nominations even after a broker confirm.

Issue 4.3 implements the [V5 specification](adr/ADR-010.md#v5-migration-specification-d11-d16-d17-d24): nullable `published_at` and the one-in-flight asset index only. Existing QUEUED rows remain NULL for relay. Detect duplicate in-flight movies and stop for explicit repair; do not silently change data. At V5 the schema has 32 named `ux`/`ix` indexes, with 15 tables, 53 constraints, 17 FKs and 9 CHECKs unchanged. CI now compares the whole migrated schema with the committed snapshot (#118) instead of these counts. No migration is added by this docs change.

### `playback_progress`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `user_id` | uuid | PK, FK -> `users.id` on delete cascade | User |
| `episode_id` | uuid | PK, FK -> `episodes.id` on delete restrict | Episode |
| `current_seconds` | int | not null, check `current_seconds >= 0` | Last saved position, clamped by the server to the current asset's duration |
| `duration_seconds` | int | null, check `duration_seconds >= 0` | Duration of the episode's current asset when the row was saved; never the client's value |
| `finished` | boolean | not null default false | Server-derived "counts as watched" flag: the player reported the end (the position is then stored as the duration), or the position reached 90% of the duration. It does not set the resume position |
| `last_played_at` | timestamptz | not null | Server time of the last accepted update; updates are forward-only on this column |
| `created_at` | timestamptz | not null | Creation timestamp |
| `updated_at` | timestamptz | not null | Last update timestamp |

Indexes:

- `ix_playback_progress_user_last_played` on (`user_id`, `last_played_at` DESC, `episode_id` DESC)

The progress API writes this table directly in one transaction with `watch_history`; there is no buffer ([ADR-011 D9-D12](adr/ADR-011.md#playback-progress-d9-d14)). One row per user and episode survives a video replacement. No migration is added by this decision.

### `watch_history`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | History item ID |
| `user_id` | uuid | FK -> `users.id` on delete cascade, not null | Owner |
| `episode_id` | uuid | FK -> `episodes.id` on delete restrict, not null | Watched episode |
| `started_at` | timestamptz | not null | First accepted progress update |
| `last_watched_at` | timestamptz | not null | Latest accepted progress update |
| `completed_at` | timestamptz | null | First time a stored progress update was finished. Mark-as-unwatched clears it and the next finished update sets it again ([ADR-022 D7](adr/ADR-022.md#d7-mark-an-episode-watched-or-unwatched)) |

Indexes:

- `ix_watch_history_user_recent` on (`user_id`, `last_watched_at` DESC, `episode_id` DESC), the history list order (ADR-022 D10)
- unique `ux_watch_history_user_episode` on (`user_id`, `episode_id`)

### `ratings`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | uuid | PK | Rating ID |
| `user_id` | uuid | FK -> `users.id` on delete cascade, not null | Owner |
| `title_id` | uuid | FK -> `titles.id` on delete cascade, not null | Rated movie |
| `rating` | int; from the #300 ratings migration numeric(3,1) | not null, check `ratings_rating_check` (`rating >= 1 AND rating <= 5`); from the #300 ratings migration `ck_ratings_rating` (`rating BETWEEN 1.0 AND 10.0`) | The viewer's personal rating, from 1.0 to 10.0 in steps of 0.1 ([ADR-022 D9](adr/ADR-022.md#d9-personal-ratings)); the backend checks a value before the write, because the column rounds a longer one (8.55 to 8.6) without an error |
| `created_at` | timestamptz | not null | Creation timestamp |
| `updated_at` | timestamptz | not null | Last update timestamp |

Constraints and indexes:

- unique `ux_ratings_user_title` on (`user_id`, `title_id`)
- `ix_ratings_title_id` on `title_id`

## Search Design

Search follows [ADR-015](adr/ADR-015.md). Flyway V9 (SR-1) dropped `titles.search_vector`, which no code ever wrote, and its GIN index; catalog tables carry no search column. Search owns `title_search_names` and `title_search_documents`, which application code rebuilds from the catalog sources in each catalog write transaction under the catalog-write lock, and which a startup reconciler repairs before the backend serves requests. There are no database triggers. See [search and aliases](#search-and-aliases-adr-015).

## Deletion Rules

- Movie delete in API means archive: set `titles.status = 'ARCHIVED'`.
- Hard delete is not part of MVP user/admin flow.
- User-owned records are scoped by authenticated user ID.
- Deleting a `users` row cascades to auth sessions, refresh tokens, private editor drafts, playback progress, watch history, ratings,
  library entries, Continue Watching hide rows, and progress generations. The future custom lists slice adds
  cascading deletion for lists and their items.
- A viewer deletes their own history and progress for one episode, one title or everything, and restarts a title by
  deleting only its progress ([ADR-022 D6](adr/ADR-022.md#d6-history-deletion-and-restart)).
- Media object cleanup is not automatic on movie archive.
- Archiving a movie, or any non-`PUBLISHED` status, keeps the related library entries, watch history, playback progress, and ratings. The same retention applies to custom list memberships when that slice ships. They are hidden from user-facing lists and per-movie endpoints by the movie visibility rule in [SECURITY.md](SECURITY.md#title-and-episode-visibility), and reappear when the movie is restored.

### Media storage lifecycle

- Upload compensates only its own raw PUT if the asset/job transaction does not commit, including the 409 loser. Publish failure after commit retains raw and leaves QUEUED for relay.
- Worker deletes failed/lost-finish/startup-orphan attempt prefixes best effort after the applicable state transaction; temp cleanup runs per job and before listener startup.
- Protect RAW, frames, archives, active versions, candidates and in-flight media. Retire only reviewed inactive retained versions before any authorized HLS removal. Keep DB rows.
- Delete only exact owned raw keys or DB-derived validated attempt prefixes ending in `/`, never bucket roots/current/non-terminal assets. [ADR-010](adr/ADR-010.md#hls-objects-and-cleanup-d22-d23) is the frozen rule; the [deployment runbook](../deployment/README.md#media-purge-and-orphan-audit) defines candidate review, dry-run and orphan audit.

## Content model (ADR-013)

S1 (V7), S2 (V8) and S3 (V11) are delivered. The diagram from [ADR-013](adr/ADR-013.md) (#244) includes the S5 activation relation in V36. Each schema slice adds a Flyway migration and regenerates the snapshot in the same pull request.

```mermaid
erDiagram
    franchises o|--o{ titles : groups
    titles ||--o{ title_genres : categorized
    titles ||--o{ title_credits : credited
    titles ||--o{ episodes : contains
    episodes ||--o{ video_assets : has
    episodes |o--o| video_assets : "activates (V36)"
    video_assets ||--o{ encoding_jobs : processed_by
    episodes ||--o{ playback_progress : tracked_for
    episodes ||--o{ watch_history : watched_as
    titles ||--o{ library_entries : tracked_as
    titles ||--o{ ratings : rated_as
```

**S1, rename only (V7).** `movies`, `movie_genres` and `movie_credits` became `titles`, `title_genres`
and `title_credits`. `title_genres`, `title_credits`, `ratings` and `watchlist_items` use `title_id`,
with renamed constraints and indexes. `video_assets`, `playback_progress` and `watch_history` keep
`movie_id` until S2. All rows and UUIDs are preserved.

**S2, episode cutover (V8).** `titles` gained `content_type` and `part_label`, and the new `episodes` table holds
one `PUBLISHED` episode at ordinal 1 per title. `video_assets`, `playback_progress` and `watch_history` were re-keyed in
place: `movie_id` became `episode_id`, now `ON DELETE RESTRICT` to `episodes`, with row IDs, object keys and timestamps
kept. Their indexes and constraints follow under the new names (`ix_video_assets_episode_id`,
`ux_video_assets_episode_in_flight`, `ux_watch_history_user_episode`), and V8 added `ix_video_assets_episode_ready`,
the view `current_episode_assets` and the progress index on (`user_id`, `last_played_at` DESC, `episode_id` DESC). User
foreign keys keep `ON DELETE CASCADE`.

**S3, franchises (Flyway V11, delivered).**

- New `franchises`: `id` uuid PK, `name` varchar(255) not null, `slug` varchar(255) unique not null (ADR-009 slug rule), `description` text null, `poster_object_key` varchar(512) null, `status` (`DRAFT`, `PUBLISHED`, `ARCHIVED`), `created_at`, `updated_at`.
- `titles` gains `franchise_id uuid` (FK -> `franchises.id` restrict delete) and `franchise_order int` (check `> 0`), both null or both set, with `ux_titles_franchise_order UNIQUE (franchise_id, franchise_order) DEFERRABLE INITIALLY IMMEDIATE`.

**R5b, Browse and Admin/Viewer catalog metadata (P-B1 V16, P20a and S4 V19).**

- P-B1 (Flyway V16) adds nullable `titles.franchise_role varchar(16)`. The check `ck_titles_franchise_role` requires a franchise for a stored role and
  accepts the six values in [ADR-013 D17](adr/ADR-013.md#d17-franchise-part-roles-and-release-order). A null role on
  a member reads as `MAIN`. Existing memberships start with a null stored role.
- S4 (Flyway V19) adds nullable `titles.expected_episode_count integer`, greater than zero and restricted to non-`MOVIE`
  titles. Existing rows start null. See [ADR-013 D16](adr/ADR-013.md#d16-series-navigation-and-expected-episode-count)
  for the presence-aware title PUT and the distinction between planned, visible, playable and completed counts.
- P20a reads the existing genre assignments, current asset, progress, tracking and rating relations. Progress
  groups are computed on read. Bulk episode creation reuses the title lock and `(title_id, ordinal)` constraint and
  checks labels in the transaction, including against archived rows. See [ADR-013 D13](adr/ADR-013.md#d13-migration-cutover-and-rollback)
  for the rollout and evidence required with the new Flyway migrations.

**R4 P24a, first availability (Flyway V18, delivered in #360 before S5).**

- `titles` gains nullable `first_playable_at timestamptz` and `first_playable_source varchar(6)` (`LIVE`, `LEGACY`).
- `episodes` gains nullable `first_playable_at timestamptz`, `first_playable_kind varchar(6)` (`LAUNCH`, `UPDATE`,
  `LEGACY`) and `first_playable_group_id uuid`. Timestamp and source/kind are null or set together. The
  group ID is set exactly for `UPDATE`. One transition for one title shares a group ID and timestamp across
  its first-playable update episodes.
- `ck_titles_first_playable` and `ck_episodes_first_playable` enforce these combinations. The publication
  and READY triggers use `current_episode_assets` in the same transaction as the qualifying write.
- The fenced migration marks currently playable rows `LEGACY` with one observation timestamp. Existing markers
  survive S5 activation seeding and asset changes. See
  [ADR-015 D20](adr/ADR-015.md#d20-first-availability-and-the-home-availability-read) for the viewer rules and
  [ADR-013 D13](adr/ADR-013.md#d13-migration-cutover-and-rollback) for rollout and recovery.

<a id="catalog-edit-versions-v34"></a>

**Catalog edit versions (V34).**

[ADR-013 D4](adr/ADR-013.md#d4-order-membership-and-the-multi-episode-guard) defines the changes counted
by each column. All seven are `bigint NOT NULL DEFAULT 0` with a nonnegative check. Zero is the first
observation for pre-existing data and the initial value for a new entity or list.

| Column | Tables | Scope |
|---|---|---|
| `edit_version` | `titles`, `franchises`, `episodes`, `genres`, `people` | The individual row and its editable assignments |
| `episode_order_version` | `titles` | Membership and stored ordinals of this title's episodes |
| `title_order_version` | `franchises` | Membership and stored positions of this franchise's parts |

No identity or relationship changes. Primary key lookups already locate the counters.
`reconcile_subtitle_loss()` advances the affected title or episode version when it withdraws published content.
First-availability timestamps and group IDs stay independent.

**S5, activation (V36 and V37).**

- `episodes` gains `active_video_asset_id uuid` null and `activation_generation bigint NOT NULL DEFAULT 0`, with the foreign key (`id`, `active_video_asset_id`) -> `video_assets` (`episode_id`, `id`), which needs the new unique constraint `asset_episode_identity` on `video_assets` (`episode_id`, `id`).
- `video_assets` gains `timeline_id uuid` null (null until the asset is first activated; every activation sets it: `SAME` copies the active asset's timeline, `NEW` creates one) and `retired_at timestamptz` null (the asset's HLS objects may be gone; it can never be activated or previewed; the purge procedure sets it before deleting objects).
- `playback_progress` gains `timeline_id uuid NOT NULL`, backfilled with the timeline of the episode's seeded active asset.
- Seeding: each episode's current asset (the READY asset with greatest `created_at`, `id`) becomes active with a new timeline and generation 1; every other READY asset is retired, because an earlier manual purge left no record; a preflight stops when a progress row's episode has no READY asset.
- S5 keeps worker lifecycle and media-result writes on encoding rows. Activation fields remain backend-owned.
- `effective_playback_progress` projects zero seconds for a different timeline and preserves completion,
  history and timestamps. The episode locks precede progress generation locks.
- `video_assets.hard_cleanup_required` persists a blocked sidecar overlay independently of a page session.
  `subtitle_tracks.rights_root_id` references `subtitle_rights_roots` by UUID. An episode-scoped root
  survives track replacement and records optional revocation time, actor and reason together.
- V36 uses a transaction-local staging relation in the owned schema, dropped before commit. No TEMP grant.
  V37 preserves V18 markers and enables only activation and publication observations.
  See [SECURITY](SECURITY.md#first-availability-postgresql-privileges-adr-015-r4) for the R4 grant handoff.

**Later, owned by other decisions.** `titles.description` becomes nullable with the metadata foundation of ADR-014 (planned); `title_relations` waits for a consumer; delivered search tables are described below; future metadata, marker and image tables belong to their own ADRs.

## Search and aliases (ADR-015)

Search schema follows [ADR-015](adr/ADR-015.md). Flyway V9 added the SR-1 tables after the ADR-013 title and episode cutover.

**SR-1, aliases and search tables (delivered).**

- New `title_aliases` (catalog):

  | Column | Type | Constraints | Notes |
  |---|---|---|---|
  | `id` | uuid | PK | Alias ID; kept while the alias name is unchanged |
  | `title_id` | uuid | FK -> `titles.id` on delete cascade, not null | Title |
  | `name` | varchar(255) | not null | Trimmed, white space collapsed, no control characters |
  | `locale` | varchar(35) | null | Optional BCP 47 tag |
  | `kind` | varchar(20) | not null, check | `ORIGINAL`, `LOCALIZED`, `ROMAJI`, `NATIVE`, `ENGLISH`, `SYNONYM`, `OTHER` |
  | `created_at` | timestamptz | not null | Creation timestamp |

  Constraint `ux_title_aliases_title_name UNIQUE (title_id, name)`: unique within a title, never globally.
- New `title_search_names` (search, derived):

  | Column | Type | Constraints | Notes |
  |---|---|---|---|
  | `id` | uuid | PK | Row ID |
  | `title_id` | uuid | FK -> `titles.id` on delete cascade, not null in SR-1 | Title the name belongs to |
  | `source` | varchar(20) | not null, check | `DISPLAY_TITLE`, `ALIAS` |
  | `alias_id` | uuid | FK -> `title_aliases.id` on delete cascade, null | Set exactly when `source = 'ALIAS'` |
  | `name` | varchar(255) | not null | Original text, returned as `matchedName` |
  | `exact_key` | text collate `"C"` | not null | NFKC, lower case, white space collapsed; at most 300 code points |
  | `folded_key` | text collate `"C"` | not null | Exact key with Latin diacritics folded and punctuation as spaces |
  | `compact_key` | text collate `"C"` | not null | Folded key without spaces |
  | `index_version` | int | not null | Version of the normalizer and builder that wrote the row |

  B-tree indexes on `exact_key`, `folded_key`, `compact_key`, `title_id` and `alias_id`. The alias index also supports cascading deletes.
- New `title_search_documents` (search, derived): `title_id` uuid PK (FK -> `titles.id` on delete cascade), `document` tsvector not null, `index_version` int not null, `rebuilt_at` timestamptz not null; GIN index on `document`. Built with `pg_catalog.simple` from folded text: display title, part label (from ADR-013 S2) and aliases (weight A), genres and credited people (B), release year (C), the admin's own description (D); only the admin's own values and AniList-origin aliases are included (ADR-015 D11); provider descriptions never are.
- `titles.search_vector` and its GIN index are dropped.
- Every title has its rows whatever its status; visibility applies at query time. SR-1 itself needed no extension; V10 requires `pg_trgm`.

**S3, franchise names (Flyway V11, delivered).** `title_search_names` gains `franchise_id uuid` (FK -> `franchises.id` on delete cascade) and the source `FRANCHISE_NAME`; `title_id` becomes nullable, with a check that exactly one of `title_id` and `franchise_id` is set. One row per franchise, joined to its titles at query time while the franchise is `PUBLISHED`.

**ME-1 (ADR-014, planned).** `title_aliases` gains the provenance columns that ADR-014 defines.

**SR-2, typo fallback (V10, delivered).** The `pg_trgm` extension (version 1.6 in schema `public`) is required and created by `deploy/postgres-init.sh` as the bootstrap superuser before restricted Flyway. V10 does not add a trigram index.

## Library and tracking (ADR-022)

Delivered for P03 in Flyway V12 (PR #334, [ADR-022](adr/ADR-022.md)). The library pull request also regenerates
the schema snapshot. The ratings and custom lists migrations belong to their respective later slices, described
below.

```mermaid
erDiagram
    users ||--o{ library_entries : tracks
    titles ||--o{ library_entries : tracked_as
    users ||--o{ continue_watching_hidden : hides
    titles ||--o{ continue_watching_hidden : hidden_as
    users ||--o| progress_generations : fences
    users ||--o{ custom_lists : "keeps (P-CL1 planned)"
    custom_lists ||--o{ custom_list_items : "holds (P-CL1 planned)"
    titles ||--o{ custom_list_items : "listed_in (P-CL1 planned)"
```

- New `library_entries` (library):

  | Column | Type | Constraints | Notes |
  |---|---|---|---|
  | `user_id` | uuid | PK, FK -> `users.id` on delete cascade | Viewer |
  | `title_id` | uuid | PK, FK -> `titles.id` on delete restrict | Title |
  | `status` | varchar(16) | not null, check | `PLANNING`, `WATCHING`, `COMPLETED`, `PAUSED`, `DROPPED`, `REWATCHING` |
  | `created_at` | timestamptz | not null | When the title entered the library |
  | `updated_at` | timestamptz | not null | Last status change; a repeated identical status does not change it |

  No other index: the primary key, which starts with `user_id`, serves every per-viewer query, and titles are never
  hard-deleted, so the `RESTRICT` key needs none. Only the progress transaction changes a status automatically, from
  `PLANNING` to `WATCHING` ([ADR-022 D4](adr/ADR-022.md#d4-automatic-status-change-and-the-first-play-trigger)).
- New `continue_watching_hidden` (progress): `user_id` uuid and `title_id` uuid, together the primary key, with the
  same two foreign keys, and `hidden_at` timestamptz not null. Continue Watching leaves a title out while its anchor's
  `last_played_at` is not later than `hidden_at` ([ADR-022 D5](adr/ADR-022.md#d5-hide-from-continue-watching)).
- New `progress_generations` (progress): `user_id` uuid PK, FK -> `users.id` on delete cascade; `generation` bigint not
  null with `CHECK (generation >= 0)`, and `updated_at` timestamptz not null. A fencing action advances the
  generation when it changes data. A progress save holds a shared lock and must carry the current value
  ([ADR-022 D3](adr/ADR-022.md#d3-the-progress-generation-telling-a-delayed-save-from-new-playback)).
- The migration copies each `watchlist_items` row as (`user_id`, `title_id`, `PLANNING`, `created_at`, `created_at`),
  checks the copy with `EXCEPT` both ways in the same transaction, drops `watchlist_items`, and replaces the
  `watch_history` index (above). Restoring the pre-upgrade dump is allowed only at the fenced checkpoint, before the new
  backend or worker runs. Afterwards the recovery options are the previous images on the migrated schema or a
  forward fix. The old table held no client-written data ([ADR-022 D13](adr/ADR-022.md#d13-migration-and-rollback)).
- `ratings` (amended 2026-12-13): the ratings migration drops `ratings_rating_check`, doubles every stored rating (1-5
  becomes 2.0-10.0) by changing the column to `numeric(3,1)` with `USING rating * 2` (amended 2026-12-14), adds
  `ck_ratings_rating` (`rating BETWEEN 1.0 AND 10.0`) and checks the row count and every row's ID, keys, value and
  timestamps with an `EXCEPT` both ways in the same transaction. Once a rating other than an even integer exists the
  integer column cannot return, and the #300 library image cannot read the `numeric` column, so the way back is
  forward, or the images from before the library ([ADR-022 D13](adr/ADR-022.md#d13-migration-and-rollback)). No query
  aggregates ratings across viewers; the personal statistics read only the caller's rows and store nothing
  ([ADR-022 D17](adr/ADR-022.md#d17-personal-statistics)).
- New `custom_lists` (library; [ADR-022 D16](adr/ADR-022.md#d16-personal-custom-lists)):

  | Column | Type | Constraints | Notes |
  |---|---|---|---|
  | `id` | uuid | PK | List |
  | `user_id` | uuid | not null, FK -> `users.id` on delete cascade | Owner; no other viewer or admin reads the list |
  | `name` | varchar(100) | not null, check `ck_custom_lists_name` (`name <> ''`) | Trimmed, whitespace runs collapsed |
  | `created_at` | timestamptz | not null | |
  | `updated_at` | timestamptz | not null | Last change of the name or the titles; a request that changes nothing leaves it |

  Unique `ux_custom_lists_user_name` on (`user_id`, `lower(name)`): names are unique per viewer ignoring case under the
  cluster's locale (ICU `vi`, ADR-009), and create inserts with `ON CONFLICT DO NOTHING` on it, so a duplicate create
  answers 409 `LIST_NAME_TAKEN` without an error that would log the name. It also serves the per-viewer read, the count
  and the account cascade; an ICU version change requires `REINDEX`. At most 50 lists per viewer: create and rename
  first take a per-viewer advisory lock.
- New `custom_list_items` (library): `list_id` uuid, FK -> `custom_lists.id` on delete cascade; `title_id` uuid,
  FK -> `titles.id` on delete restrict; `added_at` timestamptz not null; PK (`list_id`, `title_id`), so a title sits
  once in a list and may sit in several lists. At most 1,000 rows per list, hidden titles included, kept by the list
  row lock `FOR NO KEY UPDATE` on every item write. A hidden title keeps its row and leaves the list until it is
  restored. No other index: a list's page sorts at most 1,000 rows, and titles are never hard-deleted.

## Disk ledger and stream report (ADR-016)

[ADR-016](adr/ADR-016.md) (#190) uses Flyway V15 for
the three ledger tables, the `media` domain row and the worker grants, and the stream selection pull request of #302
adds the `video_assets` column. Each regenerates the snapshot. The tables have no foreign key to media rows:
`subject_id` names an asset, job or session only for the operator and the orphan audit.

- New `disk_domains`: `name` varchar(32) PK (`media`), `mode` varchar(16) not null, check `OPEN`/`PAUSED`, and
  `updated_at` timestamptz not null. Every ledger write locks its domain row first
  ([ADR-016 D2](adr/ADR-016.md#d2-the-accounting-rule)).
- New `disk_ledger_holders`: one row per role (`BACKEND`, `WORKER`) with the current `incarnation` uuid, the
  `filesystem_bytes` and `headroom_bytes` that process measured and configured, `admission_hold` boolean and
  `registered_at`. A ledger write is valid only while the caller's incarnation is registered
  ([ADR-016 D4](adr/ADR-016.md#d4-holders-fencing-and-reclaim)).
- New `disk_reservations`: holder-generated `id` uuid PK, `domain`, `kind` (`UPLOAD_REQUEST`, `UPLOAD_SESSION`,
  `ENCODE_JOB`, `SANDBOX_JOB`), `holder_role` and `holder_incarnation`, nullable `subject_id`, `reserved_bytes` > 0,
  `materialized_bytes` between 0 and `reserved_bytes`, `created_at` and `updated_at`; index
  `ix_disk_reservations_holder` on (`holder_role`, `holder_incarnation`). Rows are deleted on release, never by age
  ([ADR-016 D11](adr/ADR-016.md#d11-ledger-schema-and-grants) has the DDL).
- New `video_assets.source_streams` jsonb null: at most 32 stream entries written in the finish transaction, as the
  `SourceStream` schema of the API contract ([ADR-016 D9](adr/ADR-016.md#d9-two-stage-probe-and-stream-selection)).

## Image manifests (#303)

[ADR-020](adr/ADR-020.md) adds the following relational model with the owning slices. Existing nullable
poster_object_key columns stay untouched. Rows without a manifest use fallback. Never import unverified keys.

- V20 (8.19) exposes only the read-only viewer_image_variants view to the backend. The migration owner
  provisions private fixtures. Neither application role can modify manifests. Deferred constraint triggers
  compare the selected IDs with the entire variant inventory at commit. Keys are generated from parent-bound
  identity and variant columns. A frame must match the current READY asset and its exact master path.
- 8.19 adds title_image_sets (UUID version PK, title FK, poster/backdrop kind, current flag, publication and
  supersession times, purge tombstone) with partial uniqueness on current (title_id, kind). A current set cannot
  be retired. asset_frame_sets has a UUID version PK and unique composite FK (video_asset_id, attempt) to
  encoding_jobs. Store D4 segment, PTS, requested and actual time and algorithm provenance with the set.
- title_image_variants and asset_frame_variants each reference their own set. Primary key (version, variant),
  unique immutable object key per table, SHA-256, positive length and exact dimensions checked against D2.
  Enforce kind consistency with parent and require the minimum variant and complete selected set at publication.
  Join frames through the READY master attempt. No mutable frame pointer on titles.
- 8.31 adds a required one-to-one original for newly published title sets, with generated key, length, SHA-256,
  detected type, dimensions, orientation and applied crop. Store source and derivatives in the same publication
  transaction. Verify or quarantine any earlier fixture rows before enforcing completeness.
- image_jobs binds unique request UUID to admin, title, kind, state, staged key and digest, upload reservation ID,
  writer incarnation, monotonically increasing fence, dispatch marker, retry count and cleanup state. Unique active
  (title_id, kind) across STAGING, QUEUED and PROCESSING. Index queued_at and ID for queued selection.
  Persist attempt versions and expected keys before PUT, keep binding and outcome through purge. Validate job
  transitions under D5, including ambiguous commits. Keep disk reservation IDs as audit references after release.
  Use the new sandbox ledger operation in ADR-016. No Flyway number is reserved.

## Accepted additions pending new Flyway migrations

- [ADR-019 D1](adr/ADR-019.md#d1-asset-and-set-lifetime) defines asset-bound sets, tracks,
  private canonical payloads, review evidence and revision constraints. Keep decision history
  separate from viewer projections. Approval cannot follow a carried track to another asset.
  D6 adds independent per-asset marker sets with ordered chapters and revisioned confirmation.
- [V30](../../backend/common/src/main/resources/db/migration/V30__editorial_collections.sql) implements
  [ADR-021 D1](adr/ADR-021.md#d1-editorial-model) with editorial_collections, ordered
  title membership, singleton editorial_home, pins and hero entries. Enforce both position
  and target uniqueness within each list. Serialize the default pin through the singleton.
  These are catalog relations, independent of personal lists and franchise membership.

## P17 · Vietnamese release evidence

[V26](../../backend/common/src/main/resources/db/migration/V26__vietsub.sql) keys subtitle_sets by video asset. Each subtitle_tracks row references its set and uploader. The subtitle_payloads child binds length and SHA-256 to its track and is removed on track deletion. Include payloads and history in private database backups and restoration drills. Only the backend accesses these tables.

vietsub_history records each decision or invalidation. vietsub_reviews selects the latest revision. released_episode_assets filters the current READY winner by the decision, exact attempt, set, payload presence and digests. video_admissions attaches the pre-job gate to disk_reservations for cancellation and recovery. Restore the database and matching HLS together. Keep affected titles and episodes private during rollback. Do not enable the writer without P18.
