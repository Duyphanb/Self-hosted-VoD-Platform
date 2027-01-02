# Sprint Backlog

Status: Planning baseline for MVP implementation

## Purpose

This document provides the detailed sprint backlog for implementing the self-hosted VoD platform MVP. Each sprint contains issues with titles, descriptions, acceptance criteria, dependencies, and definition of done.

## How To Use This Backlog

- Sprint order follows the dependency chain and risk-mitigation strategy from PROJECTPLAN.md.
- Issue titles follow GitHub Issue format; descriptions are starter prompts for implementation.
- Each sprint maps to user stories and NFRs from the requirements folder.
- Do not skip sprints or implement features out of order without architecture approval.
- Update sprint status as work progresses; keep this doc synchronized with actual GitHub Issues.

## Sprint Dependency Flow

```text
Sprint 1 (Foundation)
  ↓
Sprint 2 (Auth)
  ↓
Sprint 3 (Catalog)
  ↓
Sprint 4 (Upload)
  ↓
Sprint 5 (Worker)
  ↓
Sprint 6 (Streaming)
  ↓
Sprint 7 (Content Model and Search)
  ↓
Sprint 8 (Library, Player Core and Viewer UI)
  ↓
Sprint 9 (9A-9K, including conditional Metadata and Upload work)
  ├─→ A1 qualification setup and early measurements (about the end of Sprint 9; Pre-production gate)
  ↓
Sprint 10 (Polish)

Pre-production gate (local work never waits for it); each switch has its own gate:
  1080p default ← G1-G6     source-file release ← R2 drill     image lane ← #233 lane test
  8 GiB upload target ← new Owner decision on the route and qualification before reconsideration (#379)
  VPS demo ← target-VM evidence, security gates, #136 children, tested recovery, HTTPS
```

## Sprint 1 - Foundation

**Goal:** Establish the runtime baseline with health checks, database migrations, and Docker Compose orchestration.

**Related Stories:** US-017  
**Related NFRs:** NFR-001, NFR-002, NFR-014


### Issue 1.1: Initialize Backend Maven Multi-Module Structure

**Description:**  
Create the backend as a Maven multi-module project with Spring Boot 4.x, Java 21. Include parent POM, common module, and placeholder modules for auth, catalog, upload, encoding, playback, stream, progress, library, search. Add Spring Boot Actuator health endpoint.

**Acceptance Criteria:**
- Maven multi-module builds successfully
- Spring Boot application starts on port 8080
- `/actuator/health` returns 200 OK
- SLF4J logging is configured
- No business logic implemented yet

**Dependencies:** None

---

### Issue 1.2: Initialize Worker Spring Boot Structure

**Description:**  
Create the worker as a standalone Spring Boot 4.x application with Java 21. Include placeholder modules for queue, probe, transcode, storage, status, cleanup. Worker should start cleanly but not consume queues yet.

**Acceptance Criteria:**
- Worker Spring Boot application builds successfully
- Worker starts on a different port or as a non-web application
- Health endpoint or startup log confirms successful initialization
- No queue consumption logic yet

**Dependencies:** None

---

### Issue 1.3: Initialize Frontend React + TypeScript + Vite Scaffold

**Description:**  
Create the frontend application using Vite, React 18, TypeScript, and Tailwind CSS. Include routing placeholder, basic layout component, and build configuration. No auth or API integration yet.

**Acceptance Criteria:**
- `npm install` and `npm run build` succeed
- Dev server runs on port 5173 or configured port
- Browser displays placeholder homepage
- TypeScript strict mode is enabled
- Tailwind CSS is configured

**Dependencies:** None

---

### Issue 1.4: Create Flyway V1 Schema Migration

**Description:**  
Create the baseline Flyway migration `V1__init_schema.sql` following ERD.md. Include users, roles, user_roles, refresh_tokens, movies, genres, movie_genres, people, movie_credits, video_assets, encoding_jobs, playback_progress, watchlist_items, watch_history, ratings tables with indexes and constraints.

**Acceptance Criteria:**
- Flyway migration runs successfully against PostgreSQL
- All tables, indexes, and foreign keys match ERD.md
- Check constraints enforce status values
- No data seeded yet (data migrations come later)

**Dependencies:** Issue 1.1

---

### Issue 1.5: Docker Compose Local Stack

**Description:**  
Create `docker-compose.yml` for local development with PostgreSQL, RabbitMQ, MinIO, backend, worker, frontend, Nginx. Use service names from INFRASTRUCTURE.md. Add health checks where applicable. Backend and worker should wait for dependent services.

**Acceptance Criteria:**
- `docker compose up` starts all services
- PostgreSQL, RabbitMQ, MinIO are healthy
- Backend health endpoint returns 200
- Frontend is accessible through Nginx on port 80
- MinIO buckets (`vod-raw`, `vod-hls`, `vod-thumbnails`) are created via init container
- `.env.example` documents all required environment variables

**Dependencies:** Issues 1.1, 1.2, 1.3, 1.4

---

### Issue 1.6: Docker Compose Production Baseline

**Description:**  
Create `docker-compose.prod.yml` with resource limits, restart policies, named volumes, and production-oriented settings for the Oracle VPS target (2 OCPU / 12 GB RAM). Keep service structure aligned with local Compose.

**Acceptance Criteria:**
- Production Compose defines resource limits per service
- Named volumes are used for PostgreSQL, RabbitMQ and MinIO data
- Restart policy is `unless-stopped` or `always`
- Nginx is configured for HTTPS placeholder (Let's Encrypt setup deferred to Phase 5)
- File aligns with NFR-002 resource constraints

**Dependencies:** Issue 1.5

---

### Sprint 1 Definition of Done

- [x] Backend, worker, and frontend build and start successfully
- [x] Flyway migration creates all ERD tables in PostgreSQL
- [x] Docker Compose local stack starts all services with health checks passing
- [x] Nginx routes frontend, backend health endpoint, and placeholder API paths
- [x] `.env.example` is complete with placeholders
- [x] Production Compose includes resource limits and named volumes
- [x] README documents how to run the local stack
- [x] No secrets are committed

---

## Sprint 2 - Auth

**Goal:** Implement user registration, login, logout, JWT-based authentication, refresh tokens, and RBAC.

**Related Stories:** US-001, US-002, US-003, US-004, US-019  
**Related NFRs:** NFR-007, NFR-008, NFR-015

### Issue 2.1: Backend Auth Service - Registration

**Description:**  
Implement user registration endpoint `POST /api/v1/auth/register` with request fields `email`, `password`, and `displayName`. Map `displayName` to `users.display_name`. Hash passwords with BCrypt, create the user with `ACTIVE` status, and assign `ROLE_USER` by default. Return `201 Created` with the existing `UserProfile` DTO. Registration does not issue access or refresh tokens; token issuance remains scoped to Issue 2.2.

**Acceptance Criteria:**
- Registration validates email format, password strength, and display name length
- Duplicate email returns 409 Conflict
- Password is stored as BCrypt hash
- New user has `ACTIVE` status
- New user has `ROLE_USER` in `user_roles` table
- Successful registration returns 201 Created with the existing `UserProfile` DTO
- Response DTO excludes password hash, access token, and refresh token
- Unit tests cover validation and service logic

**Dependencies:** Sprint 1 complete

---

### Issue 2.2: Backend Auth Service - Login and JWT

**Description:**  
Implement login endpoint `POST /api/v1/auth/login` returning access token (JWT) and refresh token (opaque, hashed in DB). JWT includes user ID, email, roles. Expiration configured via environment. Invalid credentials return generic 401.

**Acceptance Criteria:**
- Login validates credentials against BCrypt hash
- Access token is signed JWT with configurable expiration
- Refresh token is random opaque value stored hashed in `refresh_tokens` table
- Login response includes both tokens in JSON body
- Invalid credentials return 401 without revealing which field was wrong
- JWT secret comes from environment variable
- Unit and integration tests cover happy path and failure cases

**Dependencies:** Issue 2.1

---

### Issue 2.3: Backend Auth Service - Refresh Token

**Description:**  
Implement refresh endpoint `POST /api/v1/auth/refresh` that accepts a refresh token and returns a new access token and new refresh token. Old refresh token is revoked.

**Acceptance Criteria:**
- Endpoint validates refresh token against hashed storage
- Expired or revoked refresh tokens return 401
- New access token and refresh token are generated
- Old refresh token is marked revoked
- Unit tests cover token rotation and expiration

**Dependencies:** Issue 2.2

---

### Issue 2.4: Backend Auth Service - Logout

**Description:**  
Implement logout endpoint `POST /api/v1/auth/logout` that revokes the submitted refresh token if present. Frontend clears local auth state.

**Acceptance Criteria:**
- Endpoint marks refresh token as revoked if provided
- Endpoint returns 204 No Content regardless of token presence (idempotent)
- Unit tests verify revocation behavior

**Dependencies:** Issue 2.3

---

### Issue 2.5: Backend Security Filter - JWT Authentication

**Description:**  
Create Spring Security filter chain that validates JWT bearer tokens on protected endpoints. Populate SecurityContext with authenticated user and roles. Public endpoints: register, login, refresh.

**Acceptance Criteria:**
- Protected endpoints require valid JWT
- Missing or invalid JWT returns 401
- SecurityContext includes user ID, email, and roles
- Public endpoints bypass JWT validation
- Integration tests cover authenticated and anonymous requests

**Dependencies:** Issue 2.2

---

### Issue 2.6: Backend RBAC - Admin Authorization

**Description:**  
Add role-based access control annotations/configuration for admin endpoints. Admin endpoints require `ROLE_ADMIN`. Regular users receive 403 Forbidden.

**Acceptance Criteria:**
- Admin endpoints are annotated with `@PreAuthorize("hasRole('ADMIN')")`
- User with `ROLE_USER` receives 403 for admin endpoints
- User with `ROLE_ADMIN` can access admin endpoints
- Unit tests cover role enforcement

**Dependencies:** Issue 2.5

---

### Issue 2.7: Backend User Profile Endpoints

**Description:**  
Implement user profile endpoints per API-CONTRACT.yaml (Users tag): `GET /api/v1/users/me` to return current user profile and `PUT /api/v1/users/me` to update display name. Users can only update their own profile.

**Acceptance Criteria:**
- GET returns user ID, email, display name, roles
- PUT accepts display name only
- PUT validates display name length
- Users cannot update email, password, or roles through this endpoint
- Response uses DTO
- Unit and integration tests cover ownership enforcement

**Dependencies:** Issue 2.5

---

### Issue 2.8: Frontend Auth State Management

**Description:**  
Create auth context/store for managing access token, refresh token, and current user state. Store tokens securely (localStorage or httpOnly cookie strategy defined). Implement register, login, logout flows.

**Acceptance Criteria:**
- Auth context provides login, register, logout, and token refresh methods
- Tokens are stored and retrieved consistently
- Logout clears local auth state
- Failed auth requests clear state and redirect to login
- Loading and error states are handled

**Dependencies:** Issues 2.1, 2.2, 2.3, 2.4

---

### Issue 2.9: Frontend Auth UI - Login and Register

**Description:**  
Create login and register pages with form validation. Display loading, success, and error states. Redirect to home or intended route after successful login.

**Acceptance Criteria:**
- Login form accepts email and password
- Register form accepts email, password, display name
- Client-side validation matches backend rules
- Loading spinner during API call
- Error messages display validation or server errors
- Successful login redirects to home or protected route

**Dependencies:** Issue 2.8

---

### Issue 2.10: Frontend Protected Route Guards

**Description:**  
Implement route guards that redirect unauthenticated users to login. Add admin route guard that checks for `ROLE_ADMIN`.

**Acceptance Criteria:**
- Protected routes redirect to login if not authenticated
- Admin routes redirect to home or forbidden page if user lacks `ROLE_ADMIN`
- Route guards check auth state before rendering protected components
- Manual test confirms redirect behavior

**Dependencies:** Issue 2.8

---

### Sprint 2 Definition of Done

- [x] User can register, login, logout through API and UI
- [x] JWT authentication works on protected backend endpoints
- [x] RBAC enforces admin-only endpoints
- [x] Frontend auth state persists and refreshes correctly
- [x] Protected routes redirect unauthenticated users
- [x] Admin routes are hidden/blocked for regular users
- [x] User profile endpoints work with ownership checks
- [x] Unit and integration tests cover auth service, security filter, and RBAC
- [x] Postman collection includes auth endpoints
- [x] No passwords or secrets logged or exposed in responses

Verified against merged implementation `b6ad022507108079d182b2d9941cdc1c0e38625e` on 2026-09-18; see [Sprint 2 closeout evidence](../testing/SPRINT-2-CLOSEOUT.md) for the acceptance mapping, CI/runtime/browser results, and limits. RBAC is verified through real Spring method security with a test-only admin operation; later production admin endpoints still require their own enforcement tests. Auth token responses follow the frozen API contract.

---

## Sprint 3 - Movie CRUD

**Goal:** Implement movie catalog domain model, admin movie metadata CRUD, genre/people management, and user-facing browse and detail endpoints.

**Related Stories:** US-005, US-006, US-007  
**Related NFRs:** NFR-010, NFR-015, NFR-016

### Issue 3.1: Backend Movie Entity and Repository

**GitHub:** [#84](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/84), delivered by [PR #148](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/148)

**Description:**  
Create JPA entities for movies, genres, people, movie_genres, movie_credits. Implement repositories with pagination and basic queries. Do not expose entities directly; use DTOs.

**Acceptance Criteria:**
- JPA entities match ERD schema
- Repositories support pagination
- Constructor injection used
- No entities exposed in API responses
- Unit tests cover repository methods

**Dependencies:** Sprint 2 complete

---

### Issue 3.2: Backend Movie Service - CRUD Operations

**GitHub:** [#85](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/85), delivered by [PR #149](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/149)

**Description:**  
Implement movie service with create, update, read, list (paginated), and archive operations. Validate required fields. Leave `search_vector` null; Issue 7.2 rebuilds and backfills it. (Superseded 2026-11-26: Issue 7.4 drops the never-written column and builds the search tables instead.)

**Acceptance Criteria:**
- Create movie accepts title, slug, description, release_year, maturity_rating, status
- Slug is validated, never generated by the backend; a duplicate slug returns 409 `MOVIE_SLUG_CONFLICT`
- Update movie validates required fields and fully replaces genres and credits
- Archive sets status to `ARCHIVED` (soft delete) and is idempotent
- Service returns DTOs only
- Unit tests cover validation and business logic

**Dependencies:** Issue 3.1

---

### Issue 3.3: Backend Genre and People Management

**GitHub:** [#86](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/86), delivered by [PR #150](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/150)

**Description:**  
Implement genre and people endpoints for admin (`/api/v1/admin/genres`, `/api/v1/admin/people`; no delete). Support adding genres and people to movies through movie_genres and movie_credits junction tables, using the matching rules in ADR-009.

**Acceptance Criteria:**
- Admin can create, list, update genres
- Admin can create, list, update people
- Admin can assign genres and credits (actor, director) to movies
- Genres match by slug; credits use `personId` or an unambiguous name
- Duplicate prevention on junction tables
- Service and repository tests cover relationships

**Dependencies:** Issue 3.2

---

### Issue 3.4: Backend Movie List and Detail APIs

**GitHub:** [#87](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/87), delivered by [PR #152](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/152)

**Description:**  
Implement `GET /api/v1/movies` (paginated, authenticated users, `PUBLISHED` only for every role), `GET /api/v1/admin/movies` (any status, `ROLE_ADMIN`), and `GET /api/v1/movies/{id}` (detail with genres, credits, rating summary, video status). Apply the movie visibility rule in `SECURITY.md`.

**Acceptance Criteria:**
- List endpoint supports pagination (page, size)
- List returns published movies for regular users
- Detail endpoint includes movie metadata, genres, people, aggregate rating, video availability
- Missing movie ID returns 404; a non-admin requesting a non-published movie gets the same 404
- Admin can see all statuses through `GET /api/v1/admin/movies` and movie detail; users see published only
- Integration tests cover pagination and visibility

**Dependencies:** Issue 3.2

---

### Issue 3.5: Backend Admin Movie CRUD Endpoints

**GitHub:** [#88](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/88), delivered by [PR #155](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/155)

**Description:**  
Implement admin-only movie CRUD endpoints per API-CONTRACT.yaml (Movies + Admin tags): `POST /api/v1/movies` (create), `PUT /api/v1/movies/{movieId}` (update), `DELETE /api/v1/movies/{movieId}` (archive). Require `ROLE_ADMIN`.

**Acceptance Criteria:**
- POST /api/v1/movies creates movie
- PUT /api/v1/movies/{movieId} updates movie
- DELETE /api/v1/movies/{movieId} archives movie (soft delete, sets status ARCHIVED)
- All endpoints require `ROLE_ADMIN`; `ROLE_USER` gets 403 even with an invalid body
- Validation errors return 400 with details; slug conflicts return 409
- Integration tests cover admin authorization

**Dependencies:** Issue 3.2, Issue 2.6

---

### Issue 3.6: Frontend Movie List Page

**GitHub:** [#89](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/89), delivered by [PR #157](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/157)

**Description:**  
Create movie list page with pagination. Display movie cards with title, poster placeholder, release year, genres. Handle loading, empty, and error states.

**Acceptance Criteria:**
- List page fetches movies using TanStack Query
- Pagination controls (next, previous, page number)
- Loading spinner during fetch
- Empty state message when no movies
- Error message on fetch failure
- Movie cards link to detail page

**Dependencies:** Issue 3.4

---

### Issue 3.7: Frontend Movie Detail Page

**GitHub:** [#90](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/90), delivered by [PR #158](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/158)

**Description:**  
Create movie detail page showing title, description, release year, genres, cast, director, rating, video availability status. Display "Watch" button if video is ready.

**Acceptance Criteria:**
- Detail page fetches movie by ID
- Shows all metadata from API
- Video status displayed (e.g., "Ready", "Processing", "Not Available")
- Watch button visible only if status is `READY`
- Loading, error, and not-found states handled
- Admin-only controls hidden for regular users

**Dependencies:** Issue 3.4

---

### Issue 3.8: Frontend Admin Movie CRUD UI

**GitHub:** [#91](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/91), delivered by [PR #159](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/159)

**Description:**  
Create admin pages for movie listing, create, edit, archive, and restore. Include genre and people assignment. Forms validate required fields.

**Acceptance Criteria:**
- Admin movie list page uses `GET /api/v1/admin/movies` with a status filter and links to edit
- Admin movie create form includes title, slug, description, release_year, maturity_rating, status
- Slug is suggested from the title and remains editable
- Admin movie edit form pre-fills existing data
- Admin can assign genres and credits
- Admin can archive movie (soft delete) and restore an archived movie by setting status DRAFT or PUBLISHED
- Credit assignment searches people through `GET /api/v1/admin/people` and sends `personId` for an existing person
- Form validation matches backend rules
- Success and error feedback displayed
- Admin routes are protected with `ROLE_ADMIN` guard

**Dependencies:** Issue 3.3, Issue 3.4, Issue 3.5, Issue 2.10

---

### Sprint 3 Definition of Done

- [x] Backend movie CRUD APIs work with pagination and DTOs
- [x] Genre and people management works for admin
- [x] Movie list and detail APIs return correct data with status filtering
- [x] Admin movie CRUD endpoints enforce `ROLE_ADMIN`
- [x] Frontend movie list page displays paginated movies
- [x] Frontend movie detail page shows full metadata and video status
- [x] Admin UI for movie CRUD is functional and protected
- [x] Unit and integration tests cover movie service and APIs
- [x] Postman collection includes movie endpoints
- [x] No JPA entities exposed in API responses

Verified against `main` at `7e9668e` on 2026-10-28; see the [Sprint 3 closeout evidence](../testing/SPRINT-3-CLOSEOUT.md) for the mapping of each item to its issue, tests, Newman requests, the manual UI pass and the limits. Upload, encoding and playback were out of scope for that closeout. #14 is now merged at `24873be`; [ADR-010](../architecture/adr/ADR-010.md) records the owner-approved 2026-10-29 Sprint 4 design package. The Sprint 4 criteria below were delivered and verified in the [Sprint 4 closeout](../testing/SPRINT-4-CLOSEOUT.md).

---

## Sprint 4 - Upload

**Goal:** Implement admin video upload with validation, MinIO storage, video asset tracking, and RabbitMQ job publishing.

**Related Stories:** US-008  
**Related NFRs:** NFR-003, NFR-008, NFR-009, NFR-015

**Design authority:** [ADR-010](../architecture/adr/ADR-010.md), API-CONTRACT, ERD, SECURITY and INFRASTRUCTURE. Create the implementation issues with these criteria after the docs merge. Order: 4.1; 4.3 (V5); 4.2; 4.4/4.5; 4.6 with #52; 4.7; the synthetic non-VPS 2 GB rehearsal (the genuine VPS measurement is #180, before public deployment). PostgreSQL race evidence uses #119 or an isolated Compose smoke, not H2. Do not introduce Testcontainers as an assumed existing dependency.

### Issue 4.1: Backend MinIO Client Configuration

**GitHub:** [#169](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/169), delivered by [PR #176](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/176)

**Description:**  
Configure a MinIO-compatible Silo client with environment credentials. Select/document minio-java or AWS SDK v2 in this issue; stream known-length uploads and reads. Keep bucket creation/privacy in the existing init path and provide scoped backend/worker service credentials.

**Acceptance Criteria:**
- MinIO client connects using environment credentials
- Buckets are private by default
- Upload and get object methods work
- Known-length upload streams use bounded heap; no whole-file byte array
- Least-privilege backend permissions cover raw PUT/compensation DELETE and HLS reads; worker permissions cover raw reads and attempt HLS PUT/DELETE; neither uses storage root credentials
- Integration evidence covers private buckets, streamed PUT/GET/DELETE, and denied out-of-scope access; final policy details are documented with the selected SDK

**Dependencies:** Sprint 3 complete

---

### Issue 4.2: Backend RabbitMQ Publisher Configuration

**GitHub:** [#170](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/170), delivered by [PR #178](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/178)

**Description:**  
Configure RabbitMQ and the ADR-010 topology from `RABBITMQ_ENCODING_QUEUE`. Publish only versioned IDs-only messages, with persistent delivery, correlated confirms and mandatory returns.

**Acceptance Criteria:**
- RabbitMQ connection uses environment credentials
- Durable classic source queue defaults to `video-encoding-queue`; direct durable DLX `<queue>.dlx` and durable classic DLQ `<queue>.dlq`, source dead-letter routing key and DLQ binding `<queue>.dlq`; identical backend/worker declarations, no quorum delivery-limit or automatic DLQ redrive
- JSON is `{schemaVersion:1, encodingJobId, videoAssetId, attempt}`; UUID IDs, attempt >=1, content type application/json, persistent, message_id=encodingJobId, optional x-request-id header; no object keys, Java serialization or __TypeId__ coupling
- One golden `encoding-job-v1.json` fixture is parsed by backend and worker tests; ignore unknown fields, reject unsupported versions and ID/attempt mismatches
- Confirms plus mandatory/returns distinguish ack-with-route, returned/unroutable, nack and timeout; default `ENCODING_PUBLISH_CONFIRM_TIMEOUT_MS=5000`, env-driven
- Isolated broker evidence proves declarations, persistence, confirmed publication, return/nack/timeout handling and DLQ routing

**Dependencies:** Sprint 3 complete, Issue 4.3

---

### Issue 4.3: Backend Video Asset Entity and Repository

**GitHub:** [#171](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/171), delivered by [PR #177](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/177)

**Description:**  
Map `video_assets` and `encoding_jobs` including nullable `published_at`. Add V5 from the [ADR-010 specification](../architecture/adr/ADR-010.md#v5-migration-specification-d11-d16-d17-d24); never edit V1-V4. Repository supports newest/current queries and the per-movie transaction serialization needed by upload/retry.

**Acceptance Criteria:**
- Entity matches ERD schema
- V5 adds only `encoding_jobs.published_at timestamptz NULL` (no default/backfill) and `ux_video_assets_movie_in_flight ON video_assets(movie_id) WHERE status IN ('UPLOADED','QUEUED','PROCESSING')`
- Preflight detects pre-existing duplicate in-flight movies and stops for explicit repair; no silent data deletion. Existing QUEUED rows stay unpublished/relay eligible
- CI named-index count changes 31 -> 32; tables 15, constraints 53, FKs 17 and CHECKs 9 stay unchanged; no current pointer/optional READY CHECK/extra outbox or job index
- Repository includes findByMovieId, findByStatus, newest by `(created_at,id)` and `findCurrentReadyByMovieId` (greatest READY tuple)
- Asset `created_at` is assigned inside the asset/job insert transaction after raw PUT and per-movie serialization, never alongside pre-PUT ID generation or at request start
- Catalog list/detail derive videoStatus in set-based SQL or through a catalog-defined port implemented by encoding, without N+1 or a Maven dependency cycle
- Tests cover no assets, one READY, pending/failed replacement with older READY, tie ordering, newest-only retry selection; PostgreSQL proves the partial unique index and mapping by its name (also exercised through upload in 4.6)

**Dependencies:** Issue 3.1

---

### Issue 4.4: Backend Upload Service - Validation and Storage

**GitHub:** [#172](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/172), delivered by [PR #179](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/179)

**Description:**  
Validate the spooled multipart file, stream raw to Silo with known length, then coordinate with 4.5 to commit a new QUEUED asset/job pair. Generate the asset ID before PUT; never upsert a video asset. Configure/create the dedicated temp spool before the connector starts.

**Acceptance Criteria:**
- Check declared part MIME against the configured allowlist; require compatible family: `ftyp` at offset 4 for mp4/mov or EBML `1A45DFA3` for mkv/webm. Reject text, renamed HLS/ffconcat, family mismatch and legacy MOV without ftyp with 400 `UNSUPPORTED_VIDEO_TYPE`; empty file remains 400 validation error
- Extension is mp4/mov/mkv/webm from validated declared type within its family, never filename; MP4 declared video/quicktime is accepted as family-compatible
- Set Spring file/request limits to `${MAX_UPLOAD_SIZE_MB:2048}MB`, spool `${TEMP_UPLOAD_DIR:/tmp/vod-uploads}`, threshold 0B. Validate directory and sweep only stale regular Tomcat `upload_*.tmp` files non-recursively before connector start, no symlink traversal/general temp sweep/ApplicationRunner
- Stream `getInputStream()` with `getSize()` to private `vod-raw` at `{movieId}/{videoAssetId}.{ext}`, never `getBytes()`; release request temp files on completion/abort
- Advisory in-flight pre-check before PUT saves storage writes; authoritative V5 partial index maps concurrent loser to 409 `VIDEO_UPLOAD_IN_PROGRESS`
- Temp-disk headroom for concurrent uploads to different movies (each may spool up to the configured ceiling) is measured on the target VPS in #180, which blocks public deployment; until then it is not measured and no limit_conn is set. If insufficient, #180 documents a measured fallback proposal such as upload-location Nginx limit_conn 1; adopt no limit without measurement and a recorded decision. Under ADR-016 D5 (Issue 8.16) the disk ledger refuses an upload that would not fit before its body is parsed, so #180 no longer decides a disk fallback
- Raw PUT precedes the new asset/job transaction; if it does not commit (including 409 loser), best-effort delete only this request's raw key, WARN with IDs on cleanup failure. Read back uncertain commits by generated asset/job IDs; retain raw while outcome is unknown. Never delete raw on a post-commit publish failure
- Assign asset `created_at` only inside that insert transaction, after PUT and per-movie serialization. Test overlapping PUTs: X starts first, Y commits and reaches READY before X's PUT ends, then X inserts; X must rank newest, Y stays current until X reaches READY, then X becomes current
- Return the committed acceptance DTO (QUEUED), with no internal keys/credentials; UPLOADED stays reserved
- Tests cover all MIME/signature cases, size/empty rejection, known-length streaming, DB rollback and concurrent 409 compensation, ambiguous commit retaining raw, failed-delete logging, temp cleanup and cancelled body parsing; use private isolated storage/PostgreSQL evidence

**Dependencies:** Issues 4.1, 4.3

---

### Issue 4.5: Backend Encoding Job Service - Queue Publishing

**GitHub:** [#173](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/173), delivered by [PR #179](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/179)

**Description:**  
Commit a new asset and attempt-1 job as QUEUED in one transaction, then eagerly publish. Use the job's nullable published_at as outbox state and a single-backend scheduled relay; a local DB transaction does not atomically commit RabbitMQ.

**Acceptance Criteria:**
- Asset and attempt-1 job are QUEUED together before publication; job published_at is NULL, UPLOADED is never committed
- Eager publish happens only after commit using 4.2's version-1 IDs-only message; confirmed, non-returned publication sets published_at only if NULL and never rewrites lifecycle status
- Return 202 QUEUED on publish failure/timeout; retain raw and pending outbox row. Zero-row conditional writes mean already advanced, not permission to reset state
- Relay defaults `ENCODING_RELAY_INTERVAL_SECONDS=10`, oldest QUEUED/published_at NULL first, queued_at at least twice confirm timeout old; both interval and confirm timeout are environment-driven
- Every lifecycle transition uses expected-state predicates; upload/retry serialize per movie and commit paired changes. No QUEUED age timeout and no generic outbox table
- Tests: DB rollback publishes nothing; crash after commit/before publish recovered by relay; returned/nacked/timed-out publish; confirm-before-published_at crash duplicates safely; fresh job skipped by relay grace; fast worker PROCESSING/FAILED/READY is never overwritten by a late confirm

**Dependencies:** Issues 4.2, 4.3

---

### Issue 4.6: Backend Admin Upload Endpoint

**GitHub:** [#174](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/174), delivered by [PR #181](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/181) and [PR #182](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/182)

**Description:**  
Implement `POST /api/v1/admin/movies/{movieId}/video` endpoint for admin video upload. Require `ROLE_ADMIN`. Accept multipart file. Call upload service and encoding job service. Return 202 Accepted with video asset status.

**Acceptance Criteria:**
- Endpoint requires `ROLE_ADMIN`
- Accepts multipart file
- Validates movie exists
- Calls upload service and encoding job service
- Returns 202 after raw storage and DB commit, even if broker publication is pending; validation 400, missing movie 404, anonymous 401, non-admin 403, in-flight 409 `VIDEO_UPLOAD_IN_PROGRESS`, 503 `AUTH_STATE_UNAVAILABLE` (Issue 6.10, before multipart parsing) / 503 `UPLOAD_STORAGE_UNAVAILABLE` / 500 `UPLOAD_DATABASE_ERROR` / 500 `UPLOAD_OUTCOME_UNKNOWN` / 500 `INTERNAL_ERROR`, each ApiError with requestId
- Backend-direct oversize raises `MaxUploadSizeExceededException` -> 413 `PAYLOAD_TOO_LARGE` ApiError; multipart request ceiling includes overhead
- Actual HTTP multipart tests prove 401/403 before parse and no upload temp files (including invalid body/missing movie); PostgreSQL parallel uploads produce one accepted transaction and one mapped 409 with compensating delete
- PostgreSQL overlap test pauses X's PUT while Y commits/reaches READY, then lets X finish PUT and insert; assert asset created_at is assigned after serialization, newest/current follow insert order rather than request start, and no timestamp was captured at pre-PUT ID generation
- Implement #52/#116 Nginx change only with/after this route: global 1m, nested upload-only regex with own URI-less proxy_pass, 2048m, buffering off, read timeout 600s, inherited headers/HTTP1.1, 60s body/send idle defaults, edge ApiError 413/502/503/504 and proxy_intercept_errors off per INFRASTRUCTURE
- Smoke/preflight asserts edge literal and SPA constant equal MAX_UPLOAD_SIZE_MB; changing that value without coordinated limits fails closed; document the consistency rule in `.env.example`
- #52 runtime tests: >1 MiB ordinary/auth body rejected; valid 2 MiB upload accepted by a custom stub with client_max_body_size 0; oversized upload edge 413 JSON; deterministic unavailable/slow stub 502/504 JSON with status/requestId; HLS/health unchanged. A short test timeout may accelerate 504 but verify production 600s
- Test cancelled sending releases temp files; record a synthetic 2,000,000,000 B transport/storage rehearsal with no 504 in a `workflow_dispatch` job on a GitHub-hosted runner, labelled non-VPS evidence (it does not prove encoding, ARM throughput or VPS disk headroom). The genuine 2 GB run on the target VPS and its measurements move to #180, which blocks public deployment. Upload endpoints/storage/broker use only isolated test resources

**Dependencies:** Issues 4.4, 4.5, Issue 2.6

---

### Issue 4.7: Frontend Admin Upload UI

**GitHub:** [#175](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/175), delivered by [PR #183](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/183)

**Description:**  
Create protected admin upload UI and shared `ApiClient.upload()` on XMLHttpRequest. Distinguish body transfer, storage-saving wait, committed acceptance and recoverable errors without automatic body replay.

**Acceptance Criteria:**
- File picker accepts video files
- Upload button disabled until valid selection and during its own active request; no parallel duplicate submission
- Pre-check file size against the guarded 2048 MiB limit constant, allowlisted extension and MIME; fill empty File.type from extension. GET movie detail through the existing refresh path before upload; do not add unconditional refresh or pull Sprint 9 admin listing forward
- videoStatus may stay READY during replacement; it is availability, not a complete in-flight pre-check. Server 409 remains authoritative
- XHR percent progress; Cancel only during body transfer. At 100%, “Saving to storage…” with Cancel hidden/disabled
- Success message shows video asset status (QUEUED)
- Map 400/413 clearly, 409 as upload already in progress, 401 as session expired (never automatically resend body), status 0 as file too large or connection lost. Once the body was fully sent, show “Upload result unknown” for any 5xx or network error, unless the ApiError `code` is `AUTH_STATE_UNAVAILABLE` (503, Issue 6.10), `UPLOAD_STORAGE_UNAVAILABLE` (503) or `UPLOAD_DATABASE_ERROR` (500), per the amended ADR-010 D1: then show that the upload was not accepted (no committed asset/job pair) and allow manual retry. Edge 502/503/504, `UPLOAD_OUTCOME_UNKNOWN`, `INTERNAL_ERROR` and unmapped 500s stay unknown; never infer outcome from MovieDetail.videoStatus, which may stay READY throughout a replacement
- Explain deliberate re-upload is safe: while the first asset is UPLOADED/QUEUED/PROCESSING the server returns 409 VIDEO_UPLOAD_IN_PROGRESS; if it already finished, re-upload creates a newer asset with extra storage cost, reclaimable by the manual purge runbook, without corrupting existing assets. Never auto-resubmit, including after ambiguous disconnect/cancel; #168 supplies a direct newest-asset view later, with no new endpoint in this issue
- Tests cover pre-check failure, empty MIME fallback, own-request disable, progress/saving switch, cancel availability and no automatic body replay; lost replacement-upload response while videoStatus stays READY, unknown-result messaging for post-send network error and edge 502/503/504, code-based not-accepted 503/500 (`AUTH_STATE_UNAVAILABLE` from Issue 6.10, `UPLOAD_STORAGE_UNAVAILABLE`, `UPLOAD_DATABASE_ERROR`) versus unknown 500 (`UPLOAD_OUTCOME_UNKNOWN`, `INTERNAL_ERROR`, unmapped), deliberate re-upload 409 while in-flight, and a new asset/extra-storage notice after completion
- Admin upload page is protected with `ROLE_ADMIN` guard

**Dependencies:** Issue 4.6, Issue 2.10

---

### Sprint 4 Definition of Done

- [x] Admin can upload video files through API and UI
- [x] Upload validates declared MIME/signature family and size from config
- [x] Raw video is stored in MinIO `vod-raw` bucket
- [x] New asset and attempt-1 job commit together as QUEUED; UPLOADED is reserved; V5 and schema-count changes verified on PostgreSQL
- [x] Version-1 IDs-only persistent RabbitMQ message, topology, confirms/returns and unpublished-job relay verified; broker outage keeps 202 QUEUED
- [x] Conditional writes prevent late publish/status regression; parallel uploads prove one-in-flight index/409 and raw compensation
- [x] Upload endpoint enforces `ROLE_ADMIN`
- [x] XHR progress, saving after 100%, send-only Cancel, pre-checks, no 401 replay and explicit ambiguous-error recovery verified
- [x] Unit and integration tests cover upload and queue publish
- [x] Postman/Newman collection covers upload 202/400/401/403/404/409/413; edge smoke covers ApiError 413/502/503/504, route limits and unchanged HLS/health
- [x] `.env.example` documents size/MIME/temp, confirm/relay settings and edge/SPA consistency rule; backend spool/abort/startup cleanup verified
- [x] Synthetic 2,000,000,000 B transport/storage rehearsal on a GitHub-hosted runner finishes without 504, labelled non-VPS evidence; it closes Sprint 4. The genuine VPS run (client time over WAN, post-100% saving wait, temp-disk peak, docker stats memory, actual VPS disk size/data root) and concurrent-upload headroom are tracked by #180 before public deployment, **to be measured in #180**. Demo target remains 500 MB-1 GB. If saving approaches 600s or disk is insufficient, #180 proposes a separate ADR
- [x] This sprint proves upload/storage/queue only; upload -> transcode -> HLS playback remains #125

Verified against `main` at `e164c39` on 2026-11-02; see the [Sprint 4 closeout evidence](../testing/SPRINT-4-CLOSEOUT.md) for the mapping of each item to its issue, tests, Newman requests, the edge smoke, the synthetic rehearsal, the manual UI pass and the limits. The VPS measurements remain **to be measured in #180** before public deployment, and upload -> transcode -> HLS playback remains #125.

---

## Sprint 5 - Worker

**Goal:** Implement worker queue consumer, FFprobe metadata extraction, FFmpeg HLS transcoding, HLS upload to MinIO, and status transitions.

**Related Stories:** US-009  
**Related NFRs:** NFR-004, NFR-005, NFR-009, NFR-011

**Design authority:** [ADR-010](../architecture/adr/ADR-010.md) D6-D10 and D18-D28, SECURITY Media Processing Safeguards, and INFRASTRUCTURE Upload and encoding settings and Worker runtime image. Create the Sprint 5 GitHub issues after this design merges. Test media is generated by #123; no third-party media is committed.

### Issue 5.1: Worker RabbitMQ Consumer Configuration

**GitHub:** [#191](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/191), delivered by [PR #208](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/208) and [PR #213](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/213)

**Description:**  
Configure worker to consume from `video-encoding-queue`. Set concurrency to 1. Implement message listener that receives encoding job messages and delegates to processing service.

**Acceptance Criteria:**
- Worker connects to RabbitMQ using environment credentials
- Consumer declares the same env-named classic durable queue/DLX/DLQ topology as 4.2; concurrency and `WORKER_PREFETCH` are 1
- Listener `autoStartup=false`; startup sweep/recovery in 5.7 must finish before listener starts. Exactly one worker replica, no overlapping recreate
- Parse golden version-1 IDs-only JSON without Java type headers; load trusted storage keys from DB, validate job/asset/attempt; unknown fields ignored, bad version/malformed/mismatched IDs rejected without requeue to DLQ
- Spring AMQP AUTO ack only after persisted READY/FAILED or a safe duplicate/stale skip; `default-requeue-rejected=false`, poison rejection uses `AmqpRejectAndDontRequeueException`
- DB outage at claim/finish holds delivery with capped in-process backoff, never media FAILED or DLQ; no hot requeue loop or encode replay during final-write retries
- Tests: redelivery after READY, stale attempt, poison payload, DB down and restart mid-PROCESSING. Inspect DLQ using rabbitmqctl without exposing management UI
- #74 baseline (RabbitMQ 4.4, classic queues) evaluates no consumer timeout, so none is configured. On a test broker with a 60000 ms node-wide `consumer_timeout`, a delivery held at least 3 minutes (long job, then a DB outage at claim/finish) keeps its channel and consumer and is not redelivered, and the second queued job is delivered only after the first is acknowledged; no application retry-exhaustion path

**Dependencies:** Sprint 4 complete, #74; startup recovery from Issue 5.7 must be wired before enabling consumption

---

### Issue 5.2: Worker MinIO Client and PostgreSQL Configuration

**GitHub:** [#192](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/192), delivered by [PR #209](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/209) and [PR #213](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/213)

**Description:**  
Configure worker MinIO client for reading from `vod-raw` and writing to `vod-hls`. Configure JDBC or JPA for direct status updates to PostgreSQL (worker does not use full ORM for status writes).

**Acceptance Criteria:**
- Worker MinIO client uses environment credentials
- Worker can read from `vod-raw` bucket
- Worker can write to `vod-hls` bucket
- Worker has direct JDBC connection to PostgreSQL for the short status transactions
- Storage/JDBC connect/read/statement waits are bounded and documented; free-space planning uses raw object size from storage metadata, without a new schema size column
- Environment variables include MinIO and PostgreSQL connection details
- Manual verification confirms connectivity

**Dependencies:** Issue 5.1

---

### Issue 5.3: Worker Status Update Service

**GitHub:** [#193](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/193), delivered by [PR #210](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/210) and [PR #213](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/213)

**Description:**  
Implement service that updates `video_assets.status` and `encoding_jobs.status` using direct JDBC writes. Support transitions: `QUEUED` → `PROCESSING`, `PROCESSING` → `READY`, `PROCESSING` → `FAILED`. Store failure reason for failed jobs.

**Acceptance Criteria:**
- Status update method accepts video asset ID, job ID, new status, optional failure reason
- Claim validates latest attempt and conditionally changes both QUEUED rows to PROCESSING in one short JDBC transaction; roll back both if either precondition fails. After an unknown claim COMMIT outcome, read back the pair when DB reconnects, not merely retry the conditional claim: matching latest PROCESSING for encodingJobId/attempt is our own claim under one non-overlapping worker, so continue probe/encode without re-claim; matching QUEUED retries claim. Terminal pair, different attempt or newer job is duplicate/stale and is acknowledged without media work; unresolved readback is held, never acknowledged from non-QUEUED status alone. No claim token/schema change; V5 stays minimal
- Finish conditionally changes both PROCESSING rows to READY (including HLS keys/metadata) or FAILED (safe reason) in one transaction; lost expected state never overwrites a newer status. Read back ambiguous commits: same-attempt READY with the expected keys is success and retains HLS; only a genuinely lost finish cleans an unreferenced prefix
- No transaction/DB connection is held during probe/encode/upload; DB unavailability retries final persistence without re-running media work
- Timestamps are updated (started_at, finished_at)
- Failure reason is stored if status is `FAILED`
- Tests cover expected-state/zero-row semantics, atomic pair rollback, two claims, late finish, lost finish commit response/readback preserving READY HLS, and startup recovery; conditional update races require PostgreSQL evidence
- PostgreSQL fault-injection test: claim COMMIT succeeds but connection drops before response; worker reconnects, reads matching latest PROCESSING pair, encodes to READY and does not leave the pair stuck PROCESSING or ack it as a duplicate

**Dependencies:** Issue 5.2

---

### Issue 5.4: Worker FFprobe Service

**GitHub:** [#194](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/194), delivered by [PR #203](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/203)

**Description:**  
Implement FFprobe service that executes `ffprobe` command to extract duration, width, height, codec, bitrate from raw video. Parse JSON output. Return a metadata DTO; Issue 5.7 persists it in the conditional finish transaction.

**Acceptance Criteria:**
- FFprobe command execution uses configurable path from environment
- Force mov or matroska demuxer from trusted key extension through the fixed ADR-010 table (an unknown extension fails before any tool runs), whitelist file protocol and absolute file: input; typed ProcessBuilder arguments, close stdin, clear environment except PATH/LANG/HOME; do not pass FFmpeg-only -nostdin
- Pass `-max_streams` (`WORKER_MAX_STREAMS`) and the ADR-010 D26 `-codec_whitelist`; a stream whose decoder is not listed fails as UNSUPPORTED_MEDIA
- Select the first video stream with `disposition.attached_pic=0`; use the selected stream's duration, or the format duration when the stream has none (WebM often reports `N/A`), as the one media duration for caps, deadline, disk budget and validation; require that duration and the rotation-corrected dimensions (Display Matrix side data, `tags.rotate` as the fallback) to be finite and positive; round the rotation to whole degrees, normalize it modulo 360 (FFprobe reports [-180, 180], so -90 means 270) and accept only 0/90/180/270; ignore unknown JSON keys; round duration up to whole seconds; store bitrate as null outside the int range
- Extracts duration, width, height, codec, bitrate
- Parses JSON output safely
- Drain capped stderr and bound JSON output; enforce `WORKER_FFPROBE_TIMEOUT_SECONDS` (**to be measured using #124**) and the D26 product caps orientation-neutrally (long side <= `WORKER_MAX_WIDTH`, short side <= `WORKER_MAX_HEIGHT`, duration <= `WORKER_MAX_DURATION_SECONDS`)
- Deadline kills the process tree; codes PROBE_FAILED/PROBE_TIMEOUT/UNSUPPORTED_MEDIA/MEDIA_LIMIT_EXCEEDED from the ADR-010 D28 enum; no fps allowlist
- Returns metadata DTO
- Unit tests cover parsing logic
- Generated #123 fixtures test valid families, negative and positive 90/180-degree rotation tags, key/content family mismatch, truncated file with moov at the end, audio-only, cover-art-only, a decoder outside the allowlist, disguised playlist, timeout and caps; command integration test uses the ADR-010 D25 binary and pins the decoder names

**Dependencies:** Issue 5.2, #123, #124 measurement record

**Implementation note:** this issue (with #123) switches `worker/Dockerfile` to the ADR-010 D25 base (digest-pinned `debian:trixie-slim`, Debian `ffmpeg` and `openjdk-21-jre-headless`) before its FFprobe tests, so 5.4/5.5 and the #124 measurement run the D25 binary; Issue 5.8 adds the hardening

---

### Issue 5.5: Worker FFmpeg HLS Transcoding Service

**GitHub:** [#195](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/195), delivered by [PR #207](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/207)

**Description:**  
Implement the FFmpeg service that turns the probed raw copy into single-quality VOD HLS in the job temp directory, with the ADR-010 D27 profile (#122): H.264 High 8-bit 4:2:0 video, optional AAC-LC stereo audio, MPEG-TS segments and one media playlist named `master.m3u8` with relative `segments/` URIs.

**Acceptance Criteria:**
- FFmpeg command execution uses configurable path from environment
- Force trusted mov/matroska input, -protocol_whitelist file, absolute file: path and -nostdin; typed argument list without shell, cleared environment except PATH/LANG/HOME, capped stderr
- Video: libx264, `-profile:v high`, `-pix_fmt yuv420p`, preset `medium`, CRF 23, x264-chosen level, `-maxrate:v {HLS_VIDEO_MAXRATE_KBPS}k -bufsize:v {2 x HLS_VIDEO_MAXRATE_KBPS}k` (the `k` suffix is required: FFmpeg takes bits per second and bits; the command test asserts `4000k` and `8000k`)
- Geometry: autorotation kept; scale into a box of `HLS_TARGET_HEIGHT` (short side) by 16/9 of it (long side) in display orientation, 1280x720 or 720x1280; never upscale; both dimensions even
- Frame rate: source rate with `-fpsmax 60`; keyframes forced with `-force_key_frames expr:gte(t,n_forced*HLS_SEGMENT_SECONDS)`
- Streams: `-map 0:V:0 -map 0:a:0?`, `-map_metadata -1`, `-map_chapters -1`; audio `-c:a aac -profile:a aac_low -b:a 128k -ac 2 -ar 48000`, never copied; a silent source yields video-only HLS
- HDR and 10-bit sources become 8-bit without tone mapping and the output is tagged BT.709: after scaling, the frames are retagged with `setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709`, and the matching output options `-color_primaries bt709 -color_trc bt709 -colorspace bt709` are kept (on FFmpeg 7.1 the output options alone leave the source's PQ/BT.2020 tags; reproduced in #123). FFmpeg-tagged tests probe the output and assert all three fields are `bt709`; washed-out colours are an owner-accepted known limitation
- HLS: `-hls_time HLS_SEGMENT_SECONDS`, `-hls_playlist_type vod`, `-hls_list_size 0`, `-hls_segment_type mpegts`, `-hls_flags independent_segments`, `-hls_base_url segments/`, segment files `segments/seg_%05d.ts`; the worker creates `hls/segments/` first and rejects relative job paths or paths containing `%`
- Process: `-xerror -nostats -loglevel error -progress pipe:1 -stats_period 1`; `-threads` and `-filter_threads` from `WORKER_FFMPEG_THREADS`; stdout and stderr drained concurrently with bounded readers; the progress parser keeps only the last `out_time_us` and tolerates N/A or negative values
- Exit 0 is not success: run the SECURITY output validation (VOD, ENDLIST, segments present and non-empty, no extra files, EXTINF sum within 1 s of the 5.4 media duration); any failure or non-zero exit is ENCODE_FAILED. FFmpeg deadline `max(WORKER_FFMPEG_TIMEOUT_MIN_SECONDS, WORKER_FFMPEG_TIMEOUT_FACTOR * durationSeconds)` kills the process tree and yields ENCODE_TIMEOUT; values **to be measured using #124**
- Tests: a command-construction test asserts the exact argument list for both demuxers and rejects invalid settings; validator and progress-parser unit tests
- FFmpeg-tagged tests on #123 fixtures with the worker image binary: mp4 h264/aac 1080p30, webm vp9/opus, mkv High10, HEVC Main10 HDR with AC-3 5.1, portrait 720x1280 and 1080x1920, rotation-tagged (check orientation, not only dimensions), silent, odd 641x359, 853x480, 60/120/29.97 fps and scene cuts; each output passes validation, has even dimensions within the box, no upscaling and segment durations near `HLS_SEGMENT_SECONDS`
- Negative tests: a faststart file truncated to 30% fails validation; cover-art-only input fails; the deadline kill uses a tiny test timeout. The #123 valid corpus shows that neither `-xerror` nor the 1-second tolerance rejects a valid file. Keep CI clips short and low-resolution

**Dependencies:** Issue 5.2, #122, #123, #124 measurement record

---

### Issue 5.6: Worker HLS Upload Service

**GitHub:** [#196](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/196), delivered by [PR #211](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/211)

**Description:**  
Upload HLS artifacts to private `vod-hls` under attempt-scoped keys: `video-assets/{videoAssetId}/attempt-{n}/master.m3u8` and sibling `segments/*.ts`. Public API HLS paths remain unchanged and are resolved through the stored master key.

**Acceptance Criteria:**
- Uploads all HLS files from temp directory to `vod-hls` bucket
- Attempt prefixes cannot overwrite another attempt; relative segment URIs match uploaded files
- Return storage locations to the orchestrator; write `hls_bucket`/`hls_master_object_key` only in the successful conditional READY transaction
- Unit tests cover object key generation: lowercase canonical UUID, decimal attempt without padding, segment names matching the API `segmentName` pattern, and an attempt prefix equal to the runbook SQL derivation
- Integration test or manual verification confirms upload

**Dependencies:** Issue 5.5

---

### Issue 5.7: Worker Job Processing Orchestration

**GitHub:** [#197](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/197), delivered by [PR #213](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/213) and [PR #215](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/215)

**Description:**  
Implement main processing orchestrator that coordinates: mark status `PROCESSING` → download raw video → run FFprobe → run FFmpeg → upload HLS → mark status `READY` or `FAILED`. Handle failures at each step.

**Acceptance Criteria:**
- Conditionally claim latest QUEUED asset/job pair through 5.3; after ambiguous claim COMMIT, read back and continue this delivery's matching latest PROCESSING claim without re-claiming. Ack without media work only for confirmed terminal/stale/different-attempt/newer-job outcomes, never just from a failed conditional re-claim
- Test successful claim COMMIT with lost response: reconnect/readback owns PROCESSING, probe/encode/finish to READY, no stuck PROCESSING; DB outage at claim/finish remains never FAILED and never DLQ
- Check free disk twice per ADR-010 D27 (before download: raw size plus `WORKER_DISK_RESERVE_MB`; after probe: reserve plus max(B, 2B - R) with B from `WORKER_OUTPUT_BUDGET_KBPS`) and run a one-second free-space watchdog during encoding and upload; INSUFFICIENT_DISK is a safe failure code, not a new API quota response
- Bounded download into owned `job-*` directory; no symlink/path escape
- Runs FFprobe and keeps its metadata for the finish transaction
- Runs FFmpeg and generates HLS output
- Uploads HLS artifacts to MinIO
- Delete downloaded raw copy when FFmpeg exits, before HLS upload; original raw object stays retained
- Conditionally finish asset/job READY with metadata/HLS keys in one transaction; on media/storage/timeout failure, persist paired FAILED with safe code/timestamps before AUTO ack
- Best-effort delete only the attempt prefix ending `/` after FAILED, lost conditional finish or startup orphan recovery; warn on delete failure without undoing terminal state. Use a dedicated attempt-prefix delete that validates `^video-assets/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/attempt-[1-9][0-9]*/$` and sends Silo `x-minio-force-delete: true` under the existing worker policy, never the generic `ObjectStorage.delete` (a silent no-op for a prefix). A 2xx is logged as delete requested, not confirmed. Crash-orphaned multipart uploads fall under the runbook orphan audit
- Clean owned temp files on every exit. Before listener startup, sweep validated WORKER_TEMP_DIR job-* dirs, log bytes freed, conditionally fail all orphaned PROCESSING pairs as WORKER_INTERRUPTED, delete their attempt prefixes, then enable listener. Startup fails closed if DB recovery cannot finish; assume one non-overlapping worker
- No QUEUED timeout/backend PROCESSING reconciler/heartbeat columns; unpublished QUEUED belongs to backend relay. Manual wedged-JVM restart and confirmed-message-loss procedure follow deployment runbook
- Bounded probe/encode/storage/JDBC waits per operation; DB outage during claim/finish retries in-process with capped backoff delays without FAILED/DLQ or re-encoding. No DB-retry exhaustion, listener/worker shutdown or startup recovery is triggered by the outage alone; the #74 RabbitMQ 4.4 classic baseline evaluates no consumer timeout. Failure codes come from the ADR-010 D28 enum: STORAGE_ERROR for a raw object that is missing or unreadable or an HLS upload that fails after bounded retries, ENCODE_FAILED for output-validation failures, INTERNAL_ERROR for unexpected errors
- Tests cover happy path, truncated/disguised media, process-tree timeout, insufficient disk, raw-copy removal order, failed-prefix deletion/failure, attempt-1/ vs attempt-10/ isolation, lost finish, DB outage, crash/restart/orphan cleanup and redelivery after READY; also truncated-faststart output rejection, cover-art/audio-only rejection, a fake-binary grandchild process-tree kill, and failed-prefix tests against the pinned Silo that assert absence through a backend or root reader while `attempt-10/` and another asset's `attempt-1/` remain

**Dependencies:** Issues 5.3, 5.4, 5.5, 5.6

---

### Issue 5.8: Worker Dockerfile and Environment Config

**GitHub:** [#198](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/198), delivered by [PR #214](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/214)

**Description:**  
Harden the worker Dockerfile that Issue 5.4 moved to the ADR-010 D25 base (FFmpeg and FFprobe from Debian). Document required environment variables in `.env.example`: RabbitMQ credentials, MinIO credentials and bucket names, PostgreSQL connection, FFmpeg/FFprobe paths.

**Acceptance Criteria:**
- Keep the ADR-010 D25 base introduced in Issue 5.4 (digest-pinned `debian:trixie-slim`, Debian `ffmpeg` and `openjdk-21-jre-headless`); CI asserts a non-root `id -u` and the recorded minimum ffmpeg version with `dpkg --compare-versions`, logs the installed versions, and adds the weekly rebuild; the #124 arm64 job builds the same Dockerfile; container OS scan limits stay with #54
- Non-root, read_only root, a disk-backed writable volume (not tmpfs) for WORKER_TEMP_DIR guarded by the raw-size free-disk check, cap_drop ALL, no-new-privileges, pids_limit validated in this issue and sized for JVM plus FFmpeg threads (it counts threads); stop_grace_period 30s; test the real mount layout (disk-backed WORKER_TEMP_DIR and a writable java.io.tmpdir), not tmpfs
- Add the worker temp volume/mount to Compose and document it in INFRASTRUCTURE Persistent Volumes; this does not move the backend TEMP_UPLOAD_DIR out of its container layer
- Worker image builds successfully
- `.env.example`/Compose bind prefetch/concurrency, temp, probe timeout, duration/width/height/stream caps, min/factor encode deadline, `HLS_SEGMENT_SECONDS`, `HLS_TARGET_HEIGHT`, `HLS_VIDEO_MAXRATE_KBPS`, `WORKER_FFMPEG_THREADS`, `WORKER_OUTPUT_BUDGET_KBPS`, `WORKER_DISK_RESERVE_MB` and bounded storage/JDBC waits; policy values from ADR-010 D26-D28, timeouts from #124, never invented placeholders; a setting is already bound by the first PR that required it (D28)
- Worker starts in Docker Compose with correct config
- Manual verification confirms worker can process a job end-to-end

**Dependencies:** Issue 5.7, #74, #124

---

### Sprint 5 Definition of Done

- [x] Worker consumes encoding jobs from RabbitMQ queue
- [x] Worker concurrency is 1 (sequential processing)
- [x] One non-overlapping replica, prefetch 1, startup sweep/orphan failure before listener, 30s stop grace and long-job consumer-timeout evidence
- [x] Worker downloads raw video from MinIO
- [x] FFprobe extracts metadata, persisted with the paired READY/FAILED finish
- [x] FFmpeg generates single-quality HLS output with the ADR-010 D27 profile, validated before READY
- [x] Worker uploads HLS artifacts to MinIO `vod-hls` bucket
- [x] Video asset status transitions: `QUEUED` → `PROCESSING` → `READY` or `FAILED`
- [x] Encoding job status matches video asset status
- [x] Failed jobs store safe diagnostic information
- [x] Worker cleans up temp files after processing
- [x] Restricted media commands, metadata caps, bounded diagnostics, process-tree deadlines/disk check and hardened container verified against #123/#124 fixtures
- [x] Redelivery/poison/DB-outage/lost-finish/crash recovery and failed-attempt-prefix cleanup tested; R-006 remains Open until the 5.7 failure-path evidence exists (4.4 is verified in the Sprint 4 closeout)
- [x] Worker logs job lifecycle events
- [x] Unit and integration tests cover worker modules
- [x] End-to-end test: upload → queue → worker → HLS output verified
- [x] Worker Dockerfile includes FFmpeg/FFprobe
- [x] `.env.example` documents worker environment variables

Verified against `main` at `f83f576` on 2026-11-13, plus the job lifecycle logs added with the closeout; see the [Sprint 5 closeout evidence](../testing/SPRINT-5-CLOSEOUT.md) for the mapping of each item to its issue, tests, CI smokes and limits. The real-worker fault flows and the long-hold broker test are local-only evidence; production deadline values and A1 capacity remain with #124, and upload -> transcode -> HLS playback remains #125 (Sprint 6).

---

## Sprint 6 - Streaming

**Goal:** Implement HLS playback API, authenticated HLS proxy through backend, frontend video player, and playback progress tracking with resume.

**Related Stories:** US-010, US-011  
**Related NFRs:** NFR-005, NFR-006, NFR-016

**Design authority:** [ADR-011](../architecture/adr/ADR-011.md) (owner-approved 2026-11-14 for #104, #105, #107 and #126) together with ADR-010 D14/D22/D27 and the frozen API contract. The issues below summarize it; the ADR governs when they differ.

### Issue 6.1: Backend Playback API

**GitHub:** [#219](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/219), delivered by [PR #226](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/226)

**Description:**  
Implement `GET /api/v1/movies/{movieId}/playback` per API-CONTRACT: authenticate, apply visibility 404 first, then select current READY asset by greatest `(created_at,id)` and return manifest, duration and current user's per-movie resume position.

**Acceptance Criteria:**
- Endpoint requires valid JWT
- Uses the catalog visibility check (ADR-009): a missing, DRAFT or ARCHIVED movie returns 404 `MOVIE_NOT_FOUND` for ROLE_USER and ROLE_ADMIN alike; a `movieId` that is not a UUID returns 400 `VALIDATION_ERROR`
- Uses `findCurrentReadyByMovieId`; pending/failed replacement preserves playback on the previous current asset
- Returns HLS manifest path per API-CONTRACT format: `/hls/video-assets/{videoAssetId}/master.m3u8`
- Returns video duration from `video_assets` metadata of the current asset
- Returns `resumeSeconds` per ADR-011 D11: 0 without progress, or when the stored position clamped to the current asset's duration equals that duration (played to the end, or a shorter replacement); otherwise the clamped position, also for a movie finished at 90%
- Visible movie with no current asset returns 409 VIDEO_NOT_READY; missing/hidden movie is 404 for every playback caller
- Tests cover null/no READY, replacement pending/failed/succeeded, tie ordering, visibility-first 404, and the resume rules including a shorter replacement
- Responses are validated against the frozen contract

**Dependencies:** Sprint 5 complete

---

### Issue 6.2: Backend HLS Proxy Endpoint

**GitHub:** [#220](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/220), delivered by [PR #227](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/227)

**Description:**  
Implement authenticated HLS proxy endpoints per API-CONTRACT.yaml (Stream tag): `GET /hls/video-assets/{videoAssetId}/master.m3u8` (playlist) and `GET /hls/video-assets/{videoAssetId}/segments/{segmentName}` (segments). Validate JWT, check video access, read HLS objects from MinIO, stream to client. Nginx forwards `/hls/*` to backend. Response rules follow ADR-011 D3-D4.

**Acceptance Criteria:**
- Endpoints match API-CONTRACT paths: `/hls/video-assets/{videoAssetId}/master.m3u8` and `/hls/video-assets/{videoAssetId}/segments/{segmentName}`
- Validates JWT from the `Authorization` header only; a valid token sent only as `?access_token=` returns 401 on HLS and API paths (test)
- Validates published movie and requested asset is current READY on every playlist/segment request; non-current/hidden/non-ready/missing is 404, including after a mid-stream switch
- Derives the attempt prefix from stored hls_master_object_key, validates segmentName and streams only those objects from private vod-hls; public paths unchanged
- Streams the whole object with correct Content-Type (`application/vnd.apple.mpegurl` for `.m3u8`, `video/mp2t` for `.ts`), `Cache-Control: no-store`, and `Content-Length` when storage reports the size; a `Range` header is ignored
- Missing or invalid JWT returns 401
- Every not-found case returns 404 `VIDEO_ASSET_NOT_FOUND`: missing object, missing/superseded/non-READY asset, hidden movie, a `videoAssetId` that is not a UUID and an unsafe segment name; the application's own validation never answers 400 on HLS paths, and error responses also carry `Cache-Control: no-store`
- The `ObjectStorage` port distinguishes a missing object (404) from unavailable storage (503) instead of one `IOException`, closes the storage stream when the client disconnects, and a missing object of a current READY asset is logged at WARN as an integrity problem
- A storage read failure before the response starts returns 503 `HLS_STORAGE_UNAVAILABLE`
- HLS authorization failures are logged with request ID and asset ID, never the token
- Integration tests cover current-only playlist/segments, superseded 404, attempt-prefix resolution, unsafe segment names, visibility, the headers and the query-token rejection
- Nginx config forwards `/hls/*` with `Authorization` header and does not cache it

**Dependencies:** Issue 6.1

---

### Issue 6.3: Backend Progress Save and Read API

**GitHub:** [#221](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/221), delivered by [PR #229](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/229)

**Description:**  
Implement the progress endpoints per API-CONTRACT.yaml (Progress tag): `PUT /api/v1/movies/{movieId}/progress` saves the current playback position and `GET /api/v1/movies/{movieId}/progress` returns it. Each accepted update is committed to PostgreSQL before the response; there is no Redis buffer (ADR-011 D9-D12). Require authentication.

**Acceptance Criteria:**
- `PUT` (not POST) accepts the required `videoAssetId`, `currentSeconds` and `finished`, and the optional `durationSeconds` (ignored), per the ProgressRequest schema, and returns 200 with the stored ProgressResponse
- A `videoAssetId` that is not the current asset returns 409 `VIDEO_ASSET_NOT_CURRENT` and stores nothing
- Uses the catalog visibility check (ADR-009); integration tests assert 404 for DRAFT, ARCHIVED and missing movies for ROLE_USER and ROLE_ADMIN
- A visible movie without a current READY asset returns 409 `VIDEO_NOT_READY` on `PUT`
- One transaction: forward-only upsert of `playback_progress` by `last_played_at` (server `Clock`), then the `watch_history` write; an older concurrent write returns the stored newer row and leaves history unchanged
- The server clamps `currentSeconds` to the current asset's duration, stores that duration, and derives `finished` (the request flag, which also stores the position as the duration, or the position at 90% of the duration); a later update below the threshold clears `finished`
- `watch_history`: inserted on the first accepted update, `last_watched_at` advanced afterwards, `completed_at` set once on the first finished update
- `GET` returns the row normalized against the current asset (ADR-011 D11), or `currentSeconds: 0`, `finished: false` and null `durationSeconds`/`lastPlayedAt` without one; it does not require a current asset
- User can only read and update their own progress
- No Redis client, buffer, TTL or scheduled flush is added
- PostgreSQL integration tests cover the transaction, the forward-only guard under concurrent writes, clamping, completion, history and ownership; responses are validated against the frozen contract

**Dependencies:** Issue 6.1

---

### Issue 6.4: Backend Progress Flush Service (withdrawn)

Withdrawn by ADR-011 D9 (owner decision, 2026-11-14): progress is written directly to PostgreSQL in Issue 6.3, so there is no Redis buffer to flush and no scheduled flush service. The number is kept so that existing references stay valid; no GitHub issue is created for it.

---

### Issue 6.5: Backend Continue Watching API

**GitHub:** [#222](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/222), delivered by [PR #235](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/235)

**Description:**  
Implement continue watching endpoint per API-CONTRACT.yaml (History + Progress tags): `GET /api/v1/me/continue-watching` returns movies user started but hasn't finished, ordered by last_played_at descending. Require authentication.

**Acceptance Criteria:**
- Endpoint path is `/api/v1/me/continue-watching` per API-CONTRACT
- Endpoint requires valid JWT
- Returns the caller's movies from `playback_progress` that are not finished and whose position, normalized against the current asset, is above 0 and below its duration; movies without a current READY asset are excluded; these conditions apply before ordering and the limit, and each item carries the normalized progress
- Uses the catalog visibility check (ADR-009): the list excludes non-published movies for every role; integration tests cover DRAFT and ARCHIVED movies for ROLE_USER and ROLE_ADMIN
- Results ordered by `last_played_at` descending, then `movie_id`, limited to the 50 most recent (ADR-011 D11)
- Includes movie metadata and resume position per ContinueWatchingItem schema, without N+1 queries
- No pagination per API-CONTRACT (returns array, not page)
- Tests cover the query logic, ordering, the limit and ownership

**Dependencies:** Issue 6.3

---

### Issue 6.6: Frontend Video Player Component

**GitHub:** [#223](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/223), delivered by [PR #241](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/241), with the manual rows on [PR #242](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/242)

**Description:**  
Create the video player component with hls.js (ADR-011 D1-D8, D13). The player accepts the HLS manifest URL and resume position, authenticates every HLS request, sends progress updates, and handles loading, buffering and error states.

**Acceptance Criteria:**
- Player uses hls.js only, pinned to an exact version (1.5.0 or later): checks `Hls.isSupported()` first, never assigns the manifest to `video.src` or uses `canPlayType`, and shows an unsupported-browser state otherwise
- Player accepts manifest URL and start position props; it loads paused at the resume position through hls.js `startPosition` and never calls `play()` on its own; a rejected `play()` stays paused and is not an error (planned exception, owner decision 2026-11-26: an explicit "Tập tiếp theo" click starts the next episode once, Issue 8.12)
- Every HLS request reads the current access token and sends it in the `Authorization` header; a 401 runs the shared `ApiClient` authentication recovery once (retry with a newer current token, or join the single-flight refresh) and retries that request once; the load-policy retry and the fatal handler share that one budget; only a 401 on the retry, or a refresh rejected with 401, ends the session; the player is destroyed when the signed-in identity changes, and an old identity's callback never ends a newer session
- `ApiClient` exposes that recovery and the authentication snapshot for the player; the player reuses Issue 6.9's refresh-failure classification (a refresh that fails by a network error, a timeout or a 5xx keeps the session; only a 401 ends it), with tests on the HLS path; no token is ever put in a URL and `sendBeacon` is not used
- Player sends progress every 10 seconds while playing, and on pause, seek, `ended` (with `finished: true`), page hide, `pagehide` and unmount; whole seconds; no save before the first play; a save is skipped only when its whole payload (position and `finished`) equals the last successful save, so the `ended` save is always sent; each save carries the `videoAssetId`; at most one save is in flight, later triggers replace one pending snapshot; unload saves use `fetch` with `keepalive` and the latest snapshot; a failed save never interrupts playback; saving stops after 404 or 409, and 409 `VIDEO_ASSET_NOT_CURRENT` also makes the page fetch the playback info again
- Native `<video controls playsinline>` with `aria-label` set to the movie title; no custom control bar
- Error mapping per ADR-011 D7 and its 2026-11-22 addendum: only fatal errors leave the playing state, except a load error that stops loading at once (a 404, a 401 on the retry, a failed recovery), because hls.js 1.7.4 still retries such a fragment of a single-level stream; one `recoverMediaError()` for a fatal media error; fatal network errors mapped by status (401 recovery rule, 404 reloads playback info once and a failed refetch shows Retry, others show Retry); `role="status"` for the initial load, `role="alert"` for fatal states, an `aria-hidden` rebuffering spinner
- Unit tests: non-fatal error ignored; fatal media error recovered once, then the error state; 401 recover-once-retry-once and session expiry; a late 401 of an old token retries without a refresh; a refresh 503 keeps the session; an account change during a refresh; one recovery budget shared with the fatal handler; 404 with and without a new current asset; unsupported state; hls.js path when `canPlayType` answers positively; `video.src` never set to the manifest; start position; rejected `play()`; a fake-timer test of the save triggers, including a pause followed by `ended` within the same second
- Manual evidence: one row per verified browser (current desktop Chrome or Edge, and Firefox, versions recorded) with 60 seconds of playback, a seek, pause and resume, and a reload that resumes; a keyboard-only pass (reach the player, play, pause, seek, volume, fullscreen)
- The automated Chrome playback smoke of ADR-011 (Playwright, part of #125) runs against this player once Issue 6.7 exists

**Dependencies:** Issue 6.2, Issue 6.3, Issue 6.9

---

### Issue 6.7: Frontend Watch Page

**GitHub:** [#224](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/224), delivered by [PR #242](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/242)

**Description:**  
Create watch page that fetches playback info and displays video player. Show movie title, description, and player. Handle not-ready video status.

**Acceptance Criteria:**
- Watch page fetches playback info for movie
- Displays player with HLS manifest and resume position
- Shows movie title and description
- Handles loading state during fetch
- 409 `VIDEO_NOT_READY` shows the viewer-facing availability label ("Processing" or "Not available"); failure codes and messages are never shown to viewers
- 404 `MOVIE_NOT_FOUND` shows the not-found state; other errors show the error state with Retry
- When the player reports that the asset is no longer current, the page fetches playback info again once and reloads the player on a new asset (ADR-011 D7)
- The movie detail page links to the watch page only when the movie can be watched
- Tests cover the loading, ready, not-ready, not-found and error states; the manual rows of Issue 6.6 are run on this page

**Dependencies:** Issue 6.6, Issue 6.1

---

### Issue 6.8: Frontend Continue Watching Page

**GitHub:** [#225](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/225), delivered by [PR #243](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/243)

**Description:**  
Create continue watching page that displays movies user started but hasn't finished. Link to watch page for each movie.

**Acceptance Criteria:**
- Page fetches continue watching list
- Displays movie cards with resume position indicator
- Cards link to watch page
- Loading, empty, error states handled
- Shows the whole array without pagination, per API-CONTRACT, and says that it lists the 50 most recently watched movies

**Dependencies:** Issue 6.5

---

### Issue 6.9: Browser Session Cookie and In-Memory Access Token

**GitHub:** [#230](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/230), delivered by [PR #237](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/237) and [PR #240](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/240)

**Description:**
Implement ADR-012 D1-D3, D7 and the 6.9 part of D9: move the refresh token from JSON bodies and `localStorage` into the HttpOnly `vod_refresh` cookie scoped to `/api/v1/auth`, keep the access token in memory only, protect the auth endpoints with `SameSite=Strict`, an exact `Origin` check and `Sec-Fetch-Site`, and move the SPA's refresh-failure classification here from Issue 6.6. Backend, frontend, API contract, smoke scripts and Postman collections change in one pull request, because the auth contract change is breaking. Must land before Issue 6.6.

**Acceptance Criteria:**
- Login and refresh set `vod_refresh` with `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`, no `Domain`, `Max-Age` equal to the refresh token's remaining lifetime; no response body contains a refresh token; refresh and logout take no body
- Refresh returns 401 and clears the cookie for a missing, unknown, expired, revoked, over-long, duplicated or replayed cookie; a failure to read the token state is 503, not 401; logout is idempotent 204 and always clears the cookie; login revokes a valid refresh token presented with it
- `refresh` and `logout` require an allowed `Origin`; `login` and `register` reject a present, disallowed `Origin`; `Sec-Fetch-Site: cross-site` is rejected on all four with 403 `ORIGIN_NOT_ALLOWED`; tests cover each case, including two `vod_refresh` cookies
- `Secure` can be disabled only with loopback-only allowed origins; startup fails otherwise; `CORS_ALLOWED_ORIGINS` defaults include the Compose edge origin
- `API-CONTRACT.yaml` updated per ADR-012 D2 in the same pull request; every auth response validated against it; cookie attributes tested directly, since the contract validator does not check them
- Login, refresh (including bootstrap) and logout each run inside the cross-tab Web Lock from request to response handling; timeouts abort inside the lock; the "revoke the unused refresh token" clean-up is removed; browser-level tests with controlled response order check both the real cookie and the memory state
- A non-secret `localStorage` marker holds the generation and the signed-in user id (never a token); requests check it before sending and before committing; tabs reconcile on `pageshow`, `visibilitychange` and focus; a token-free `BroadcastChannel` only wakes tabs; tests delay the channel and simulate a restored tab
- The SPA keeps the access token in memory only, bootstraps with one refresh call, and deletes the legacy `localStorage` session key; no token is written to web storage (tests)
- Only a refresh rejected with 401 ends the session; a network error, a timeout or a 5xx keeps it with a retryable error, for JSON requests and bootstrap (tests; a change of the Sprint 2 behaviour)
- A logout the server has not confirmed leaves a non-secret "logout pending" flag; bootstrap retries the logout instead of refreshing until it returns 204 or the user signs in; the UI shows the unconfirmed sign-out with a retry (tests)
- A sign-in as another user in one tab replaces the session in every tab (tests)
- Newman Sprint 2 auth collection and every smoke that refreshes or logs out use a cookie jar and send `Origin`
- Manual check in Chrome and Firefox on the local Compose stack: sign in, reload, two tabs, sign out, sign out while offline

**Dependencies:** #94 (forwarded host and port, before the edge verification)

---

### Issue 6.10: Server-Side Sessions and Bounded Revocation

**GitHub:** [#231](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/231), delivered by [PR #251](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/251)

**Description:**
Implement ADR-012 D4-D6, D8 and the 6.10 part of D9: an `auth_sessions` table with an absolute lifetime, refresh tokens bound to a session, replay revoking the whole session, `users.auth_epoch`, access tokens with `sid` and `ver`, a 5-second JWT clock skew, a per-request session check with a 30-second cache aged from load start, direct database checks for refresh and admin operations, 503 `AUTH_STATE_UNAVAILABLE` when the state cannot be read, a 10-session cap per user and daily pruning. May land after Issue 6.6; must land before public deployment and before the final #125 run.

**Acceptance Criteria:**
- One new Flyway migration (no existing migration edited) creates `auth_sessions`, adds nullable `refresh_tokens.session_id` with a cascading foreign key and an index, and `users.auth_epoch integer NOT NULL DEFAULT 0`; legacy tokens without a session are rejected at refresh; the schema snapshot is updated
- Login creates a session with `expires_at = now + JWT_REFRESH_TOKEN_TTL_DAYS`; rotation stays in the session and never extends it; replaying a rotated token revokes the session; login revokes the session of a presented cookie (PostgreSQL tests, including concurrent rotation)
- Access tokens last `JWT_ACCESS_TOKEN_TTL_MINUTES` (default 5, allowed 1-15; session 1-30 days), are validated with a 5-second clock skew, and carry `sid` and `ver`; a token without them, for a revoked or expired session, a non-active user or an outdated epoch is 401; `.env.example`, Compose defaults and the deployment README's upgrade steps change the TTL from 60 to 5
- The session check uses a Caffeine cache whose entries authorize only while less than 30 seconds have passed since their load started, shares one load per key, and discards a load invalidated while it ran (neither cached nor used for the waiting requests); backend-made changes invalidate after commit (tests with a controllable clock, including a load that is slower than an operator's SQL revocation)
- Refresh and admin operations (`/api/v1/admin/**` and the admin movie writes) read PostgreSQL on every request; a demoted admin is refused on the next admin request (test)
- A failure to read the auth state returns 503 `AUTH_STATE_UNAVAILABLE`, is not turned into 401 by the access-token converter, and clears no cookie; the API contract declares this 503 on every bearer-authenticated operation (tests)
- A user has at most 10 active sessions; the 11th login revokes the oldest (test)
- A daily job deletes sessions ended more than 30 days ago and legacy session-less tokens in bounded batches (test)
- The deployment runbook's disable and role-change steps increment `auth_epoch` and revoke the user's sessions in one transaction; SECURITY's personal-data inventory lists the session tables
- HLS and playback keep their per-request visibility and current-asset checks (existing HLS tests stay green)

**Dependencies:** Issue 6.9

---

### Sprint 6 Definition of Done

- [x] Authenticated users can fetch playback info for ready videos
- [x] Backend HLS proxy streams playlists and segments with JWT validation
- [x] Frontend video player plays HLS content in browser
- [x] Player starts at resume position if available
- [x] Player sends progress updates every 5-10 seconds
- [x] Backend commits each accepted progress update to PostgreSQL before responding (ADR-011 D9)
- [x] Continue watching API returns user's unfinished movies
- [x] Frontend watch page displays player and handles not-ready videos
- [x] Frontend continue watching page shows resumable movies
- [x] Unit and integration tests cover playback and progress APIs
- [x] End-to-end manual test: watch video, close, resume from same position
- [x] Postman collection includes playback and progress endpoints ([Sprint 6 Newman collection](../testing/postman/README.md#sprint-6-streaming-collection), [closeout evidence](../testing/SPRINT-6-CLOSEOUT.md#definition-of-done-evidence))
- [x] Player handles loading, buffering, and error states
- [x] The refresh token lives only in the HttpOnly cookie and the access token only in memory; logout, account disabling and role changes take effect within 30 seconds (ADR-012)

Verified against `main` at `5c2c863` on 2026-11-26, except the manual close-and-resume item, whose hand-run rows ran on branch stacks (the Chrome smoke automates that path on `main`); see the [Sprint 6 closeout evidence](../testing/SPRINT-6-CLOSEOUT.md) for the mapping of each item to its issue, tests, CI run, the Chrome playback smoke and the manual browser rows, and for the limits. Thirteen items had evidence at that closeout. The Sprint 6 Newman collection added for #254 covers episode playback, progress and Continue Watching in the full-stack CI step. The manual browser rows predate the #251 session model and the Firefox row was scripted, not run by hand (accepted by the owner as a deviation from ADR-011 D5), the Chrome smoke was not yet a pull-request check at `5c2c863` (it became the required `chrome-playback` check with #266 for #255), and A1/VPS playback evidence remains with #124, #180 and #233.

---

## Sprint 7 - Content Model and Search

**Goal:** Move the catalogue to the approved content model (optional franchise → title → episode → video asset; a feature film is a title with one episode), build search on titles, and start the UI overhaul with the design system and admin pages.

**Related Stories:** US-005, US-006, US-007, US-012
**Related NFRs:** NFR-010, NFR-013, NFR-016

**Design authority:** [ADR-013](../architecture/adr/ADR-013.md) (content model, merged in #267) and [ADR-015](../architecture/adr/ADR-015.md) (search and discovery, merged in #271) record the owner's decisions of 2026-11-25/26 ([#258](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/258)). The ADRs and the frozen [API contract](../architecture/API-CONTRACT.yaml) govern the issues below.

Also in this sprint, outside the numbered items: the decision record [#258](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/258), the UI brief and UI overhaul phase 1 ([#200](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/200)), the frontend dev proxy ([#121](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/121)), the code health audit ([#239](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/239)), the Sprint 6 Newman collection ([#254](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/254)) and the Chrome playback smoke on pull requests ([#255](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/255), delivered by #266).

**UI decisions for #200 (owner, 2026-11-25/26):** a pink-and-black theme; cinematic density on Home and title pages, compact on browse, search, library and admin; the episode list beside the player on wide screens and below it on narrow ones; Vietnamese everywhere, admin included, with the display title first and the original or romaji name on a second line; navigation "Trang chủ · Phim lẻ · Phim bộ · Anime · Bộ sưu tập" with search and the account menu on the right ("Bộ sưu tập" once collections ship); the provisional name "Yuumé" as a text wordmark, checked for trademark and domain before #250 buys a domain, while the repository and technical identifiers keep their names. The detailed tokens and screens belong to `docs/design/UI-BRIEF.md`, written in its own design pull request under #200 (the file lands with PR #268): its §13 lists the accessibility evidence each UI change carries (NFR-017) and its §14 the three delivery pull requests UX-1a, UX-1b and UX-1c.

### Issue 7.1: Rename Movies to Titles Without Behaviour Change

**GitHub:** [#259](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/259), delivered by [PR #272](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/272)

**Description:**  
A new Flyway migration renames the movie catalogue tables and their `movie_id` columns to titles, with no route, request or response change, so every later slice works on the final names.

**Acceptance Criteria:**
- `movies`, `movie_genres`, `movie_credits` and the `movie_id` columns of those tables, `ratings` and `watchlist_items` become `titles`, `title_genres`, `title_credits` and `title_id`, with their constraint and index names; no committed migration is edited
- `video_assets`, `playback_progress` and `watch_history` keep their columns for Issue 7.2
- Entities, native SQL, constraint constants, fixtures, the schema snapshot and the purge SQL use the new names; backend, Vitest, Newman and the worker stack smoke pass unchanged
- A populated V6 database upgrades cleanly, including runtime-role grants; the slug and in-flight upload 409s still map on PostgreSQL
- Deployed with the fenced sequence of ADR-013 D13: uploads stopped and drained, edge and backend stopped, worker drained, a `pg_dump` restored once into a disposable container, the migration and its checks run with every writer stopped, and the restore-or-roll-forward decision taken before the new backend or worker starts

**Dependencies:** ADR-013 merged (#244)

---

### Issue 7.2: Episode Cutover in One Deployable Step

**GitHub:** [#260](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/260), delivered by [PR #274](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/274)

**Description:**  
Introduce episodes and re-key media, progress and history from the movie to the episode. Backend, Nginx and SPA routes change in one deployable step, or behind a tested bridge that keeps both route families working until the SPA switch lands.

**Acceptance Criteria:**
- One migration transaction adds `episodes` (one backfilled PUBLISHED episode per title), `titles.content_type` and `part_label`, and re-keys `video_assets`, `playback_progress` and `watch_history`; the in-flight index is per episode
- Episode playback, progress and upload endpoints; the Nginx upload location, multipart filter and `ADMIN_ENDPOINTS` cover the episode upload route
- Every S2 row of ADR-013 D11 in the same release: the viewer list and title detail are published-only for every role; admin reads and writes use the admin title routes; `GET /api/v1/titles/{titleId}/episodes` and `GET /api/v1/episodes/{episodeId}`; the episode playback, progress and upload routes; Continue Watching per title; the "S2 contract" renames (rating, watchlist, the asset-list filters) applied to the contract for the issues that implement them later; every reader of the current asset uses one per-episode definition; any temporary bridge is gone when this issue closes
- Creating a title at this stage accepts only `MOVIE` and creates its single `PUBLISHED` episode at ordinal 1 in the same transaction (tested)
- The SPA redirects of ADR-013 D13: `/movies` to `/titles`, `/movies/:id` to `/titles/:id`, `/movies/:id/watch` after an authorized fetch to `/watch/:episodeId` for a `MOVIE` title and to `/titles/:id` otherwise, `/admin/movies/...` to `/admin/titles/...`, all with `replace` navigation under the existing guards
- SPA: `/watch/:episodeId`, the title route, a redirect from `/movies/:id/watch`, Continue Watching with one card per title: the latest interaction on a visible episode is chosen first; a finished one advances only to the immediately following episode when it is visible, playable and unfinished; if the selected unfinished episode loses its playable asset, the card is dropped and no older episode resurfaces; a next-episode card starts from that episode's own saved position; tests cover each of these cases, an older resumable episode and a hidden or unready successor
- Deployed with the fenced sequence of ADR-013 D13: uploads stopped and drained, edge and backend stopped, worker drained, a `pg_dump` restored once into a disposable container, the migration and its checks run with every writer stopped, and the restore-or-roll-forward decision taken before the new backend or worker starts; a test runs the previous SPA build's upload against the deployed configuration: when its movie lookup starts after the cutover, zero body bytes are sent; a tab paused between a successful lookup and its POST may reach the removed path, and then nothing is stored (ADR-013 D13); the same evidence when a bridge is used
- Populated upgrade smoke with an `EXCEPT` bijection on every carried column; a job queued before the migration finishes; PostgreSQL race tests for concurrent uploads; the real-Chrome smoke passes on the new routes
- Rollback boundary documented: the restore decision is taken at the fenced migration checkpoint, before the new backend or worker starts; once either has started, roll forward only (restoring PostgreSQL alone cannot rewind the broker or object store)

**Dependencies:** Issue 7.1

---

### Issue 7.3: Franchises and Series Administration

**GitHub:** [#262](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/262), delivered by [PR #287](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/287)

**Description:**  
The admin groups titles into an optional franchise and manages episodes. A DRAFT or ARCHIVED franchise hides only its own page, strip, references and search name; its PUBLISHED titles stay watchable.

**Acceptance Criteria:**
- `franchises` table and admin CRUD; `titles.franchise_id`/`franchise_order`; episode CRUD, ordering and per-episode publish; admin UI for parts and episodes
- Film invariants (ADR-013): a `MOVIE` title has exactly one episode, at ordinal 1 and `PUBLISHED`; that episode cannot be archived or unpublished on its own, a second episode cannot be added, and a change to `MOVIE` is refused unless the title already has exactly that one published episode; tests cover each refusal
- Deployed with the fenced sequence of ADR-013 D13: uploads stopped and drained, edge and backend stopped, worker drained, a `pg_dump` restored once into a disposable container, the migration and its checks run with every writer stopped, and the restore-or-roll-forward decision taken before the new backend or worker starts
- Visibility tests at three levels; counts exclude hidden items before paging; concurrent reorder tests; fixed statement count per page
- Franchise names join the search tables: a rename rewrites one row and a hidden franchise's name row is never eligible (index-level tests here); for each endpoint, the published and hidden franchise tests belong to the later of that endpoint's issue (7.5 for search, 7.6 for suggestions) and this one
- Until Issue 8.12 ships the viewer pages, any create or update that would leave a title that is not a MOVIE `PUBLISHED` returns 409 `TITLE_PUBLISH_NOT_AVAILABLE` (ADR-013 D4, D5), including changing an already published film to another type (tested as well as the ordinary publish path): before then the title page can open only a film's single episode; admins can still create and prepare a title that is not a MOVIE, and upload and publish its episodes, while the title stays hidden; a test covers the refusal and Issue 8.12 flips it

**Dependencies:** Issue 7.2, Issue 7.4

---

### Issue 7.4: Search Foundation: Normalizer, Search Tables, Indexer and Aliases

**GitHub:** [#261](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/261), delivered by [PR #277](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/277)

**Description:**  
A versioned Java text normalizer (exact and accent-folded keys, Vietnamese đ/Đ included, Japanese kana kept) replaces the `unaccent` extension, which the Compose Flyway role cannot create. Search-owned name and document tables stay in step with every catalog write; the admin manages aliases. Provider descriptions are never indexed; eligible AniList name aliases are, once imported; other TMDB-derived values stay out of the index unless TMDB's permission is recorded in ADR-014.

**Acceptance Criteria:**
- Migration: `title_aliases`, `title_search_names`, `title_search_documents`; the never-written `search_vector` and its index dropped; no extension required
- Every catalog write path rebuilds the affected rows in its transaction; one advisory lock per write attempt; a startup reconciler fills missing or old-version rows
- `GET`/`PUT /api/v1/admin/titles/{titleId}/aliases` (at most 20 aliases)
- Normalizer unit tests (diacritics, đ/Đ, Turkish I, NFD vs precomposed, half-width kana, ガ vs カ, sequel markers); PostgreSQL race tests end equal to a full rebuild

**Dependencies:** ADR-015 merged in #271, Issue 7.1

---

### Issue 7.5: Backend Search API

**GitHub:** [#263](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/263), delivered by [PR #279](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/279)

**Description:**  
Shipped in #279. `POST /api/v1/search` accepts a JSON body per ADR-015 and returns ranked titles with deterministic ordering and stable paging. Each PUBLISHED match has one card. A title with nothing playable stays visible with its catalog availability label ("Đang xử lý" or "Chưa có tập"). Filters use the admin's own data. TMDB-imported genres, cast or year join a filter only after ADR-014 records that TMDB's terms allow that use.

**Acceptance Criteria:**
- Endpoint requires a valid access token and the JSON body defined in ADR-015 D6, including its `q` trimming and length rules and `genre`, `year` and `type` filters. Visibility applies before rank and count.
- Relevance fixture created through the admin API covers Vietnamese with and without diacritics, Japanese exact and partial, romaji aliases, special characters, and description-only, genre-only, actor-only and director-only matches (NFR-010). The fixture selected the `pg_trgm` fallback for queries with no visible strict match under the same filters (ADR-015 D8).
- Results contain only PUBLISHED titles for every role, with 200 and an empty result when nothing visible matches; tests cover DRAFT and ARCHIVED titles for ROLE_USER and ROLE_ADMIN; hidden titles never appear in items, counts or `matchedName`; tied scores keep the total order across pages
- Issue 7.3 owns the franchise-name index rows; franchise-name matching in this endpoint and its published and hidden tests belong to whichever of this issue and Issue 7.3 lands later, so this issue ships independently after Issue 7.2
- `EXPLAIN (ANALYZE, BUFFERS)` recorded on the fixture; query strings absent from the Nginx logs

**Dependencies:** Issue 7.4, Issue 7.2

---

### Issue 7.6: Search Suggestions and Search Page

**GitHub:** [#264](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/264), delivered by [PR #317](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/317)

**Description:**  
Title suggestions (`POST /api/v1/search/suggestions` with a JSON body per ADR-015 D10) and the search page with a suggestion combobox, in the new design system and Vietnamese strings.

**Acceptance Criteria:**
- Endpoint requires a valid access token and applies the `q` rules of Issue 7.5; at most 5 suggestions, each a visible title, with `matchedName` only when an alias or a visible franchise name won the match, from the name tiers only; no person or genre suggestions and no fuzzy matches
- Only PUBLISHED titles for every role, with 200 and an empty result when nothing visible matches; tests cover DRAFT and ARCHIVED titles for ROLE_USER and ROLE_ADMIN; franchise-name matching and its tests belong to whichever of this issue and Issue 7.3 lands later
- No request while an IME composes; 250-350 ms debounce; stale responses dropped
- Combobox keyboard support with `aria-activedescendant`; loading, empty, error and approximate-results states
- A result card opens its title page; selecting a suggestion opens the selected title by its ID (tested with two titles that share a display name); Enter on the input opens the full results

**Dependencies:** Issue 7.5, the UX-1a slice of #200 (tokens, primitives and shells)

---

### Issue 7.7: Seed Script and Search Timings

**GitHub:** [#129](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/129), delivered by [PR #319](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/319)

**Description:**  
An idempotent seed script through the admin API creates titles with episodes, aliases, and Vietnamese and Japanese names, including a 500-title option; list, search and suggestion timings are recorded for NFR-010.

**Acceptance Criteria:**
- The seed recreates a catalogue on an empty stack; no demo data in Flyway
- A 500-title run completes; cold and warm p50/p95 HTTP timings of list, search and suggestions recorded with the commit and machine; list and search are checked against their existing targets in `NFR.md`; suggestion timings are recorded as evidence only (there is no suggestion target)

**Dependencies:** Issue 7.5 for the search row, Issue 7.6 for the suggestion row (the seed script can start earlier)

---

### Sprint 7 Definition of Done

- [x] ADR-013 and ADR-015 merged, and the requirements record (#258) merged
- [x] Titles and episodes live: a populated database upgraded with the bijection check, old watch links redirect, the Chrome smoke passes on the new routes
- [x] Franchise and episode administration works with visibility tests at three levels
- [x] Search on titles: accent-insensitive, aliases, title suggestions, hidden titles never leaked, total order across pages
- [x] Search page and suggestions work with loading, empty and error states
- [x] Seeded 500-title timings recorded ([SR-4 evidence](../testing/SPRINT-7-SEED-TIMINGS.md), #129)
- [x] UI overhaul phase 1 (#200) and the dev proxy (#121) delivered
- [x] Unit, PostgreSQL integration and browser tests cover the above; Postman includes the new endpoints ([#325 follow-up evidence](../testing/SPRINT-7-CLOSEOUT.md#post-closeout-coverage))

Verified against `main` at `09662df` on 2026-12-12; see the [Sprint 7 closeout evidence](../testing/SPRINT-7-CLOSEOUT.md) for the mapping of each item to its issue, pull request, tests, CI run and the Chrome playback smoke, and for the limits. Seven items were met at that baseline. [#325 coverage evidence](../testing/SPRINT-7-CLOSEOUT.md#post-closeout-coverage) adds the missing Postman collection and the PostgreSQL tests for the two uncovered admin reads. "Live" means the Compose stack and the fenced upgrade rehearsals of V7, V8 and V11 on disposable stacks; no deployed environment exists yet. The 500-title timings are recorded, and the first request after a backend start missed the 1-second target for list and search in the slowest of 10 cold starts (#321). Titles that are not a MOVIE stay unpublishable until Issue 8.12 (ADR-013 S4).

---

## Sprint 8 - Library, Player Core and Viewer UI

**Goal:** Implement the library on titles and episodes ("Thư viện của tôi": tracking statuses with the watchlist as one of them, history with deletion and mark-as-watched, a personal rating from 1.0 to 10.0, hiding from Continue Watching, personal custom lists and basic statistics) and one Settings page; the own player control bar with speed, picture-in-picture, theater mode and Auto Next, and always-on Vietsub; the viewer pages with advanced Browse filters, and the series pages with franchise viewing and release order; the discovery rows, the "Mới thêm" and "Mới cập nhật tập" tabs, editorial collections and the Home hero; bulk episode creation for the admin; protected images with variants and the admin image upload; and the media, image, player, library and collection designs with the disk admission and media sandbox their consumers need.

**Related Stories:** US-005, US-006, US-007, US-010, US-011, US-012, US-013, US-014, US-015, US-019, US-020, US-022, US-023, US-024
**Related NFRs:** NFR-004, NFR-005, NFR-007, NFR-016

**Scope decisions:** the owner approved this sprint's scope on 2026-11-25/26 (#258) and expanded it on 2026-12-07/08 ([#299](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/299)): one library hub for the watchlist, history, ratings, Continue Watching and tracking statuses on one set of data (Issues 8.21-8.24); Auto Next on by default with a "Bạn vẫn đang xem chứ?" prompt (Issue 8.28); speed, picture-in-picture and theater mode moved here from Issue 10.9 (Issue 8.29); the subtitle text style (Issue 8.30); the Top Rated and new-episodes Home rows (Issues 8.25-8.26); the Home hero (Issue 8.27); the admin image upload moved here from Issue 9.15 (Issue 8.31) and image variants (Issue 8.32); performance and quality evidence (Issue 8.33). The Trending tab and page, with worldwide trending and the admin "Phim nổi bật" section, ship in the Metadata and Upload milestone (Issue MU.8); no ranking is computed from this site's own viewers (`OUT_OF_SCOPE.md`). At that time ADR-017 (resumable upload) moved to the start of the Metadata and Upload milestone. The later decision in #379 withdraws that plan.

**Scope decisions of 2026-12-09 and 2026-12-12 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)):** on 2026-12-09 the owner made the rating personal, an integer from 1 to 10, with no average, count or ranking of this site's ratings across viewers (Issues 8.3 and 8.7; Issues 8.4 and 8.25 superseded); set the Auto Next countdown to 3 seconds (Issue 8.28); merged "Mới thêm" and "Mới cập nhật tập" into one Home section with two tabs (Issue 8.26); and added personal custom lists (Issue 8.34), basic statistics (Issue 8.36), advanced Browse filters (Issue 8.37), bulk episode creation (Issue 8.38), franchise viewing order, release order and part roles (Issue 8.39) and one Settings page (Issue 8.40); Web Push, Discord, Telegram, Social Feed, Friends and Reviews were removed (`OUT_OF_SCOPE.md`). On 2026-12-12 the owner approved the Sprint 8 plan built on them with conditions: "Mới thêm" counts from the moment a title first becomes truly playable; Top Rated moves to the Metadata and Upload milestone with one verified external score (Issue MU.10); the countdown holds while keyboard focus is in the end card and Escape in the player cancels it; bulk episode creation stays in this sprint; the owner approves each screen's mockups before that screen is built; avatar, password change and theme are deferred. The owner's independent review of that plan, forwarded on 2026-12-12, added: no separate "Phim nổi bật" Home row (the hero and pinned collections, one pinned by default, from 0 to 3 as the admin sets; Issue 8.15), recommendations seeded by ratings of 8 or more (Issue 8.14), Browse genres matched with AND by default, limits of 50 custom lists per viewer and 1,000 titles per list, and two batches of mockups. The owner also accepted the review items R8-01 to R8-10 on 2026-12-09; they are handled inside the acceptance criteria of the existing issues, not as new issues.

**Batch A** ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md)). The watch page focuses the player once on entry. Its shortcuts work only while it has focus (Issue 8.8), and Settings lists them as help (Issue 8.40). Issue 8.35 is deferred until after the MVP. Home keeps the event of Issue 8.26. Personal Smart Lists remain a high-priority research candidate for Sprint 9/10.

**Design authority:** [ADR-013](../architecture/adr/ADR-013.md) (merged with #267) for the title and episode level of Issues 8.1-8.7 (watchlist and rating per title, history per episode; their paths follow the contract as ADR-013 amends it); the following are written in this sprint before the items that need them (ADR-022 merged in #311, ADR-018 in #313 and ADR-016 in #316 with its amendment in #320, ADR-020 approved for #199, ADR-019 and ADR-021 accepted for #247 and #306): ADR-022 (library and tracking, [#130](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/130)), ADR-016 (its Sprint 8 part: the disk ledger with a reservation kind for resumable upload sessions and the encode's byte ceiling, the sandbox interface, the two-stage probe and stream selection, the post-encode stage with the HLS integrity decode; designed under [#190](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/190)), [ADR-020](../architecture/adr/ADR-020.md) (images, [#199](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/199)), ADR-018 (player controls and Auto Next, [#249](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/249); it amends ADR-011 D6 and D8 and ADR-013 D4), ADR-019 (subtitles and timed metadata, [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247)), ADR-021 (collections and the hero), the R4 ADR-015 amendment (caller-specific recommendations, effective MAIN next part, the Home order and first-availability tabs) with ADR-013 D5–D7 and the PostgreSQL privilege contract for recording first availability and an ADR-013 amendment (the Browse filters of Issue 8.37, the expected episode count, bulk episode creation and franchise part roles, with the UI brief phase 2 of [#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304)). Since #327 also: an ADR-022 amendment (the personal rating, custom lists and statistics) and the ADR-018 amendment of #327 itself (the 3-second countdown and the Settings page).

**GitHub issues:** [#299](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/299) (this scope record), [#130](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/130) (ADR-022 and the `/me/library` contract), [#300](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/300) (library backend: Issues 8.1-8.3 and 8.21-8.23), [#301](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/301) (library page: Issues 8.5-8.7, 8.24 and the UI of 8.36), [#131](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/131) (profile edit UI), [#190](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/190) (ADR-016 and Issue 8.16), [#302](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/302) (Issues 8.17-8.18), [#199](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/199) (ADR-020), [#303](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303) (Issues 8.19-8.20 and 8.31-8.32), [#249](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/249) (ADR-018, Issues 8.8 and 8.29), [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) (ADR-019, Issues 8.9-8.10 and 8.30), [#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304) (UI brief phase 2 and the ADR-013 amendment, Issues 8.11-8.12 and 8.28), [#305](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/305) (ADR-015 amendment, Issues 8.13-8.14 and 8.26), [#306](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/306) (ADR-021, Issues 8.15 and 8.27) and [#307](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/307) (Issue 8.33 and the closeout). [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327) records the decisions of 2026-12-09 and 2026-12-12; the GitHub issues of Issues 8.34 and 8.36-8.40 are created or rewritten after it, and #300 and #305 no longer carry the superseded Issues 8.4 and 8.25.

The criteria of Issues 8.8-8.34 and 8.36-8.40 summarize the approved plan; exact acceptance wording and sequencing are settled by the owning ADR, ADR-013, ADR-016, ADR-018 and ADR-022 merged, ADR-020 approved and the ADR-019 and ADR-021 designs delivered in [#380](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/380): ADR-022 for Issues 8.1-8.7 and 8.21-8.24 where it replaces their contract wording, and its amendment for the personal rating of Issues 8.3 and 8.7 and for Issues 8.34 and 8.36; ADR-018 for Issues 8.8, 8.10, 8.28 and 8.29 and the player preferences of Issue 8.40; the ADR-013 amendment for Issues 8.37-8.39; ADR-019 for Issues 8.9, 8.10 and 8.30, ADR-013 and the UI brief for Issues 8.11-8.12, with an ADR-013 amendment for their contract and schema additions (the Browse `type` filter and the expected episode count, as ADR-013 D11 rows), written in the UI brief phase 2 pull request of #304 before any code, the ADR-015 amendment for Issues 8.13-8.14 and 8.26, ADR-021 for Issues 8.15 and 8.27, ADR-016 for Issues 8.16-8.18 and 8.20, ADR-020 for Issues 8.19-8.20 and 8.31-8.32. Until a design merges, the frozen ADRs govern.

### Issue 8.1: Backend Watchlist Service and API

**Level (ADR-013):** per title. "Movie" in the criteria below means the title, and `{movieId}` becomes the title ID in the path ADR-013 sets.

**Library (owner, 2026-12-07, #299):** the watchlist becomes "Danh sách của tôi", the view of every title with a tracking status (Issue 8.21); adding a title sets "Dự định xem". There is no second list. ADR-022 (#130) sets the paths and paging that replace the path and array criteria below; the visibility, ownership and duplicate rules stay.

**Contract ([ADR-022](../architecture/adr/ADR-022.md) D1, D10, D12):** `GET /api/v1/me/library` (server pages; `view=ALL` or `TRACKED`, a `status` filter, `sort=recent` or `title`; from the amendment of 2026-12-14 also `view=UNTRACKED` and `sort=rating_desc`) and `PUT`/`DELETE /api/v1/me/library/{titleId}` with a `{status}` body replace the three `/api/v1/me/watchlist` operations, the Watchlist tag and the array named below; `TitleDetail.libraryStatus` replaces `inWatchlist`.

**Description:**  
Implement watchlist service with add, remove, list operations per API-CONTRACT.yaml (Watchlist tag): `PUT /api/v1/me/watchlist/{movieId}` (add), `DELETE /api/v1/me/watchlist/{movieId}` (remove), `GET /api/v1/me/watchlist` (list). Require authentication. Enforce ownership.

**Acceptance Criteria:**
- PUT /api/v1/me/watchlist/{movieId} adds movie to watchlist (not POST)
- DELETE /api/v1/me/watchlist/{movieId} removes movie from watchlist
- GET /api/v1/me/watchlist lists user's watchlist (returns array, not paginated per API-CONTRACT; #130 decides whether it becomes server-paginated)
- Duplicate prevention on add
- Watchlist scoped to authenticated user
- Uses the catalog visibility check (ADR-009); integration tests assert 404 for DRAFT, ARCHIVED and missing movies for ROLE_USER and ROLE_ADMIN, and lists exclude non-published movies
- Unit tests cover service logic
- Integration tests cover ownership enforcement

**Dependencies:** Issue 7.2 (the title level; no longer in parallel with Sprint 7)

---

### Issue 8.2: Backend Watch History Service and API

**Level (ADR-013):** history rows per episode, listed with their title; visibility follows the episode and its title.

**Library (owner, 2026-12-07, #299):** deleting history and marking an episode watched are Issue 8.23; they are operations of the progress service, so the rule below (no second writer) stays. The history order ends with the episode ID as its tie-break (ADR-022, #130).

**Contract ([ADR-022](../architecture/adr/ADR-022.md) D6, D10):** `GET /api/v1/me/history` orders by `last_watched_at DESC, episode_id DESC` in server pages, with visibility before paging and counting; the deletions are `DELETE /api/v1/me/history?scope=ALL`, `/api/v1/me/history/titles/{titleId}` and `/api/v1/me/history/episodes/{episodeId}`.

**Description:**  
Implement the watch history read API per API-CONTRACT.yaml (History tag): `GET /api/v1/me/history` returns paginated watch history. The rows are written by the progress transaction of Issue 6.3 (ADR-011 D12); this issue adds no second writer. Require authentication. Enforce ownership.

**Acceptance Criteria:**
- Endpoint path is `/api/v1/me/history` (not `/api/v1/users/me/watch-history`) per API-CONTRACT
- Watch history rows come from Issue 6.3: created on the first accepted progress update, `completed_at` set on the first finished update
- User can list their own watch history ordered by last_watched_at descending
- Watch history scoped to authenticated user
- Uses the catalog visibility check (ADR-009): results contain only PUBLISHED movies for every role, with 200 and an empty result when nothing matches; integration tests cover DRAFT and ARCHIVED movies for ROLE_USER and ROLE_ADMIN
- Pagination supported per HistoryPageResponse schema
- Unit tests cover service logic
- Integration tests cover ownership enforcement
- At the episode level (ADR-013): a hidden episode under a published title, and every episode of a hidden title, is excluded from the list and the count; two episodes of one title keep separate rows

**Dependencies:** Issue 6.3 (progress tracking triggers history), Issue 7.2

---

### Issue 8.3: Backend Rating Service and API

**Level (ADR-013):** per title. "Movie" in the criteria below means the title.

**Library (owner, 2026-12-07, #299):** a viewer can also delete their rating (`DELETE` on the same path, ADR-022); the rated titles are a tab of the library page (Issue 8.24).

**Personal rating (owner, 2026-12-09, 2026-12-12 and 2026-12-14, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327), [#336](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/336)):** the rating is the viewer's own score of a title, a decimal from 1.0 to 10.0 in steps of 0.1 (owner, 2026-12-14; an integer from 1 to 10 from 2026-12-09 until then). No average, count or ranking of this site's ratings across viewers is computed or returned anywhere, admin included, so Issues 8.4 and 8.25 are superseded. A viewer's own statistics (Issue 8.36) show figures from that viewer's ratings, which the owner confirmed on 2026-12-14; they count only that viewer's ratings and are shown only to that viewer. A rating is never set or changed by the admin or by a metadata provider; an external reference score, when one ships (Issue MU.9), is shown apart and never blended with it. ADR-022 D9, as amended on 2026-12-13 (#330) and 2026-12-14, replaces the 1-5 scale and the aggregate fields and governs the contract below.

**Contract ([ADR-022](../architecture/adr/ADR-022.md) D9, as amended):** `DELETE /api/v1/titles/{titleId}/rating` answers 204 whether or not a rating existed; `GET /api/v1/me/ratings` lists the rated titles. `RatingResponse` and the title APIs carry the viewer's own rating only; the amendment removes `averageRating` and `ratingCount`.

**Description:**  
Implement rating service with create/update operation per API-CONTRACT.yaml (Rating tag): `PUT /api/v1/titles/{titleId}/rating` (the path the contract carries after Issue 7.2, ADR-013) creates or updates user's rating. Require authentication. Enforce ownership.

**Acceptance Criteria:**
- Endpoint is PUT /api/v1/titles/{titleId}/rating (singular "rating", not "ratings") per API-CONTRACT as amended by Issue 7.2 (ADR-013)
- User can create or update their own rating for a movie
- Rating value is a decimal from 1.0 to 10.0 in steps of 0.1, a JSON number in the viewer's units (owner, 2026-12-14): 8, 8.0 and 8.70 are accepted; a value below 1.0 or above 10.0, a value with more than one decimal place once trailing zeros are removed (8.55), null or a missing value are 400 `VALIDATION_ERROR` before any write, never rounded; a string, boolean, array or object is 400 `MALFORMED_REQUEST`
- Uses the catalog visibility check (ADR-009); integration tests assert 404 for DRAFT, ARCHIVED and missing movies for ROLE_USER and ROLE_ADMIN
- Users cannot rate on behalf of another user
- No response carries an average or count of this site's ratings across viewers, for any role
- Unit tests cover validation and service logic
- Integration tests cover ownership enforcement
- Note: GET endpoint for retrieving user's own rating is NOT in API-CONTRACT; the title detail response's `userRating` provides this

**Dependencies:** Issue 7.2; the ADR-022 amendments and their API contract changes (1.0-10.0 in steps of 0.1, no `averageRating` or `ratingCount`) merged

---

### Issue 8.4: Backend Aggregate Rating in Movie APIs (superseded)

Superseded by the owner's decision of 2026-12-09 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)): the rating is personal (Issue 8.3), and no API returns an average or count of this site's ratings across viewers, admin included. Nothing of this issue is implemented. The pull request that implements the personal rating of Issue 8.3 removes `averageRating` from the title APIs together with every producer, decoder and fixture (the ADR-022 amendment), and the rule that a cache follows only a measured need stays for every read path (Issue 8.33, ADR-011 D9). The number is kept so that existing references stay valid; #300 no longer carries it.

---

### Issue 8.5: Frontend Watchlist UI

**Level (ADR-013):** titles, as Issue 8.1.

**Library (owner, 2026-12-07, #299):** the watchlist becomes a view in the library (Issue 8.24, now under "Phim của tôi" in [M8](../design/mockups/phase-2/m8-library.html)), and the button sets or clears the tracking status.

**Contract ([ADR-022](../architecture/adr/ADR-022.md) D1):** the button sends `PUT /api/v1/me/library/{titleId}` with `PLANNING` or another status, and `DELETE` to remove the title; its state comes from `TitleDetail.libraryStatus`; the list is `GET /api/v1/me/library?view=TRACKED` in server pages.

**Description:**  
Create watchlist page showing user's saved movies. Add "Add to Watchlist" / "Remove from Watchlist" button on movie detail page.

**Acceptance Criteria:**
- Watchlist page fetches and displays user's watchlist
- Movie cards link to detail page
- Add/remove button on movie detail page
- Button state reflects current watchlist status
- Loading, empty, error states handled
- Pagination if list is long

**Dependencies:** Issue 8.1

---

### Issue 8.6: Frontend Watch History UI

**Level (ADR-013):** episodes with their title, as Issue 8.2.

**Library (owner, 2026-12-07, #299):** the history page becomes the "Lịch sử" tab of the library page (Issue 8.24), with the deletions of Issue 8.23.

**Contract ([ADR-022](../architecture/adr/ADR-022.md) D6, D10):** server pages of `GET /api/v1/me/history`, including an emptied last page; each deletion names its scope and its operation.

**Description:**  
Create the watch history page showing the user's recently watched episodes with their title. Display the last watched timestamp.

**Acceptance Criteria:**
- Watch history page fetches and displays user's history
- Episodes ordered by last watched descending
- Each card names the title and the episode and links to the title page or to the episode's watch page
- Loading, empty, error states handled
- Pagination if list is long

**Dependencies:** Issue 8.2

---

### Issue 8.7: Frontend Rating UI

**Level (ADR-013):** titles, as Issue 8.3.

**Contract ([ADR-022](../architecture/adr/ADR-022.md) D9, as amended):** the viewer can also remove their rating (`DELETE /api/v1/titles/{titleId}/rating`).

**Personal rating (owner, 2026-12-09 and 2026-12-14, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)):** the component shows the viewer's own score from 1.0 to 10.0 in steps of 0.1 and no average or count of other viewers' ratings. Its place on the title page comes from the mockups the owner approves (#304).

**Description:**  
Add rating component on movie detail page. User can submit, update or remove their own rating, a decimal from 1.0 to 10.0 in steps of 0.1.

**Acceptance Criteria:**
- Rating component sets a score from 1,0 to 10,0 in steps of 0,1 with ten integer "Chấm nhanh" buttons and a direct input that accepts a comma or a point ([F01 approved 2026-12-15](../design/mockups/phase-2/APPROVALS.md)), shows it with one decimal place and a decimal comma ("8,7"), refuses a value with more than one decimal place once trailing zeros are removed ("8,70" is 8,7 and accepted; "8,55" is refused), and shows "Chưa chấm" when the viewer has no rating
- F01 is shared by M4-A and M8 and reusable on M4-B and M5. Presets and direct input only change the draft and its comment. Explain fractional input, keep the comment out of live announcements and save only on confirmation. No slider or increment/decrement controls.
- Component pre-fills user's existing rating if available
- User can submit, update or remove the rating
- No average or count of this site's ratings across viewers is displayed anywhere
- Loading and error states handled
- Success feedback on rating submission

**Dependencies:** Issue 8.3

---

### Issue 8.8: Player Controls Foundation

**GitHub:** [#249](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/249) (this issue and Issue 8.29; the core moved from Sprint 10 by owner decision 2026-11-26, the milestone on 2026-12-08)

**Description:**  
An own React control bar on the current hls.js player: play and pause, ±10 s, volume, time, fullscreen, hotkeys always active only while the player has focus, shortcut help, a single-level quality menu, buffered ranges and a time tooltip, auto-hide, status announcements and the accessible menu-button pattern the audio and chapter menus reuse. A temporary build-time switch returns to native controls until the keyboard checks pass.

**Acceptance Criteria:**
- On the first ready state, focus the player once without scrolling unless the viewer has already chosen another target. The "Phím tắt" help matches [ADR-018 D3](../architecture/adr/ADR-018.md#d3-keyboard), including 0 to seek to the start.
- Hotkeys ignore text inputs, IME composition and modifiers; auto-hide never hides a focused control; one `Hls` instance; request counts of the ADR-011 2026-11-22 addendum unchanged
- Chrome run on the real stack: 60 s playback, keyboard seek and fullscreen; axe scan; manual keyboard-only rows in Chrome or Edge and Firefox (a screen-reader row is optional, owner decision 2026-12-09)

**Dependencies:** ADR-018 with its #341 amendment merged, Chrome smoke on pull requests (#255)

---

### Issue 8.9: Subtitle Tracks Backend

**GitHub:** [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) (backend part)

**Description:**  
> **Release gate.** [ADR-019](../architecture/adr/ADR-019.md) requires private ingest followed by mandatory per-asset Vietnamese release review, preferably with admin-prepared vi dialogue and signs on clean video, with licensed confirmed Vietnamese hardsub as fallback. Review batch matches and preview offsets against the actual cut. A missing subtitle file does not block private video intake. HARD adds no overlay and needs no sign translation. P17/P18 bring forward read-only Admin Preview. D5 maps the contract amendments. Test D1 races and D2 denial before writes.

Admin upload of WebVTT and SRT (converted to WebVTT by a Java parser), stored privately per asset, served through an authenticated viewer route and listed in PlaybackInfo.

**Acceptance Criteria:**
- Admin-only before the multipart parse; 413 at the edge; malformed, non-UTF-8, oversized or over-long files rejected with storage untouched; markup reduced to an allowlist
- Tracks are served only for the asset a viewer may play: until Issue 9.6 ships, the visible episode's current READY asset; afterwards, the activated asset. Hidden, DRAFT, ARCHIVED or any other asset returns 404 in both stages; signed-out 401; `no-store` and `nosniff` on every response

**Dependencies:** Issue 7.2, ADR-019 merged

---

### Issue 8.10: Subtitle Menu and Renderer

The issue heading is retained for existing links. ADR-019 replaces the menu with always-on rendering.

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** 8.9–8.10 require safe i/b/u parsing, explicit season and episode matching with duplicate and gap holds, authenticated HLS, waveform, sampled jumps, signed ms offset and undo. Invalidate review after file, asset or anchor changes. Test always-on vi, HARD without extra layers and bounded retry.

**Description:**  
Always show approved Vietnamese dialogue and available sidecar signs. Use the bounded authenticated reader, hidden text tracks and responsive overlay, or verified HARD alone. No subtitle menu or remembered selection.

**Acceptance Criteria:**
- Sync after seek, pause, speed and reload in Chrome and Firefox; a subtitle 404 keeps the video playing; 401 recovery; no request after sign-out

**Dependencies:** Issue 8.8, Issue 8.9, Issue 8.19 (body reader)

---

### Issue 8.11: UI Overhaul Phase 2: Viewer Pages

**Description:**  
Home, browse ("Phim lẻ", "Phim bộ", "Anime"), the title header and the Continue Watching page in the new design system and Vietnamese strings; cinematic density on Home and title pages, compact on library, and the [M3 Grid](../design/UI-BRIEF.md#m3-browse-and-search) on Browse and Search.

**Expanded (owner, 2026-12-07, #299):** each Home row loads and fails on its own, and a row without enough eligible titles is hidden; Browse filters by genre, year and type ("Phim lẻ", "Phim bộ", "Anime") with sorting, so the title list API gains a `type` filter (an ADR-013 D11 row added by the ADR-013 amendment of #304); Continue Watching stays a Home row, and its page becomes a tab of the library page (Issue 8.24); the hero is Issue 8.27. The layouts come from the UI brief phase 2 (#304), which the owner approves before this issue starts.

**Changed (owner, 2026-12-09 and 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)):** the advanced Browse filters (viewing progress, library status, the viewer's own rating, genres matched with AND or OR, a range of years) are Issue 8.37; "Mới thêm" is a tab of the Home section of Issue 8.26, no longer a row of its own. The owner approves the mockups of each screen before that screen is built, in two batches (the forwarded review of 2026-12-12).

**Acceptance Criteria:**
- Screens and states at 1280, 1440 and 1920 px; layout-shift and first-viewport image budgets; keyboard rows and axe; no fake data (no match scores or view counts)
- A failing row leaves the rest of Home working; Browse filters and sorting combine with server paging
- M3 uses a single [viewer UI contract](../design/UI-BRIEF.md#m3-browse-and-search) for old links and new navigation. Verify 24 cards per full page, explicit legacy Browse sorts, keyword privacy, history, focus and past-end recovery.

**Dependencies:** UI overhaul phase 1 (#200), Issue 7.2, the UI brief phase 2 and the ADR-013 amendment (#304). P20b integrates M3 after both backend PRs in [Issue 8.37](#issue-837-advanced-browse-filters).

---

### Issue 8.12: Franchise, Part and Episode Pages

[Owner refinement, 2026-12-17](../design/OWNER-UI-REFINEMENT-2026-12-17.md) applies to 8.12 and the
8.39 part rail. Use existing metadata only. Keep the D9 action in the title area (A2), previous in the list.
Research a compact episode-number grid for long series later. It does not replace the detailed list here.

**Description:**  
Franchise page with the part strip, title page with the episode grid and part switcher, watch page with the detailed episode list (beside the player on wide screens, below on narrow ones, [owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md), [M7](../design/mockups/phase-2/m7-watch.html)), previous and next episode, Continue Watching per title, and the "Tập tiếp theo" button that starts the next episode once (never on reload or a shared link). Lifts the Issue 7.3 guard, so titles that are not a MOVIE can be published; a test publishes a series title and navigates its episodes.

**Expanded (owner, 2026-12-07, #299):** the episodes show as a grid or a list with each episode's state (watched, in progress) and synopsis; the title labels the visible, playable and optional admin-entered expected counts (for example “12 tập hiện có · 8 tập phát được · dự kiến 28 tập”). Separately, the caller’s completed count describes viewing progress (for example “Đã xem 5/8 tập phát được”). The expected count never creates episodes ([ADR-013 D16](../architecture/adr/ADR-013.md#d16-series-navigation-and-expected-episode-count)); the viewing order is the admin's franchise order, with release order as an alternative, and each part's role is Issue 8.39 (owner, 2026-12-09, #327); marking watched and restarting come from Issue 8.23; automatic playback of the next episode is Issue 8.28. The ADR-013 amendment of #304 defines the expected count in the schema and the contract before code; a new Flyway migration adds it.

**Acceptance Criteria:**
- Two-episode tests: finished last episode with a next one; hidden or unready next episode
- "Tập tiếp theo" starts once; reload, back and forward, Retry and a deep link stay paused
- The expected count never creates, reveals or reorders episodes

**Dependencies:** Issue 7.3, Issue 8.11, Issue 8.8/#249, the merged R5b amendment (#304), P-B1 part roles and the approved series viewer mockups, including M7.

---

### Issue 8.13: Similar Titles

**GitHub:** [#305](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/305).
[PR #359](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/359) delivers the
[ADR-015 D12](../architecture/adr/ADR-015.md#d12-similar-titles-rc-1-backlog-issue-813) backend.
The "Tương tự" title-page shelf shipped in [#369](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/369). In UX-3/RC-1 UI prefer large posters and put a visible title below
each poster. Both the poster and the name open the corresponding title detail.

[PostgreSQL and API tests](../../backend/common/src/test/java/com/vodplatform/search/SimilarTitlesApiIntegrationTests.java)
cover the ranking and visibility rules below, text reasons, snapshot consistency and fixed statement counts.
[Newman](../testing/postman/README.md) exercises the route through Nginx.

**Description:**  
"Tương tự" on the title page, from shared genres and people of the admin's own data (TMDB-imported genres or people only after ADR-014 records that use as allowed); reasons shown as text, no score.

**Acceptance Criteria:**
- A candidate shares at least one genre with the title (a person-only match is rejected by a fixture); the title itself, its visible franchise, unplayable and hidden titles excluded; deterministic order, one per franchise; fixed statement count

**Dependencies:** Issue 7.2, Issue 7.4

---

### Issue 8.14: "Vì bạn đã xem X" Home Row

**GitHub:** [#305](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/305); [RC-2 backend verification](../testing/RECOMMENDATIONS.md).
The RC-2 API shipped in [#368](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/368) and the personal Home row in [#369](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/369). The API follows [ADR-015 D13](../architecture/adr/ADR-015.md#d13-the-personal-row-rc-2-backlog-issue-814).

**Description:**  
Choose one visible title rated `>= 8.0` by the caller, ordered by rating update time, or fall back to the
latest visible episode completion on a visible title the caller has not rated `<= 6.0`. Use the timestamp and
title UUID order from D13. When the caller completed the seed's last visible episode and its franchise is
visible, start with the first eligible later part of effective role `MAIN` in franchise viewing order. Skip
hidden, unplayable, started, rated and `DROPPED` candidates. Append D12 similar titles with the same caller
exclusions before deduplication and limit. Max 12 items. Hide the row below three items unless it has a next part.

**Acceptance Criteria:**
- Verify exact decimal boundaries `6.0/6.1` and `7.9/8.0`, timestamp and UUID ties, ADR-022 completion actions,
  effective `MAIN` including a null member role, and the skip rules. The franchise strip and episode Auto Next
  follow their existing contracts.
- Test caller isolation, Admin Preview, `Cache-Control: no-store`, an empty row, and a fixed statement count
  in one consistent snapshot.

**Dependencies:** Issue 7.3, delivered ADR-022 library completion and decimal ratings (Issue 8.3), Issue 8.13,
merged R4 amendment (#305), and effective franchise role served by P-B1 (Issue 8.39).

---

### Issue 8.15: Editorial Collections

[P26 implementation and verification](../testing/EDITORIAL.md) for #306 covers editorial collections and the shared administration of Issue 8.27.

**Description:**  
Admin-curated collections with a Collections page, title chips and pinned Home rows (hidden below four visible titles): one pinned collection by default, from 0 to 3 as the admin sets (the owner's forwarded review of 2026-12-12, #327); covers are a collage of visible members. There is no separate "Phim nổi bật" Home row: the hero (Issue 8.27) and a pinned collection fill that role (same review). The "Phim nổi bật" section of the Trending page stays with Issue MU.8. "Bộ sưu tập" appears in the navigation once this ships.

**Acceptance Criteria:**
- Draft, archive and restore tests; hidden members excluded before counts; fixed query counts

> [ADR-021](../architecture/adr/ADR-021.md) C1–C2 requires unpinned restore and first publication defaults. Test explicit zero pins, reorder races, filter-before-count and D3 fixed SQL budgets.

**Dependencies:** ADR-021 merged, Issue 7.3, Issue 8.11

---

### Issue 8.16: Shared Upload and Worker Disk Admission

**GitHub:** [#190](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/190) (ADR-016 and the local implementation, Sprint 8 milestone since 2026-12-08; its target-VM measurement is a row of #137 in the Pre-production gate)

**Description:**  
One disk ledger for the one-shot upload spool, encode downloads, the post-encode stage and image jobs, with a disk-admission pause and drain for disk maintenance and a free-disk pre-check. Under #379, UPLOAD_SESSION stays reserved and unused. References to ADR-017 in ADR-016 describe the earlier plan and do not change the ledger. The backup drain of Issue 9.12 and a queue pause are separate mechanisms that never share this switch (ADR-016 D7).

**Acceptance Criteria:**
- Refusal before the multipart body is parsed; a running encode's reservation is never reclaimed by time alone; crash and ambiguous-commit tests

**Dependencies:** ADR-016 merged

---

### Issue 8.17: Media Sandbox

**Description:**  
A separate container for decoding untrusted inputs (admin images now, VC-1 later): no network, read-only root, dropped capabilities, CPU, memory and PID limits, job-scoped scratch, inside the worker's single admission slot.

**Acceptance Criteria:**
- Network egress and writes outside scratch refused; limits enforced; a restart reclaims a job once with no overlapping run

**Dependencies:** ADR-016 merged

---

### Issue 8.18: Stream Selection and Wider Audio Support

**Description:**  
A two-stage probe (header inventory, then the unchanged strict probe on a verified selected copy), caps of 32 input streams and 4 audio tracks, DTS and TrueHD decoded to AAC stereo, PGS always preserved as a `.sup` file whether or not rendering ships, dropped tracks visible to the admin.

**Acceptance Criteria:**
- Generated fixtures: web release, fansub with many streams and fonts, DTS, Blu-ray-like remux, MP4 with cover art, no usable audio fails; cap plus one overflow; memory peak with many attachments measured

**Dependencies:** ADR-016 merged, Issue 8.17

---

### Issue 8.19: Protected Image Serving

[#303](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303) PR1 delivers this slice.
[ADR-020 D1](../architecture/adr/ADR-020.md#d1-ownership-and-delivery-order) maps all three PRs.

**Description:**  
Images served by an authenticated GET to a Blob URL with `no-store`, following the catalog visibility rule, with the generated text poster as the 2:3 fallback. Builds the bounded authenticated body reader that subtitles reuse.

**Acceptance Criteria:**
- DRAFT or hidden image 404, signed-out 401; no Blob URL survives sign-out or an identity switch
- Test [ADR-020 D3](../architecture/adr/ADR-020.md#d3-reads-and-display-authority) with late Silo completions after timeout and disconnect. Count physical reads including retries, assert at most 16 live reads, discard late results and recover each permit only after the call and reader stop.
- Exercise grant expiry without stacked session TTLs, bounded reader and pinned cache limits, negative IAM, edge errors, legacy decoding and page-size independent query counts

**Dependencies:** ADR-020 merged (#199), Issue 7.2

---

### Issue 8.20: Worker Frames and the Post-Encode Stage

[#374](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/374) delivers HLS integrity checks, the optional post-encode frame stage and attempt-scoped WebP publication with READY. [Worker verification](../testing/IMAGES.md#post-encode-integrity-and-variants-820-and-832) records the restore rehearsal and remaining gates. The [blinded D4 decision](../testing/SPRINT-8-CLOSEOUT.md#protected-images) retains T1. Production backup qualification remains open.

**Description:**  
A post-encode stage with its own timeout, inside the encode's disk reservation, whose own failures never fail READY and are logged with a reason (a damaged HLS segment fails the attempt through the integrity decode of every segment that precedes the stage, ADR-016 D10); WebP frames under the attempt prefix; frames used only on 16:9 surfaces; seek thumbnails reuse the stage later.

**Acceptance Criteria:**
- Generated fixtures incl. black first frames; a stage failure keeps READY; cost per media hour measured; backups include the frames
- #303 PR2 delivers 8.20 and 8.32 together. Verify ADR-016 P12 integrity, timeline offsets, D4 ranking comparison, atomic READY manifests and restore

**Dependencies:** Issue 8.19, Issue 8.16

---

### Issue 8.21: Library Tracking Statuses

**GitHub:** [#300](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/300) (owner decision 2026-12-07/08, #299)

**Description:**  
One tracking status per viewer and title: "Dự định xem", "Đang xem", "Hoàn thành", "Tạm dừng", "Đã bỏ", "Xem lại". "Danh sách của tôi" is every title with a status, and the watchlist of Issue 8.1 becomes this view, so the library keeps one set of data and no second list. "Dự định xem" becomes "Đang xem" automatically on the first play after the title entered "Dự định xem", whether or not the title already has history (migrated watchlist entries included). The planned trigger is the first accepted progress save of any episode of the title after that moment, inside the progress transaction; the player sends it within 10 seconds of playback, or sooner on pause, seek, page hide or unmount (ADR-011 D13), and a playback too short to store any progress changes nothing, as for history. ADR-022 (#130) defines the trigger, and the owner approves it with that design. Nothing sets "Hoàn thành" automatically, because a series may still be releasing episodes, and the title shows "Đã xem hết tập hiện có" instead. A new Flyway migration carries the existing watchlist rows over as "Dự định xem".

**Design ([ADR-022](../architecture/adr/ADR-022.md)):** D1 (entries and operations), D4 (the trigger: the first accepted save, approved by the owner on 2026-12-08) and D13 (the migration and rollback).

**Acceptance Criteria:**
- Two users isolated; visibility applied before paging and counting; duplicate adds keep one entry
- The automatic change happens only from "Dự định xem" to "Đang xem", inside the progress transaction; tests show that the first accepted save after playback starts changes the status, that opening the watch page without playing changes nothing, and that finishing every available episode leaves the status unchanged
- The migration is tested on a populated database

**Dependencies:** ADR-022 merged (#130), Issue 7.2

---

### Issue 8.22: Hide from Continue Watching

**GitHub:** [#300](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/300) (owner decision 2026-12-07, #299)

**Description:**  
A viewer hides a title from Continue Watching. Hiding deletes no history and resets no progress; the title returns when the viewer makes newer progress on it.

**Design ([ADR-022](../architecture/adr/ADR-022.md) D5):** `PUT /api/v1/me/continue-watching/{titleId}/hidden`; the title stays out while its anchor's `last_played_at` is not later than `hidden_at`.

**Acceptance Criteria:**
- Hide, then watch again: the title returns; hide alone leaves history, progress and recommendations unchanged
- Two users isolated

**Dependencies:** ADR-022 merged (#130), Issue 6.5

---

### Issue 8.23: History Deletion, Mark as Watched and Restart

**GitHub:** [#300](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/300) (owner decision 2026-12-07, #299)

**Description:**  
A viewer deletes history for one episode, one title or everything, after a confirmation; no playback position survives a deletion. A viewer marks an episode watched or unwatched, and restarts a title from the beginning without deleting its history. These operations belong to the progress service, under the same transaction and lock as progress saves (ADR-011 D9-D12), so history keeps a single writer. Marking an episode unwatched removes its completion everywhere: the progress `finished` flag and the history `completed_at`, so the episode no longer counts as watched in history, Continue Watching or the seed of the personal row (ADR-015 D13). ADR-011 D12 keeps `completed_at` once it is set, so ADR-022 amends D12 for this explicit viewer action.

**Design ([ADR-022](../architecture/adr/ADR-022.md) D3, D6-D8):** each action advances the viewer's progress generation, and a save carrying an older one gets 409 `PROGRESS_SUPERSEDED`, so a save taken before the action never restores what it removed; mark unwatched deletes the episode's progress row and clears `completed_at`; restart is `DELETE /api/v1/titles/{titleId}/progress`.

**Acceptance Criteria:**
- A deletion or a mark-as-unwatched racing an in-flight or delayed progress save is tested, including an `ended` save sent before the action that arrives after it; the outcome is the one ADR-022 defines
- The personal row (Issue 8.14) reflects a deletion or an episode marked unwatched on the next request; an episode marked unwatched shows as not completed in history
- Two users isolated; repeated requests are idempotent

**Dependencies:** ADR-022 merged (#130), Issue 6.3, Issue 8.2

---

### Issue 8.24: Unified Library Page

**GitHub:** [#301](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/301). Profile editing is a separate task under [#131](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/131) (owner decision 2026-12-16).

**Description:**  
The [M0](../design/mockups/phase-2/m0-header.html) header opens [M8](../design/mockups/phase-2/m8-library.html) via "Thư viện". The six tabs are "Phim của tôi", "Tiếp tục xem", "Danh sách riêng", "Lịch sử", "Đã đánh giá" and "Thống kê" in that order. P05 (#301) includes the statistics UI (M10, Issue 8.36) and reserves the "Danh sách riêng" destination. Custom list management (M9, Issue 8.34) belongs to [P-CL2 #331](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/331) and does not gate P05 acceptance.

"Phim của tôi" supports tracking status, tracked titles and "Chưa đặt trạng thái" (visible history without an entry), with server-side filtering, sorting by activity, title or personal rating, and paging (ADR-022 D10). Tracking and personal rating controls sit on the title page and in the library. Continue Watching stays a Home row.

**Acceptance Criteria:**
- A rating or status changed on the title page shows in the library at once, for the current identity only
- Loading, empty and error states for each data-backed tab, with server pages where applicable, including an emptied last page
- Confirm history deletion separately for one episode, one title or the whole account. Resetting progress keeps history and does not start playback
- Keyboard rows and axe at 1280, 1440 and 1920 px

**Dependencies:** Issues 8.1-8.3 and 8.21-8.23, the UI brief phase 2 (#304) and the header decision (#341)

---

### Issue 8.25: Top Rated Row (superseded)

Superseded by the owner's decisions of 2026-12-09 and 2026-12-12 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)): no average, count or ranking of this site's own ratings across viewers is computed (Issue 8.3), so a row ranked from them cannot exist. A Top Rated row ranked by one verified external score moved to the Metadata and Upload milestone (Issue MU.10). The number is kept so that existing references stay valid; #305 no longer carries it.

---

### Issue 8.26: New Titles and New Episodes Tabs

**GitHub:** [#305](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/305). PR [#360](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/360)
delivers P24a recording for publication and pre-S5 READY (V18). [#370](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/370) delivers the P24b read and both Home tabs under
[ADR-015 D20](../architecture/adr/ADR-015.md#d20-first-availability-and-the-home-availability-read).

**Description:**

One Home section with "Mới thêm" open by default and "Mới cập nhật tập" for later episode updates. Record first
availability transactionally when a published title first has a published episode with a canonical playable
asset, and when each episode first qualifies. An episode playable when its title launches contributes only
to "Mới thêm". For a later update, show one card per series title, up to three labels from the newest eligible
update group in deterministic order and a count of its remaining eligible episodes. Migration marks currently
playable rows as legacy at one fixed observation point. Legacy titles sort after live additions and legacy
episodes do not fill the update tab. The timestamp is internal.

**Acceptance Criteria:**
- Recheck current visibility and canonical playability before grouping, counting and limiting. Use a stable
  update-group ID independent of labels. A title with zero playable episodes is absent from both tabs.
- Preserve recorded markers through metadata edits, re-encode, retry, asset replacement and archive/restore or
  republish. A successful pre-S5 READY finish, publish or S5 activation that first qualifies writes the markers
  in its transaction. Prove lock order, attempt fencing, rollback and least privilege on PostgreSQL.
- Deterministic ranking and label order, fixed query count and independent loading, empty and error states.
  Request only the open tab. Follow the approved Batch B keyboard pattern and leave other Home sources alone.

**Dependencies:** P24a uses the S2 canonical playback rule. S5 owns the activation handoff. P24b (read
and Home UI) needs P24a, the #304 Home row list and approved Batch B M1/M2 for UI. Viewer series publication
continues to use the separate S4 gate (Issue 8.12).

---

### Issue 8.27: Home Hero

[P26 verification](../testing/EDITORIAL.md) covers the signed-in Home and preserves the guest landing page.

**GitHub:** [#306](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/306) (owner decision 2026-12-07, #299)

**Description:**  
Admin-managed hero entries at the top of Home, in the admin's order, with a safe fallback when no entry is eligible and no motion under `prefers-reduced-motion`. The hero shares the editorial administration of Issue 8.15.

**Acceptance Criteria:**
- Follow ADR-021 D4. Hidden or unplayable entries never show. Test the Browse fallback, pause, 2.5-second rotation, system reduced motion and caller-specific targets.
- Admin-only writes; keyboard rows and axe

**Dependencies:** ADR-021 merged, Issue 8.11

---

### Issue 8.28: Auto Next Episode

**GitHub:** [#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304) (owner decisions 2026-12-07 and 2026-12-08, #299; moved into scope from `OUT_OF_SCOPE.md`; countdown changed on 2026-12-09 and 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))

[#366](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/366) delivers cancellable Auto Next. [#367](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/367) enables the native countdown with player Settings. [Auto Next verification](../testing/SERIES.md#auto-next-828) records the tested paths. See the [#304 evidence](../testing/SPRINT-8-CLOSEOUT.md#milestone-audit).

**Changed (owner, 2026-12-09 and 2026-12-12):** the countdown lasts 3 seconds instead of 10 (2026-12-09); it holds while keyboard focus is inside the end card, and Escape in the player cancels it (2026-12-12). ADR-018 D3 and D10 record this in their amendment of #327; there is no choice of durations, which nobody asked for.

**Description:**  
When an episode really ends (the media `ended` event, not the 90 % completion mark), the next episode of the same title starts after a 3-second countdown the viewer can cancel. Auto Next is on by default; a remembered setting, in the player and on the Settings page (Issue 8.40), turns it off, and cancelling one countdown does not change the setting. After three consecutive automatic advances without any viewer interaction, playback stops and asks "Bạn vẫn đang xem chứ?". ADR-018 sets the countdown and amends the no-autoplay rules of ADR-011 D8 and ADR-013 D4 for this case only.

**Acceptance Criteria:**
- Reload, back and forward, a deep link and Retry never start playback automatically; no double transition
- Access and the asset are checked again before the switch; a hidden or unready next episode is never skipped over; never moves to another title or franchise part
- After the last available episode the page says there is no next episode; it says everything available is watched only when every available episode is completed, so a finale opened by a deep link with earlier episodes unwatched does not claim it
- A blocked `play()` shows a manual play button; sign-out during the countdown cancels it
- The final progress save at `ended` is kept; the "Bạn vẫn đang xem chứ?" pause writes no extra progress
- The countdown lasts 3 seconds; keyboard focus inside the end card holds it, and it starts again from 3 seconds when focus leaves the card unless the countdown was cancelled meanwhile; Escape in the player cancels it

**Dependencies:** ADR-018 and its amendment (#328) merged, Issue 8.12

---

### Issue 8.29: Playback Speed, Picture-in-Picture and Theater Mode

**GitHub:** [#249](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/249) (speed and picture-in-picture moved from Issue 10.9, theater mode added; owner decision 2026-12-07, #299)

**Description:**  
A speed menu, picture-in-picture where the browser supports it and a theater mode on the Issue 8.8 bar; volume, speed and the other player preferences are remembered on the device for each viewer.

**Acceptance Criteria:**
- Test captions in picture-in-picture per browser. Document PiP keeps the Issue 8.30 renderer. Verified standard video PiP uses browser styling. Check the main-player fallback ([ADR-018 D7](../architecture/adr/ADR-018.md#d7-fullscreen-picture-in-picture-and-theater)).
- Menus follow the Issue 8.8 menu-button pattern; keyboard rows and axe

**Dependencies:** Issue 8.8

---

### Issue 8.30: Subtitle Text Style

**GitHub:** [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) (owner decision 2026-12-07, #299)

**Description:**  
> **Contract for 8.10, 8.30 and 8.40.** [ADR-019 D4](../architecture/adr/ADR-019.md#d4-always-on-display-and-accessibility) requires always-on responsive text, no subtitle controls or Settings fields and unchanged #367 reset.

Use one responsive white style with a black outline. No viewer styling preference.

**Acceptance Criteria:**
- Test 4.5:1 overlay contrast, zoom, forced colors, collision with controls, native fullscreen, PiP, keyboard and axe

**Dependencies:** Issue 8.10

---

### Issue 8.31: Admin Image Upload

**GitHub:** [#303](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303) (moved from Issue 9.15, owner decision 2026-12-07, #299)

**Description:**  
Admin poster and backdrop uploads, staged and decoded only in the media sandbox through the single admission slot, never in the API process; the separate image lane is built behind a switch that stays off.

**Acceptance Criteria:**
- Fake, oversized and malformed images rejected; DRAFT images never leak; encode speed unchanged with the switch off
- #303 PR3 proves preview parity, pre-parser caps, D5 ledger and original isolation, crash recovery and restore of accepted queued sources. Enabling the lane requires #232 instrumentation and #233 A1 qualification

**Dependencies:** Issue 8.19, Issue 8.20, Issue 8.17, Issue 8.16, UI overhaul phase 1 (#200)

---

### Issue 8.32: Image Variants and Loading Budget

[#373](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/373) delivers viewer image loading and [#374](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/374) delivers worker frame variants and their budgets. Integrated UI and D6 browser, media and cost qualification remain pending.

**GitHub:** [#303](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303) (owner decision 2026-12-07, #299)

**Description:**  
WebP variants of each poster (2:3) and backdrop or frame (16:9), sized from the real card widths, produced in the post-encode stage or the media sandbox; the SPA picks the variant for each slot, loads images below the first viewport lazily, bounds parallel image requests, joins duplicate requests in flight for one identity, reserves each image's box to avoid layout shift and keeps a Blob cache bounded in size per identity, revoked on sign-out or an identity switch.

**Acceptance Criteria:**
- Byte and pixel budgets per variant recorded in ADR-020 and checked by tests; no image is shared across visibility levels
- No layout shift from images; parallel image requests stay within the bound
- Verify D2 minimum sizes, optional omissions, color, hero fallback, first-view budgets and D6 browser measurements. Coordinate episode duration with #304

**Dependencies:** ADR-020 merged (#199), Issue 8.19, Issue 8.20 in the same PR

---

### Issue 8.33: Performance and Quality Evidence

**GitHub:** [#307](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/307) (owner decision 2026-12-07, #299)

**Description:**  
Each feature pull request records its own evidence; the closeout re-checks it. Read paths are measured before any cache: a cache tier, Redis or Valkey included, follows only a measured need that meets the ADR-011 D9 conditions. The HLS read path keeps its authentication and visibility checks; an alternative data plane stays with #233.

**Acceptance Criteria:**
- SQL statement counts and p95 of new endpoints on the 500-title seed (#129); Home and library cold and warm
- Player startup time, rebuffering, dropped frames and memory after repeated mounts for the control bar, subtitles and Auto Next
- Playwright fixture runs in Chromium and Firefox, the Chrome smoke on the real stack, axe and manual keyboard rows
- Lighthouse desktop and k6 only after their dependency review is approved, labelled as lab runs; the JaCoCo report stays without a gate (#135)

**Dependencies:** none; each feature issue carries its part

---

### Issue 8.34: Personal Custom Lists

**GitHub:** an issue created after [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327) (owner decision 2026-12-09)

**Description:**

A viewer creates private named lists ("Danh sách riêng"), renames and deletes them, and adds or removes titles; one title can be in several lists. A list is neither a tracking status (Issue 8.21) nor an admin collection (Issue 8.15), and it is never shared or public. Deleting a list removes only its memberships; tracking statuses, ratings and history stay. Limits: 50 lists per viewer and 1,000 titles per list (the owner's forwarded review of 2026-12-12). A hidden title keeps its membership but leaves the list and its count until it is restored. The lists are a tab of the library page (Issue 8.24), and the title page offers "Thêm vào danh sách". The ADR-022 amendment designs the data, the operations and their locking.

**Acceptance Criteria:**
- Two users isolated: another viewer's list answers as not found for every role, admin included
- List names are unique per viewer, ignoring case; the limits hold under concurrent requests
- Repeated adds and removes are idempotent; visibility is applied before paging and counting
- Keyboard rows and axe on the list pages and the "Thêm vào danh sách" control

**Dependencies:** the ADR-022 amendment merged, Issue 8.24, the approved mockups (#304)

---

### Issue 8.35: Follow and In-App Notifications

**Deferred until after the MVP** ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md), reversing Q1 of 2026-12-12). No Follow button on the title page, notification bell in the header or followed titles in Settings. Home still needs the event recording when an episode first becomes playable ([Issue 8.26](#issue-826-new-titles-and-new-episodes-tabs), #305).

---

### Issue 8.36: Basic Personal Statistics

**GitHub:** [#300](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/300) (owner decision 2026-12-09, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))

**Description:**

A "Thống kê" tab of the library page: the number of titles in each tracking status; the titles whose available episodes are all watched; the episodes completed in the history, marked-as-watched ones included; the number of titles the viewer rated, the average of the viewer's own ratings and their distribution in ten ranges (1,0-1,9 to 9,0-9,9, and 10,0), which the owner confirmed with variant A of the statistics mockup on 2026-12-14 (proposed in the Sprint 8 plan of 2026-12-12; the owner's "no aggregate" of 2026-12-09 named no exception for a viewer's own figures, so they waited for that confirmation; never across viewers in any case); the top genres by titles with a completed episode; and the total duration of the completed episodes, labelled as an estimate from each episode's current video and never called viewing time. Measuring real viewing time comes later, with recorded viewing sessions and a retention policy (owner, 2026-12-09). Only visible titles and episodes count, and nothing is precomputed or stored. The ADR-022 amendment designs the queries.

**Acceptance Criteria:**
- A restart keeps the completed-episode count from history; marking an episode unwatched lowers it
- The rating distribution shows all ten ranges with the bounds the API serves, zero counts included, and its counts add up to the number of rated titles; the average is rounded half up to one decimal place and is empty without ratings; a viewer who has only rated titles sees these figures, not the empty state
- Visibility before counting; two users isolated; `Cache-Control: no-store`

**Dependencies:** the ADR-022 amendment merged, Issues 8.3, 8.21, 8.23 and 8.24

---

### Issue 8.37: Advanced Browse Filters

**GitHub:** [#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304) (owner decision 2026-12-09, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))

**Description:**

Browse keeps its basic filters (type, genre, year and sorting, as Issue 8.11) and adds advanced filters, collapsed by default: viewing progress ("Tất cả", "Chưa bắt đầu", "Đang xem dở", "Đã xem hết tập hiện có", counted on the current viewing run), library status (several statuses, or "Chưa có trong thư viện"), the viewer's own rating (a range from 1.0 to 10.0 in steps of 0.1, or "Chưa chấm"), genres matched all (AND, the default, from the owner's forwarded review of 2026-12-12) or any (OR), and a range of release years. Progress and library status are separate filters, and a status set by hand never changes the progress result (owner, 2026-12-09). Each condition shows as a chip with "Xóa bộ lọc"; M3 shows a grid with the total and visible range. Published titles with nothing playable yet stay in ordinary Browse, labelled "Sắp có", outside all three personal progress groups. There is no release-status filter and no community-score filter. The owner extended these filters and five new sorts to full Search on 2026-12-17 under [ADR-015 D9](../architecture/adr/ADR-015.md#d9-results-filters-and-paging). The keyword stays in the SPA fragment and POST body, never in the HTTP request target or logs. [ADR-013 D15](../architecture/adr/ADR-013.md#d15-browse-filters) defines the filter contract and current-playable progress rule for P20a.

**Acceptance Criteria:**
- Filters apply before paging and counting; the progress cases (no episode, some, all, a new episode after all were watched, restart, mark watched or unwatched, history deletion, an archived episode) are tested on PostgreSQL
- AND and OR genre matching; a title without a year is left out when a year range is set; a genre used only by hidden titles is never listed
- Two users isolated; results that use the viewer's data are `no-store`
- For both backend PRs, require fixed statement counts per path across page sizes. Measure actual SQL counts, plans and timings separately. Verify personal sort alone, empty and past-end responses, concurrent changes in one read snapshot, and fail-closed gzip through Nginx for personal and unknown requests.

**Dependencies and PR boundaries (#304):**

1. **P20a Browse backend** delivered in [#362](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/362) ([verification](../testing/BROWSE.md)). It uses R5b, ADR-022, Issues 8.3, 8.21 and 8.23 and P24a V18 (#360). Deliver viewer filters, genre options and five sorts under D15. Verify LIVE → LEGACY → unmarked, loss and recovery of playability, year and rating nulls last both ways, ties across pages and unchanged legacy defaults and Admin sorts.
2. **Search backend** delivered in [#363](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/363) ([verification](../testing/BROWSE.md#m3-search-backend)). It applies eligibility → fallback candidate selection → sort → pagination. Verify default relevance, identical top-20 fallback membership across sorts, unchanged Suggestions and legacy body compatibility. Each backend PR owns its served OpenAPI changes and regression tests.
3. **P20b viewer UI** consumes both backends for approved M3 and owns the Home and viewer integration of Issue 8.11. Connect M0 Search navigation and reuse M4-A controls in the title header. Shell and rating control implementation stays with its existing owners. Test Apply, chips, reset, Back/Forward, account changes and explicit URL state. No client-side reordering of server pages.

---

### Issue 8.38: Bulk Episode Creation

**GitHub:** an issue created after [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327) (owner decisions 2026-12-09 and 2026-12-12)

**Description:**

The admin adds many episodes of a title at once ("Thêm nhiều tập"): a range of numbers with a label pattern, or a pasted list of names, then a preview and one confirmation. Every episode is created as a draft after the title's last episode, all or nothing. A label that already exists in the title, including in an archived episode, or that appears twice in the request, rejects the whole request. After an unknown outcome the admin refreshes the episode list before another submission. A replay with retained labels creates nothing. The expected episode count never creates episodes. There is no upload here: bulk upload and file matching are Sprint 9 research. This issue stays in Sprint 8 (owner, 2026-12-12); moving it for schedule reasons needs the owner's approval. [ADR-013 D18](../architecture/adr/ADR-013.md#d18-bulk-episode-creation) defines the operation and its 200-episode limit. Global episode-label uniqueness remains a research candidate before Automatic File Matching and Batch Upload in Sprint 9.

**Acceptance Criteria:**
- A batch at the limit the ADR-013 amendment sets is created in one transaction; a duplicate label creates nothing
- A `MOVIE` title is refused; admin-only; the order stays correct when the title has archived episodes

**Dependencies:** P-B1 uses the merged R5b amendment (#304), Issue 7.3 and the approved M13 mockup.

---

### Issue 8.39: Franchise Viewing Order, Release Order and Part Roles

**GitHub:** [#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304) (owner decision 2026-12-09, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))

**Description:**

A franchise page lists its parts in viewing order (the admin's franchise order) or in release order (by release year, then the admin's order), and shows each part's role as the admin sets it, for example main story, side story, special or recap; the ADR-013 amendment fixes the list. Prequels and sequels follow from the order of the main parts; no relation is guessed from names. Whether the personal row's next part (Issue 8.14) skips parts that are not main parts is decided by the ADR-015 amendment, which applies the same rule to Issue 8.14; until then ADR-015 D13 governs. Auto Next never moves to another part (Issue 8.28). Several parallel viewing routes are not offered. Exact release dates come with metadata import (Metadata and Upload).

**Acceptance Criteria:**
- Both orders tested, including a part without a year
- A part role never reorders or hides episodes and is public only in visible franchise detail. Issue 8.14 and #305 own the next-part recommendation rule.

**Dependencies:** the merged R5b amendment (#304) and M13 for the P-B1 role projection. Issue 8.12 (S4) adds viewer release order. The ADR-015 amendment (#305) gates next-part recommendation work only.

---

### Issue 8.40: Settings Page

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** 8.40 omits subtitle controls. Keep the rest of Settings and reset coverage.

[#367](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/367) delivers the display-name editor, Auto Next and default speed settings. Only audio language follows in 9.10.

**GitHub:** [#131](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/131) (owner decisions 2026-12-09 and 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))

**Description:**

The account page becomes "Cài đặt": the profile (the display-name edit of #131, with the email read-only); the player settings (Auto Next and the default speed; the audio language comes with Issue 9.10), stored on this device through the same preferences as the player (ADR-018 D6) and labelled "Lưu trên trình duyệt này". The page shows shortcut help and "Khôi phục mặc định" ([M11](../design/mockups/phase-2/m11-settings.html)). Volume, mute and theater mode stay in the player only (ADR-018 D6). Avatar, password change and theme are deferred (owner, 2026-12-12: "chưa phải option của MVP"). The player preferences never sync across devices; the display name stays on the account, saved by the server as #131 does.

**Acceptance Criteria:**
- Turning Auto Next off on this page takes effect in a player already open in another tab
- "Khôi phục mặc định" restores only Auto Next (on) and default speed (1x) and is disabled at those defaults
- An invalid stored preference falls back to its default; the device-local preference record holds no token and no profile data
- Keyboard rows and axe

**Dependencies:** ADR-018 with its amendments (#328 and #341) merged, Issues 8.8 and 8.29, the approved mockups (#304)

---

### Sprint 8 Definition of Done

[Sprint 8 acceptance and deferred checks](../testing/SPRINT-8-CLOSEOUT.md#definition-of-done) on `e9f90063` after [#389](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/389). On 2026-12-30 the owner accepted Sprint 8 with the manual parts of rows 12, 14, 20 and 26 deferred until after Sprint 9. The four unchecked rows below retain their original criteria. See the [manual follow-up](../testing/SPRINT-8-CLOSEOUT.md#manual-acceptance-and-approval-history).

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** Replace menu and style checks with the 8.9–8.10 evidence above, including keyboard, zoom and native fallback. Require publication gate and Preview isolation tests.

- [x] User can add and remove movies from watchlist
- [x] User can view their watchlist with pagination (server or client side, as #130 decides)
- [x] Watch history records when user starts watching
- [x] User can view their watch history ordered by recent
- [x] User can rate titles with a personal score from 1.0 to 10.0 in steps of 0.1 (owner decisions 2026-12-09 and 2026-12-14, #327)
- [x] User can update their own rating
- [x] No average or count of this site's ratings across viewers is shown anywhere; a viewer's own statistics show only their own rating figures (Issue 8.36, confirmed by the owner on 2026-12-14)
- [x] Frontend watchlist, history, rating UIs work with loading/error/empty states
- [x] All library APIs enforce user ownership
- [x] Unit and integration tests cover library features
- [x] Postman collection includes watchlist, history, rating endpoints
- [ ] Manual test: add to watchlist, watch, rate, verify in UI
- [x] Library features work at the title level (watchlist, rating) and episode level (history), per ADR-013
- [ ] Own control bar with its keyboard rows passed; always-on Vietnamese dialogue and applicable signs in Chrome and Firefox
- [x] Viewer pages, franchise and episode pages, "Tương tự", the personal Home row and editorial collections on real data
- [x] Disk admission (#190) and the media sandbox in place before their consumers; stream selection with DTS/TrueHD; protected images and worker frames
- [x] Library tracking statuses with the watchlist as one view, hide from Continue Watching, history deletion, mark as watched and restart, rating deletion, and the unified library page (#301)
- [x] Profile edit UI (#131), tracked separately
- [x] Auto Next on by default with its 3-second countdown, its rules and the "Bạn vẫn đang xem chứ?" prompt, checked in Chrome and Firefox
- [ ] Speed, picture-in-picture and theater mode on the control bar, responsive Vietsub readability
- [x] The Home hero, the pinned collections (one by default) and the "Mới thêm" and "Mới cập nhật tập" tabs on real data, hidden when not eligible
- [x] Personal custom lists, basic statistics and the Settings page (Issues 8.34, 8.36 and 8.40)
- [x] Advanced Browse filters, bulk episode creation, and franchise viewing order, release order and part roles (Issues 8.37-8.39)
- [x] **Owner exception for Sprint 8 only, 2026-12-29.** The owner accepted the [missing pre-code mockup records](../testing/SPRINT-8-CLOSEOUT.md#manual-acceptance-and-approval-history) after implementation. Prior approval is unverified for the listed screens. Sprint 9 still requires approval before code.
- [x] Image variants within their budgets and the admin poster and backdrop upload through the media sandbox
- [ ] Performance and quality evidence of Issue 8.33 recorded in the closeout (#307)
- [x] ADR-016 (Sprint 8 part), ADR-018 with its #327 and #341 amendments, ADR-019, ADR-020, ADR-021, ADR-022 with its amendment, the ADR-015 amendment and the ADR-013 amendment of Issues 8.11-8.12 and 8.37-8.39 merged

Under #379 the planned ADR-017 is withdrawn. Keep the [ADR-016](../architecture/adr/ADR-016.md) ledger and its reserved UPLOAD_SESSION kind unchanged and unused for one-shot uploads. Historical scheduling notes predate this decision.

---

## Sprint 9 - Admin Operations and Media

**Goal:** Refresh the Viewer and Studio interface, then connect per-episode upload and retry, versioned Preview and activation, markers, chapters, V1 playback with Vietnamese subtitles and seek thumbnails. Cover discovery, private library rules, backup receipts, source tracking and artwork. Plan metadata by source and keep experiments separate from production.

**Owner schedule of 2026-12-31.** The [Sprint 9 sequence and gates](SPRINT-9.md) map 9A-9K to the original work IDs.
Issues 10.10 and 10.11 move to 9D. Metadata and Upload work is conditional within Sprint 9.
Defer multi-audio (9.9 and the audio part of 9.10). Keep 9.11 and the subtitle part of 9.10.
Deferred and blocked items remain open in the plan. This schedule grants no runtime or provider access.

**Related Stories:** US-008, US-010, US-016
**Related NFRs:** NFR-004, NFR-007, NFR-009, NFR-011, NFR-016

**Design authority:** [ADR-013](../architecture/adr/ADR-013.md) (merged: assets per episode, `active`/`candidate`, activation) and [ADR-016](../architecture/adr/ADR-016.md) (merged in #316, amended in #320), [ADR-020](../architecture/adr/ADR-020.md) (approved), and accepted ADR-019 and ADR-021. Issues 9.1-9.5 work per episode as ADR-013 amends ADR-010; their paths follow the amended contract. Keep the original issue IDs across schedule changes. The metadata design (ADR-014, [#245](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/245)/[#246](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/246)) is written in this sprint.

**Early ADR-016 amendment (PR29).** Cover media exchange, chapters, thumbnails and artwork, backup drain and capture, source management and remux before dependent work. Design V2 packaging separately before 9.9. Prepare bounded telemetry (9.18, PR30) early. Rehearse recovery on the current format before any risky migration and repeat after format changes.

The criteria of Issues 9.6-9.18 summarize the approved plan; exact acceptance wording and sequencing are settled by the owning ADR: ADR-013 (merged) for Issue 9.6, ADR-020 for Issue 9.16, and ADR-019 for Issues 9.7-9.8 and 9.11, ADR-016 and its amendment for Issues 9.9, 9.12-9.14 and 9.18, ADR-018 for Issue 9.10, ADR-021 for Issue 9.17. Issue 9.15 moved to Sprint 8.

### Issue 9.1: Backend Video Asset List API for Admin

**GitHub:** [#168](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/168)

**Level (ADR-013):** assets per episode, with title context. Rewritten 2026-11-26 for the episode level; the path and field names follow the contract as ADR-013 amends it.

**Description:**
Implement `GET /api/v1/admin/video-assets`: all video assets with status, metadata and failure reason, filterable by status, episode and title. Require `ROLE_ADMIN`.

**Acceptance Criteria:**
- Endpoint requires `ROLE_ADMIN`
- Each row carries its episode and title context, status, metadata and the ADR-011 D17 projection: `failureCode`, the fixed safe `failureReason` (ADR-011 D18; an unknown stored value maps to `INTERNAL_ERROR`), `queuedAt`/`startedAt`/`finishedAt` of the latest attempt, `retryEligible` and `superseded`
- Filters by status, episode and title combine; an invalid filter or page parameter returns 400 `VALIDATION_ERROR`; total order `createdAt` descending, then `id` descending; pagination supported
- Every state is computed per episode from the whole episode, never from a paginated subset; two episodes of one title have independent states
- Current, newest and superseded follow the ADR-010 rule (current = newest READY). Historical READY is not a playback promise and purged historical keys may dangle. The activation fields (`active`, `candidate`, `retired`), their tests and the Preview and activation entry points belong to Issue 9.6
- Integration tests cover admin authorization and the pre-activation list

**Dependencies:** Sprint 8 complete

---

### Issue 9.2: Backend Encoding Retry Service

**Level (ADR-013):** retry the newest asset of its episode, serialized on the episode row in the ADR-013 lock order; "movie" below means the episode.

**Description:**  
Retry only the newest `(created_at,id)` asset of its movie when FAILED. Serialize per movie with the same movie-row lock order as upload commit, conditionally claim FAILED -> QUEUED, clear failure, insert next attempt/published_at NULL and commit before the shared ADR-010 D29 dispatcher selects a single eligible job.

**Acceptance Criteria:**
- Retry service accepts video asset ID
- Non-newest/non-FAILED/lost concurrent claim returns 409 VIDEO_ASSET_NOT_RETRYABLE; missing asset 404
- Asset transition and next job insert are atomic; attempt increases per asset, source raw retained, expected-state predicates on every write
- For the selected job after commit publish the same version-1 envelope with confirms/returns; publish failure remains accepted QUEUED for relay, never deletes raw
- PostgreSQL tests: double retry yields one 202/one 409, retry versus new upload preserves one-in-flight, rollback publishes nothing, late worker/status writes cannot regress state
- At the episode level (ADR-013): a retry on one episode neither blocks nor is blocked by an upload or retry on another episode of the same title
- Before S5 (9.6), require the movie title or the series episode in DRAFT for replacement or retry. Check at admission and again at job creation, returning 409 VIDEO_DRAFT_REQUIRED if the required withdrawal is missing. Block publication while an upload, retry or job could change the newest READY winner. Recheck the winner and approval once settled ([ADR-019](../architecture/adr/ADR-019.md)). After S5 a successful retry produces a candidate for activation.

**Dependencies:** Issue 9.1

---

### Issue 9.3: Backend Encoding Retry API

**Level (ADR-013):** episode level, as Issue 9.2.

**Description:**  
Implement `POST /api/v1/admin/video-assets/{videoAssetId}/retry` per API-CONTRACT. Require ROLE_ADMIN and call the newest-FAILED retry service.

**Acceptance Criteria:**
- Endpoint requires `ROLE_ADMIN`
- Calls retry service for specified video asset
- Returns 202 Accepted with QUEUED DTO, including pending publication
- Before S5, test 409 VIDEO_DRAFT_REQUIRED when the movie title or the affected series episode has not been withdrawn to DRAFT as required by 9.2 and ADR-019
- Returns 409 VIDEO_ASSET_NOT_RETRYABLE when not newest FAILED or another retry won; 401 anonymous, 403 non-admin, 404 missing
- Integration tests cover admin authorization and retry flow

**Dependencies:** Issue 9.2

---

### Issue 9.4: Frontend Admin Encoding Queue

**Level (ADR-013):** episode level with title context, as Issue 9.1.

**Description:**  
Create a Studio queue with distinct history and authoritative next-order views. Follow ADR-010 D29–D36
for gate state, hold, priority, cooperative cancellation, conflict handling and reconciliation.

**Acceptance Criteria:**
- Queue reads the admin API and preserves title, episode, status and page on refresh
- Table displays the title and the episode label, status, metadata, the safe failure message, and the queued/started/finished times; a two-episode case confirms the retry action targets the intended asset
- Filter dropdown for status (All, Uploaded, Queued, Processing, Ready, Failed, Cancelled)
- Loading, empty, error states handled
- Pagination supported
- Retry button enabled only when `retryEligible` is true (newest FAILED); label rows with `superseded` as history and handle 409 refresh. A historical READY row may have manually purged objects and is not current playback
- Admin route protected with `ROLE_ADMIN` guard

**Dependencies:** Issue 9.1

---

### Issue 9.5: Frontend Admin Retry UI

**Level (ADR-013):** episode level, as Issue 9.2.

**Description:**  
Confirm the selected eligible assets, send one retry at a time and show each outcome independently.

**Acceptance Criteria:**
- Retry button visible only for failed assets
- Clicking retry calls admin retry API
- Loading state during retry
- Success message updates asset status to `QUEUED`
- Explain retry failures. Before S5 distinguish the DRAFT requirement from a stale or ineligible retry. Refresh the row on 409 without automatically retrying
- Queue refreshes after successful retry. Halt on an uncertain response or loss of authorization.

**Dependencies:** Issue 9.3, Issue 9.4

---

### Issue 9.6: Activation and Admin Preview Route

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** 9.6 extends current-only Preview from Sprint 8. Retest auth, audit and zero viewer effects with activation and candidate versions. Verify the reviewed target after carry. A change to reviewed data requires private activation under DRAFT, fresh review and explicit republication.

> **Preview scheduling.** [ADR-019](../architecture/adr/ADR-019.md#preview-permission-and-release-sequencing) requires audited read-only preview of the current READY encode in P17/P18. S5 extends it to retained versions and keeps activation, recovery and advanced asset management together.

**Description:**  
READY means encoded; viewers get only the asset the admin activated. At activation the admin chooses "same cut" (resume kept, timed data carried) or "different cut" (resume from 0, history kept). The migration activates only today's playback winner of each episode, so what viewers play does not change. Every other READY row is retired: its objects may already be purged, so it can never be activated or previewed. Candidates are never-activated READY assets that are not retired; ADR-013 defines the states. A different-cut activation resets resume to 0 and keeps history and `finished`. Admin Preview accepts any READY asset of the episode that is not retired (active, candidate, or a replaced asset that can still be re-activated), also under a DRAFT title, through its separate route only. Ships as one release boundary with the separate admin-only preview route (audited, `no-store`, through live admin authorization), a minimal preview player, the activation dialog, progress writes that serialize with activation, and the full viewer recovery rule of ADR-013 D9 for both choices (a "same cut" re-activation can return the same asset with a newer generation).

**Acceptance Criteria:**
- A replacement stays invisible to viewers until activated; progress inserts and updates lock the same episode row as activation (`FOR SHARE` for saves, `FOR NO KEY UPDATE` for activation, ADR-013 D5/D8) and carry the activation generation; race tests for a first save and a stale A→B→A save against activation
- Preview writes no progress or history rows or requests, including on page exit
- Route matrix: on `/hls/admin/**` a signed-in non-admin or demoted admin gets 403 before any asset lookup and a signed-out or revoked session gets 401, both with `no-store`; on the viewer HLS routes a candidate returns 404
- This release adds to the Issue 9.1 list the `active`, `candidate` and `retired` fields with their tests and switches its `superseded` and current rules to the activation model (ADR-013 D7, D11), tested with an older active asset, a newer candidate and a retired READY row together; and the admin UI's Preview and activation entry points, so a first upload can be activated after leaving the upload page
- The purge handoff ships in this release, following ADR-013: with writers stopped (activation included), the reviewed assets are rechecked against the new eligibility rules and `retired_at` is committed before any object is deleted; purge spares active and candidate assets; a test shows an older active asset is never purged as "not newest"
- Browser evidence for "same cut" and "different cut" during playback, including a progress 409 and an HLS 404 that share one refetch
- Carry rules of ADR-013 D7 for the admin-confirmed subtitle tracks delivered by Issue 8.9 (per kind): on "same cut", a target with its own confirmed set keeps it and loses its stale carried rows, otherwise its carried rows are replaced by a copy of the active set; on "different cut", carried rows are removed and the target's own set stays; worker-extracted subtitles stay with their asset; repeated activations of the same asset are tested
- Upgrade test: a historical READY row whose objects were purged is retired and can be neither activated nor previewed

**Dependencies:** Issue 7.2, Issue 9.1 (#168)

---

### Issue 9.7: Marker Editor and Admin Preview Tools

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** Mandatory #371 → #377 → #378. Apply D6 validation, frame capture, candidate isolation, confirmation, audit and SAME/NEW conflict tests. Worker chapter capture follows the [bounded metadata exchange](../architecture/adr/ADR-016.md#chapter-metadata-9d). Verify 9.7 before 9.8 in one pull request.

**Description:**  
The preview player on the Issue 8.8 controls, the Marker Editor (intro, ending and chapter markers with frame-accurate time capture), chapter capture by the worker, timing import, the track inventory and subtitle candidates.

**Acceptance Criteria:**
- Marker validation and revision conflicts; an audit row per preview open
- Carry rules of ADR-013 D7, as for subtitles in Issue 9.6: on "same cut", a target with its own confirmed markers keeps them and loses its stale carried rows, otherwise its carried rows are replaced by a copy of the active asset's set; on "different cut", carried markers are removed and the target's own confirmed markers stay; a test covers a target with its own markers and stale carried ones

**Dependencies:** Issue 9.6, Issue 8.8, ADR-019 merged

---

### Issue 9.8: Skip Buttons and Chapters

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** Require D6 confirmed-only chapters and explicit skip, boundary, stale snapshot, keyboard and focus tests. Never auto-skip.

**Description:**  
Skip buttons for confirmed intro and ending markers and a chapter menu; no automatic skipping.

**Acceptance Criteria:**
- Before, at, inside and after a region; paused stays paused; no markers, no skip control; after a different-cut activation only the new asset's own confirmed markers apply

**Dependencies:** Issue 9.7

---

### Issue 9.9: Multi-Audio Packages

**Deferred beyond Sprint 9 (D05-D07, PR13-14).** Keep V1. Resume only with the ADR-016 packaging amendment and the reader, player and activation gates below. No production V2 switch is approved.

**Description:**  
Every usable audio track (up to four) packaged with the video in a second layout, the master playlist rendered from database rows, typed HLS routes and an admin track API. Readers and validation ship first and on their own, tested with isolated V2 fixtures; end-to-end Preview parity belongs to the later of that stage and Issue 9.6. Production encodes stay V1 until Issues 9.6 and 9.10 have both shipped: before activation a newer READY asset becomes current automatically, and before Issue 9.10 a first upload in V2 would have no playable asset. Output dimensions are recorded at READY.

**Acceptance Criteria:**
- Playlist escaping and route negatives; crash and failure cleanup; real Chrome plays, switches tracks and seeks; existing single-audio assets unchanged
- While the viewer switch is off, production encodes stay V1 and the activation endpoint refuses every V2-layout asset server-side, whatever its number of audio tracks; tests cover a first upload and a replacement in that state, and the viewers' existing asset stays active

**Dependencies:** Issue 8.18, Issue 7.2, Issue 8.16; Issues 9.6 and 9.10 for production V2 encodes

---

### Issue 9.10: Audio Menu and Optional-Track Errors

**Split schedule.** Keep recovery from optional subtitle failures in 9D under ADR-018 and ADR-019 D4. Defer the audio menu, language preference and multi-audio recovery with 9.9.

**Description:**  
Audio menu on the Issue 8.8 bar; a missing or disabled optional audio or subtitle track no longer ends playback.

**Acceptance Criteria:**
- In 9D, verify that an optional subtitle failure alone does not end playback. Retain the required Vietsub warning, recovery and release checks.
- On resuming multi-audio, switching keeps the position and a disabled track falls back once. Single-audio assets show no menu.

**Dependencies:** Issue 8.8, Issue 8.9 for subtitles. The audio work also requires Issue 9.9 readers.

---

### Issue 9.11: Embedded Text Subtitles

**Description:**  
The worker extracts embedded SRT, mov_text and WebVTT subtitles (ASS kept, with an optional WebVTT fallback) as candidates the admin accepts in Admin Preview.

**Acceptance Criteria:**
- Extraction failure keeps READY; offsets correct for a late-starting source

**Dependencies:** Issue 8.9, Issue 8.18, Issue 9.7

---

### Issue 9.12: Backup Manifest, Receipts and Coverage

**Description:**  
A capture manifest (database dump, package IDs, sizes and checksums, including subtitles, fonts, PGS files, frames and thumbnails) taken while writers are drained by the backup drain, a mechanism of its own, never the ADR-016 D7 disk-admission pause; verification of the off-VM copy of the dump and small files; automatic restore checks of the dump; an admin banner when the newest valid receipt is older than 8 days or the last run failed; an admin download of one title's HLS package with checksums.

**Acceptance Criteria:**
- A capture during an encode, a finalizing upload and an activation still matches the dump; tampered receipts rejected; the download verified by the PC script

**Dependencies:** ADR-016 merged, Issue 8.16

---

### Issue 9.13: Source-File Tracking with Release Disabled

**Description:**  
SHA-256 and size recorded at upload, a source-file state, hash attestation of the off-VM copy (never revealing the server hash), a dry-run release list, the release API with an operation fence, a reconciler and an audit trail. Originals are archived long-term on the owner's PC or NAS, not on the VM. Deletion stays disabled server-side until the runbook exists and the R2 volume-restore drill of #136 has passed: a volume backup taken with writers drained (Issue 9.12, #190) is restored into an isolated stack, where sign-in, playback of a single-audio and a multi-audio package and a track switch succeed. The automatic dump check of Issue 9.12 does not count as that drill.

**Acceptance Criteria:**
- With deletion disabled every release call is refused
- Each release rechecks at execution time the exact source identity and SHA-256, that the asset is activated, that its current HLS package is in a verified backup set, and the owner's confirmation for that exact object set; missing or changed coverage refuses the release
- Ineligible states refused (in flight, newest FAILED, not activated, hash mismatch); a crash between delete and commit reconciles

**Dependencies:** Issue 9.6, Issue 9.12

---

### Issue 9.14: Remux Spike

**Description:**  
Research only: copy the source video into the package when a probe shows it is eligible, with a per-segment decode check and one encode fallback in the same job. Measured on the CI runner first; the target-VM comparison is a Pre-production gate row.

**Acceptance Criteria:**
- Eligible fixtures play in Chrome; ineligible ones fall back; adopted only if the target VM shows a gain

**Dependencies:** Issue 8.18

---

### Issue 9.15: Admin Image Upload

**Moved to Sprint 8.**

This issue is now Issue 8.31, by owner decision of 2026-12-07 (#299), with its description and criteria unchanged. Issue 8.31 also depends on Issue 8.20, because the upload reuses the variant pipeline of the post-encode stage. The heading stays so that older references and links resolve.

---

### Issue 9.16: "Chụp khung này" Crop Tool

**Description:**  
[#350](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/350) adds interactive cropping for uploads and capture. In Admin Preview the admin captures a frame and crops it to a poster or backdrop, saved through the Issue 8.31 pipeline.

**Acceptance Criteria:**
- Card-size preview, explicit save, variant warning; no decode in the API process

**Dependencies:** Issue 9.7, Issue 8.31

---

### Issue 9.17: Smart Collections

**Description:**  
PR24 starts with a closed, versioned rule over the admin's type, genre and year data, with preview and sort modes. Keep audio and subtitle language rules pending both 9.9 and 8.9. V1 track selection and provider data cannot satisfy that dependency.

**Acceptance Criteria:**
- Rule validation; query plans recorded before any caching; no provider-imported values used

**Dependencies:** Issue 8.15; language rules after Issue 9.9 and Issue 8.9

---

### Issue 9.18: Bounded Internal Metrics

**GitHub:** [#232](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/232) (local implementation; its target-VM use is a row of #233)

**Description:**  
Bounded internal metrics, including the encode real-time factor and image-job duration that the image-lane measurement needs.

**Acceptance Criteria:**
- Per #232; label cardinality bounded; no query strings or identifiers in labels

**Dependencies:** none

---

### Sprint 9 Definition of Done

> **[ADR-019](../architecture/adr/ADR-019.md) acceptance criteria.** Require #377 and #378 in order after #371, with both D6 evidence sets.

- [ ] Admin can view all video assets with status and metadata
- [ ] Admin can filter video assets by status
- [ ] Admin can see failure reasons for failed assets
- [ ] Admin can retry failed encoding jobs
- [ ] Retry increments attempt number and republishes queue message
- [ ] Retry updates asset status to `QUEUED`
- [ ] Frontend admin dashboard displays encoding status
- [ ] Frontend retry button works for failed assets
- [ ] All admin endpoints enforce `ROLE_ADMIN`
- [ ] Unit and integration tests cover retry logic and admin APIs
- [ ] Postman collection includes admin video asset and retry endpoints
- [ ] Manual test: fail a job, view in dashboard, retry successfully
- [ ] Encoding dashboard and retry work per episode with `active` and `candidate` asset states
- [ ] Activation with Admin Preview, the Marker Editor, skip and chapters; preview writes no viewer state
- [ ] Verify V1 stream selection and QA on the target asset, including a video-only source
- [ ] Verify optional subtitle failure recovery (9.10) and embedded text candidates (9.11) independently of deferred audio work
- [ ] Seek thumbnails (10.10) verified, including failure and backup coverage. Record separate ASS and PGS findings (10.11)
- [ ] Backup receipts and coverage; source-file tracking with release still disabled
- [ ] Crop uses the Sprint 8 image pipeline (8.31). Verify non-language smart rules (9.17) and keep language rules deferred
- [ ] ADR-014 and the in-scope ADR-016 amendment merged before dependent work
- [ ] Verify 9A-9K against [the schedule](SPRINT-9.md) with actual SHA, tests, review and unresolved gates for each ID. Document conditional MU results by source and record blocked, deferred and lab work separately

---

## Metadata and Upload

**Goal:** Import metadata from TMDB and AniList with review before apply, show the admin which worldwide trending titles are missing from the library, and, once its gate passes, show viewers worldwide trending titles of the library on Home and a Trending page; once the provider terms and an exact mapping allow it, show one external reference score apart from the viewer's own rating, and a Top Rated row ranked by it.

**Related Stories:** US-005, US-007, US-008
**Related NFRs:** NFR-003, NFR-007, NFR-008

**Design authority:** ADR-014 (metadata, planned under [#245](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/245)/[#246](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/246)). The milestone name and metadata issue IDs are retained for traceability. The display title and slug stay the admin's own; the admin's own description always wins, provider text is used only when the admin has none and never overwrites admin-edited content; provider names are stored as aliases with their provenance, indexed only under the search rules of Issue 7.4. Schedule MU.1-MU.5 and MU.8-MU.10 conditionally within 9E-9G, subject to a separate accepted ADR-014 and rights for each source and use. MU.6 and MU.7 remain withdrawn. The criteria below summarize the approved plan; exact acceptance wording and sequencing are settled by ADR-014 (Issues MU.1-MU.5 and the provider side of MU.8) and the ADR-015 rules for Home rows (Issue MU.8); ADR-014 also settles the provider side of Issues MU.9 and MU.10, and the ADR-015 rules for Home rows apply to Issue MU.10.

### Issue MU.1: Metadata Catalog Foundation

**Description:**  
External IDs per title, episode and person; provider texts and field provenance stored apart from the admin's own fields; a title revision; the description becomes optional; a withdrawal job, fail-closed reads of expired provider text and a "refresh due" list of the titles whose TMDB data expires within 30 days: refreshed values that did not change get a new deadline, changed values wait for the admin's review, and values never refreshed are removed before the six-month limit.

**Acceptance Criteria:**
- A manual edit removes provenance; stale revisions return 409; with the withdrawal job stopped past a deadline no provider text is served while the catalogue still works

**Dependencies:** ADR-014 merged, Issue 7.2, Issue 7.4

---

### Issue MU.2: TMDB Movie Import

PR20 includes both the shared comparison and review pipeline and TMDB movie import. Prioritize MU.4 (PR22) before MU.3 (PR21) after PR20. If TMDB access blocks the shared work, splitting PR20 or changing the MU.4 dependency requires a separate Owner decision (PLAN-10).

**GitHub:** [#245](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/245)

**Description:**  
Admin search, preview and apply for TMDB movies, with attribution and the refresh flow; no viewer ever calls TMDB.

**Acceptance Criteria:**
- Per #245; non-admins get 401/403 with zero outbound calls; provider failures return 503 and never sign the admin out

**Dependencies:** Issue MU.1

---

### Issue MU.3: TMDB TV Seasons and Episodes

**Description:**  
Season links (one TMDB season to one local title), episode mapping, provider episode texts and renumbering detection. The preview may propose missing episodes; the admin creates the chosen DRAFT episodes through the catalog, and the import maps provider IDs only to local episodes the admin created (ADR-013).

**Acceptance Criteria:**
- Each TMDB season the admin picks maps to one local title (ADR-013 D12); duplicate episode claims return 409; an unknown season change needs re-identification and applies nothing. Splitting one TMDB season across two titles (split cours) is not an acceptance criterion until ADR-014 reconciles it with ADR-013

**Dependencies:** Issue MU.2, Issue 7.3

---

### Issue MU.4: AniList Title Import

**GitHub:** [#246](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/246)

**Description:**  
One title at a time: names, description, year and season, genres, a type suggestion and franchise suggestions from relations; data kept until refreshed or unlinked, with "last fetched" shown.

**Acceptance Criteria:**
- Per #246; rate budget with `Retry-After`; partial data never clears a field; no viewer call

**Dependencies:** Issue MU.2 (PR20, for the shared pipeline), ADR-014 and clearance for AniList use. MU.4 does not depend on MU.3. Each provider requires its own clearance.

---

### Issue MU.5: Trending Titles Missing from the Library

**Description:**  
An admin-only list of worldwide trending titles (AniList and TMDB charts) that the library does not have, fetched on demand and held in memory only; each provider is enabled only after its use is cleared in ADR-014.

**Acceptance Criteria:**
- Nothing written to the database; zero calls for non-admins; a provider without a cleared use is not called

**Dependencies:** Issue MU.2, Issue MU.4

---

### Issue MU.6: Resumable Upload Sessions

Withdrawn under #379. No tus session API, multipart resume or ADR-017 deliverable.
Keep the existing one-shot route, disk admission and 2048 MiB limit.

---

### Issue MU.7: Resumable Upload in the Admin SPA

Withdrawn under #379. No client resume after reload or network loss. Preserve the exit guard.
Check an ambiguous outcome before starting a fresh upload. Never replay it automatically.

---

### Issue MU.8: Worldwide Trending for Viewers

**Scope decision:** owner, 2026-12-07 and 2026-12-08 (#299). The Trending tab and page planned for Sprint 8 moved here, because without a provider source the page would hold only the admin's picks, and calling that "Trending" would mislead. No ranking is computed from this site's own viewers (`OUT_OF_SCOPE.md`).

**Description:**  
A "Trending thế giới" row at the end of Home and a "Trending" tab in the header that opens a Trending page with two separate sections, never merged into one ranking: "Trending thế giới" (TMDB and AniList charts) and "Phim nổi bật" (titles the admin features). Eligibility differs per section: "Trending thế giới" shows only library titles that are mapped by a stable provider ID, published and playable; "Phim nổi bật" shows published, playable titles the admin features, with or without a provider mapping. Viewers never call a provider. The worldwide section ships only when the provider terms allow this use (recorded in ADR-014) and a two-week pilot shows at least four playable matches on most days; once enabled, it hides whenever fewer than four playable titles remain. The tab, the page and the Home row appear only while the worldwide section is enabled, so a page of admin picks alone is never labelled "Trending".

**Acceptance Criteria:**
- Zero provider calls from viewers; the stored provider data follows the terms and retention rules of ADR-014
- Pilot evidence recorded before the switch; the row, the section and the tab hide below four playable titles
- Hidden, unpublished and unplayable titles never appear in either section; a featured title without a provider mapping still appears in "Phim nổi bật"; the two sections keep their own order and labels

**Dependencies:** ADR-014 merged, Issue MU.5, Issue 8.11, Issue 8.27

---

### Issue MU.9: External Reference Score

**Research extension for MU.9/MU.10, 2026-12-17.** Before considering year and season ranks, require ADR-014
evidence for the exact title/season, score and rank provenance, scope, format, coverage, eligibility, ties,
update and retention rules and permission to display them. Hide missing or unverified data. Never infer global
rank from local stock or compute community rankings. Keep personal scores independent.

**Scope decision:** owner, 2026-12-09 and 2026-12-12 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)). The viewer's rating is personal (Issue 8.3); the only score from outside is one reference score from one named source.

**Description:**

The title page can show one external reference score from one named source (for example "Điểm TMDB"), at the level it really belongs to (a title or a season), read from the local provider snapshot and never fetched by a viewer. It is never blended with the viewer's own rating, never shown beside scores of other providers and never used as a recommendation signal. It ships only after ADR-014 records the provider's terms for this use and evidence that the score maps to the exact title or season; a title without a verified mapping shows no score.

**Acceptance Criteria:**
- Zero provider calls from viewers; the stored score follows the terms and retention rules of ADR-014
- A title with a missing or unverified mapping shows no score; the source is named beside the score
- The viewer's rating and the reference score never combine into one number or one sort

**Dependencies:** ADR-014 merged, Issue MU.1

---

### Issue MU.10: Top Rated by the External Score

**Research only.** Two one-line year and season ranks without a repeated subtitle should open Anime Browse
with year, optional season, anime format and descending external score in a shareable URL. Preserve filters on
reload and Back/Forward. Label provider rank separately from the locally available results. See the
[original URL examples and gates](../design/OWNER-UI-REFINEMENT-2026-12-17.md). No Browse contract change yet.

**Scope decision:** owner, 2026-12-12 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)). The Top Rated row planned for Sprint 8 (Issue 8.25, superseded) moved here, ranked by the verified external score of Issue MU.9 instead of this site's own ratings.

**Description:**

A Home row "Đánh giá cao" of visible, playable titles ranked by the external reference score of Issue MU.9 and labelled with its source. The ranking rule, for example the provider's minimum number of votes, is set with ADR-014; the ADR-015 rules for Home rows apply.

**Acceptance Criteria:**
- Hidden below four eligible titles; only visible, playable titles with a verified mapping; deterministic order on ties
- Fixed query count; `Cache-Control: no-store`

**Dependencies:** Issue MU.9, Issue 8.11, an ADR-015 amendment that places the row in the Home order (D14)

---

### Metadata and Upload Definition of Done

Apply these checks per enabled scope in Sprint 9. Missing rights or evidence keep the affected work blocked and hidden. Record the reason and reopening conditions without ticking an unverified import.

- [ ] If provider images are in scope, document terms, licensing and provenance before reuse under [ADR-020 D1](../architecture/adr/ADR-020.md#d1-ownership-and-delivery-order). Test outbound secret protection and SSRF rejection, and prove images failing sandbox validation cannot publish.
- [ ] TMDB movies and TV and AniList titles import with review before apply, provenance and withdrawal
- [ ] The admin's own text is never overwritten automatically
- [ ] The trending admin list stores nothing
- [ ] Worldwide trending for viewers (Issue MU.8) enabled after its pilot, or its gate evidence recorded and the Trending tab still hidden
- [ ] The external reference score (Issue MU.9) and the Top Rated row ranked by it (Issue MU.10) enabled after their gate, or their gate evidence recorded and both still hidden

---

## Sprint 10 - Polish

**Goal:** Finalize error handling, documentation, OpenAPI/Swagger, Postman collection, VPS deployment preparation and Media Session.

**Related Stories:** US-017, US-018  
**Related NFRs:** NFR-011, NFR-012, NFR-015

ADR-018 governs Issue 10.9. Issues 10.10 and 10.11 retain their IDs here for traceability and are scheduled in Sprint 9D under ADR-016 and ADR-019 for 10.10 and 10.11.

### Issue 10.1: Backend Centralized Exception Handling

**Description:**  
Implement `@RestControllerAdvice` for centralized exception handling. Return consistent error response DTOs with status code, message, timestamp, optional validation errors.

**Acceptance Criteria:**
- Global exception handler catches common exceptions
- Error response DTO includes status, message, timestamp, optional errors field
- Validation errors include field names and messages
- 404, 400, 401, 403, 500 responses are consistent
- Stack traces not exposed in production responses
- Unit tests cover error response format

**Dependencies:** Sprint 9 complete

---

### Issue 10.2: Backend OpenAPI/Swagger Documentation

**Description:**  
Serve the frozen `docs/architecture/API-CONTRACT.yaml` through Swagger UI. The contract stays the only API document (contract-first, Issue #120): do not generate a second, code-first document or add OpenAPI annotations to controllers. Review the contract against the implemented endpoints and close any gap through a reviewed contract update.

**Acceptance Criteria:**
- Swagger UI accessible at `/swagger-ui.html` or similar, showing `API-CONTRACT.yaml` unchanged
- No code-first OpenAPI document or controller annotations
- Request/response schemas and auth requirements come from the contract
- API contract matches actual endpoint behavior; responses are validated in tests against `API-CONTRACT.yaml`
- Swagger UI exposure follows `SECURITY.md` and `INFRASTRUCTURE.md`
- Manual review confirms completeness

**Dependencies:** Issue 10.1

---

### Issue 10.3: Postman Collection

**Description:**  
Create comprehensive Postman collection covering all MVP endpoints. Include environment variables, auth setup, example requests.

**Acceptance Criteria:**
- Collection includes all auth, movie, upload, playback, search, library, admin endpoints
- Environment variables for base URL, tokens
- Pre-request scripts for token management
- Example requests with valid payloads
- Collection stored in `docs/testing/postman/` or root
- README documents how to import and use collection

**Dependencies:** Issue 10.2

---

### Issue 10.4: Frontend Error Boundaries and Global Error Handling

**Description:**  
Add React error boundaries to catch rendering errors. Implement global error handling for API failures. Display user-friendly error messages.

**Acceptance Criteria:**
- Error boundary wraps app or major routes
- Fallback UI displays on rendering errors
- Global API error handler shows toast/alert for network failures
- 401 errors follow the shared recovery policy of ADR-012 (one refresh and retry; sign-out only when the session has ended)
- 403 errors show forbidden message
- Error messages are user-friendly, not raw stack traces

**Dependencies:** Issue 10.1

---

### Issue 10.5: Documentation Review and Update

**Description:**  
Review and update README, API contract, deployment docs, `.env.example` to match actual implementation. Ensure all environment variables are documented.

**Acceptance Criteria:**
- README includes quick start, local setup, Docker Compose instructions
- README describes MVP features and architecture
- `.env.example` documents all required variables with descriptions
- API contract (OpenAPI) matches implementation
- No outdated information in docs
- Manual review confirms accuracy

**Dependencies:** Issue 10.3

---

### Issue 10.6: VPS Deployment Preparation

**Description:**  
Document VPS deployment steps for Oracle Cloud Free Tier. Include SSH setup, Docker installation, Compose deployment, HTTPS placeholder, backup/restore procedures.

**Acceptance Criteria:**
- Deployment doc includes VPS setup steps (SSH, Docker, Compose)
- Doc includes environment variable setup for production
- Doc includes HTTPS placeholder (Let's Encrypt setup deferred to Phase 5)
- Doc includes backup and restore procedures for PostgreSQL and MinIO
- Doc includes rollback procedure
- Doc includes known limitations and troubleshooting
- Exercise the media purge and orphan audit of the deployment README on isolated fixtures (synthetic DB rows, a disposable Silo): candidate and attempt queries, `mc rm --dry-run` with the trailing `/` (without it, `attempt-1` also lists `attempt-10/`), and protected current/newest-FAILED/in-flight/archive objects still present afterwards; after Issue 9.6, the rehearsal also stops writers including activation, rechecks eligibility (active and candidate assets spared) and commits `retired_at` before the dry-run deletion; record the evidence; this is not a production deletion
- Doc stored in `docs/deployment/`

**Dependencies:** Issue 10.5

---

### Issue 10.7: Local Smoke Test and Documentation

**Description:**  
Create and document local smoke test procedure. Test: start stack → register → login → admin upload → wait for encoding → playback → search → watchlist → rate. Document expected behavior and known limitations.

**Acceptance Criteria:**
- Smoke test procedure documented in `docs/testing/` or README
- Smoke test covers end-to-end flow: upload → encode → playback
- Smoke test includes search, library features, admin operations
- Known limitations documented
- Smoke test can be run by developer or reviewer
- Manual execution confirms all steps pass

**Dependencies:** Issue 10.6

---

### Issue 10.8: CI/CD Pipeline Enhancement

**Description:**  
Review and enhance GitHub Actions CI pipeline. Ensure backend, frontend, worker build and test in CI. Add Docker image build validation if needed.

**Acceptance Criteria:**
- CI pipeline builds backend, frontend, worker
- CI runs unit tests for backend and worker
- CI runs frontend build and lint
- CI validates Docker Compose file syntax
- CI fails on test failures or build errors
- CI badge added to README if desired

**Dependencies:** Issue 10.7

---

### Issue 10.9: Player Polish

**GitHub:** a new child issue created at the Sprint 10 start; #249 covers Issues 8.8 and 8.29 in Sprint 8

**Description:**  
Media Session actions. Shortcut help belongs to the Issue 8.8 bar ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md)). The speed menu and picture-in-picture moved to Sprint 8 as Issue 8.29, together with theater mode (owner decision 2026-12-07, #299).

**Acceptance Criteria:**
- Media Session never starts playback on page entry and follows the Auto Next rules of Issue 8.28

**Dependencies:** Issue 8.8, Issue 8.28

---

### Issue 10.10: Seek Thumbnails

**Scheduled in 9D (PR16).** Verify version ownership and backup coverage after S5 and the ADR-016 amendment.

**Description:**  
Keyframe-based thumbnail sprites produced in the post-encode stage and shown on the seek bar.

**Acceptance Criteria:**
- Cost and bytes per media hour measured; a stage failure keeps READY; backups include the thumbnails

**Dependencies:** Issue 8.20, Issue 8.8

---

### Issue 10.11: Styled Subtitle and PGS Rendering Spike

**Scheduled in 9D (PR17).** Measure each format independently. Production adoption needs a separate decision.

**GitHub:** [#248](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/248)

**Description:**  
Spikes for styled ASS (JASSUB) and PGS (libpgs-js), including their behaviour in Document picture-in-picture, cover performance, sync after seek and resize, teardown and licences. Sprint 8 SIDECAR text already follows ADR-018 D7 and ADR-019 D4. If the spike passes, the owner accepted the LGPL and FreeType obligations: the notices, the location of the corresponding LGPL source and a documented way to replace or relink the LGPL code; the repository stays MIT.

**Acceptance Criteria:**
- Per #248; a recommendation per renderer; production rendering gets its own issue only if adopted

**Dependencies:** Issue 8.10

---

### Sprint 10 Definition of Done

- [ ] Backend has centralized exception handling with consistent error responses
- [ ] OpenAPI/Swagger documentation is complete and matches implementation
- [ ] Postman collection covers all MVP endpoints
- [ ] Frontend has error boundaries and global error handling
- [ ] README and docs are accurate and up-to-date
- [ ] `.env.example` documents all required variables
- [ ] VPS deployment docs include setup, HTTPS placeholder, backup, rollback
- [ ] Local smoke test procedure is documented and passes
- [ ] CI pipeline builds and tests all modules
- [ ] No secrets committed; all secrets via environment variables
- [ ] Known limitations documented
- [ ] Project is ready for the local demo; the VPS demo follows the Pre-production gate and does not hold this sprint
- [ ] Player polish (Media Session) verified. See the Sprint 9 DoD for 10.10 and 10.11

---

## Pre-production gate

**Goal:** Measure on the target VM and switch on what waits for that evidence; prepare deployment. Local feature work never waits for this milestone. The A1 VM is created as an isolated qualification environment at about the end of Sprint 9, once the disk layout (#137), the harnesses (#190 and #232 code, the #124 candidate profile) and backup capture (Issue 9.12) are ready.

The measurement owners stay as they are: #124 (encode calibration, gate G1/G2 with a test-only 1080p candidate profile, and the A1 re-measurement of the first catalogue request after a backend start against its `NFR.md` bound, #321), #233 (mixed load, gate G4/G6 and the image-lane test), #180 (upload: the decimal 2 GB baseline remains required, the former 8 GiB resume test is on hold under #379), #137 with #190 (disk layout and storage fit, gate G5), and the owner's visual review of #124 outputs (gate G3). Items created when their gate is near:

- **1080p default for new encodes:** after G1-G6 pass (G1/G2 #124, G3 the owner's visual review, G4/G6 #233, G5 #137 with #190) and 1080p plays in the real browser; needs Issue 9.9; no upscaling, existing 720p assets unchanged
- **Release of source files enabled:** the admin release button with its dry-run list and a warning whenever only one archive copy exists, and the owner's authorization to turn on the server-side switch, after the runbook exists and the R2 volume-restore drill (#136; single-audio and multi-audio playback with a track switch, on a backup taken with writers drained) has passed; every release still rechecks the archive SHA-256, activation, the verified backup coverage of the current package and the owner's confirmation for the exact object set (Issue 9.13 ships it disabled)
- **Volume backups and the disaster-recovery document** (child of #136): a restore runs the provider withdrawal and replays later unlinks before serving traffic (mechanism in ADR-014 and the recovery runbook); automatic rotation within the free limit that deletes an older backup only after the new one is AVAILABLE; immediate failure notification and the admin banner; the free R2 drill on a 50 GB data volume before the volume grows; the mandatory set is verified: the database dump, the small files and one SHA-256-checked RAW copy on the owner's PC or NAS for each asset; no step that costs money or deletes the source volume without the owner's consent
- **Upload capacity (#379):** Keep 8 GiB as a conditional target. Its former path required MU.7, now withdrawn. Before considering promotion, obtain a new Owner decision on the upload mechanism, bounded resources and isolated target-VM qualification with #180 and #190 disk admission. No existing result authorizes raising 2048 MiB or retiring the one-shot route. Preserve #233 independently.
- **Image lane switched on:** after #233's lane qualification passes: #232 instrumentation, sustained and overlapping load, restart recovery, at most 5 % encode slowdown and the full playback thresholds; the sequential single-slot path stays the fallback
- **Remux adoption:** only if Issue 9.14 shows a gain on the target VM
- HTTPS preparation (#250), the deployment children of #136, and the security gates already in this milestone (for example #51, #54, #72, #138, #139, #141-#143 and #291) before the VPS demo; the local release does not wait for the target VM; public access remains a separate owner decision

Conditional items with no issue until their trigger:

| Item | Trigger |
|---|---|
| MPEG-2 sources | real samples and a deinterlace policy |
| VC-1 sources | Debian fixes CVE-2026-125199, and the media sandbox (Issue 8.17) exists |
| HDR-to-SDR conversion | HDR sources exist |
| An extra 720p rendition with adaptive switching | #233 shows viewers need it |
| Styled ASS or PGS rendering in production | Issue 10.11 recommends adoption; the adopting pull request ships the notices, the LGPL source location and the replace or relink route (ADR-019, #143) |
| Studio and creator pages | enough titles carry that data |
| Personal named lists | the owner asks after using the watchlist |
| An `ffprobe` inventory of the real library | the owner has a film library; tests keep generated lavfi fixtures |
| Automatic TMDB refresh | the owner asks |
| AniList characters, voice actors, staff and studios | After #246, design symmetric character/seiyuu cards and staff cards. Keep the hero, metadata and franchise while tabs, headings and See all switch the Detail component. Support deep links and history. Exclude manga/light novel Relations. [Owner detail](../design/OWNER-UI-REFINEMENT-2026-12-17.md) |

---

## Global Definition of Done (All Sprints)

Every sprint must satisfy:

- [ ] Code follows AGENTS.md rules (constructor injection, DTOs, no exposed entities, etc.)
- [ ] Unit tests cover service/business logic
- [ ] Integration tests cover API endpoints where applicable
- [ ] Backend uses SLF4J logging, not System.out.println
- [ ] Secrets externalized via environment variables
- [ ] No secrets committed to repository
- [ ] `API-CONTRACT.yaml` updated or confirmed; responses validated in tests
- [ ] Frontend handles loading, error, empty, success states
- [ ] Protected routes enforce authentication; admin routes enforce `ROLE_ADMIN`
- [ ] Docs updated if behavior, config, or contracts change
- [ ] Conventional commits used
- [ ] Git status reviewed before staging to avoid unrelated changes

---

## Risk Mitigation Through Sprint Order

The sprint order intentionally addresses high-priority risks from RISKREGISTER.md:

- **R-001 (Scope creep):** Sprint 1 establishes foundation without optional features; strict adherence to MVP scope throughout.
- **R-002 (FFmpeg behavior):** Issue 5.5 pins the HLS output profile and the output validation (ADR-010 D27); #123 verifies them against generated fixtures with the worker image binary, and #124 encodes on arm64, before dependent features.
- **R-003 (VPS resources):** Sprint 1 production Compose includes resource limits; NFR-002 validated before VPS deployment.
- **R-004 (API contract drift):** Sprint 10 reviews OpenAPI vs. implementation; Postman collection serves as contract test.
- **R-006 (Storage leaks):** 4.4 compensates uncommitted raw PUTs; 5.7 cleans failed/orphan/lost-finish prefixes and temp; deployment runbook owns manual superseded purge and orphan audit. Watching since the [Sprint 5 closeout](../testing/SPRINT-5-CLOSEOUT.md) verified the 5.7 failure-path tests.
- **R-007 (Queue failures):** 4.5 commits job-row outbox before publish and relays pending publication; 5.3/5.7 conditionally claim/finish and recover startup orphans with deadlines; Sprint 9 retries only newest FAILED. Never time out QUEUED by age.
- **R-008 (Auth/RBAC):** Sprint 2 completed before catalog and upload features; authorization tests required.
- **R-012 (Tests lag):** Definition of Done includes tests for every sprint; traceability matrix tracks coverage.
- **R-014 (HLS delivery and player authentication):** ADR-011 pins the proxy headers, the hls.js-only player and token refresh during playback; Sprint 6 verified them with proxy tests, player unit tests, hand-run rows for Chrome or Edge, a scripted Firefox row (accepted by the owner in place of the hand-run row of ADR-011 D5) and the #125 Chrome smoke (see the Sprint 6 closeout).
- **R-015 (Progress durability):** ADR-011 writes each accepted progress update directly to PostgreSQL with a forward-only upsert; PostgreSQL integration tests cover a read right after a save, concurrency and completion; the Chrome playback smoke (#125) covers a player reload that resumes near the last save.

---

## Assumptions

1. Backend and worker use Spring Boot 4.x with Java 21 (ADR-002, amended 2026-10-18); frontend uses React 18 with TypeScript.
2. Docker Compose is used for local and VPS deployment; no Kubernetes.
3. One video quality per asset: 720p today, a 1080p default for new encodes after the target-VM gate (#124, #233); several audio tracks per asset are in scope (ADR-016, frozen in #316); an extra rendition only on #233 evidence.
4. PostgreSQL full-text search with a Java accent-folding normalizer and aliases shipped in #277/#279 (ADR-015). Reconsider Elasticsearch only if a relevance fixture shows PostgreSQL falls short.
5. MinIO buckets are private; HLS delivered through authenticated backend proxy.
6. Worker concurrency is 1 for MVP stability.
7. No Redis service is deployed (#234); PostgreSQL is source of truth. Future cache features must meet ADR-011 D9.
8. Authentication follows ADR-012, delivered in Sprint 6: an in-memory access token, an HttpOnly refresh cookie and server-side sessions with bounded revocation; no token in `localStorage`.
9. GitHub Issues will be created based on this backlog; issue numbers referenced in commits.
10. Test media is generated at test time with FFmpeg lavfi (#123); no third-party sample media is committed. Demo media stays local to the owner.

---

## Blockers and Dependencies

**External Dependencies:**
- FFmpeg and FFprobe must be available in worker Docker image
- Oracle Cloud Free Tier VPS account for demo deployment (Phase 5)
- Let's Encrypt for HTTPS (deferred to Phase 5 deployment)
- A free TMDB API key before any TMDB calls. Recheck TMDB and AniList terms for each planned use at implementation and record clearance in ADR-014 before accessing that source.

**Internal Dependencies:**
- Auth (Sprint 2) must complete before catalog, upload, streaming features
- Upload (Sprint 4) must complete before worker (Sprint 5)
- Worker (Sprint 5) must complete before streaming (Sprint 6)
- The content model and search (Sprint 7) come before the library (Sprint 8), which keys on titles and episodes
- Measurements and switches that need the target VM wait in the Pre-production gate; local work does not
- Admin Operations (Sprint 9) depends on upload and worker completion

**Known Risks:**
- FFmpeg command may differ on ARM vs x86 architectures (mitigate with early worker testing)
- VPS resource constraints may require tuning (mitigate with resource limits and monitoring)
- HLS playback may require MIME type and CORS configuration (mitigate with early browser testing)

---

## Next Steps After Sprint 10

After Sprint 10 and the Metadata and Upload milestone, and as the Pre-production gate's measurements allow, the project enters **Phase 4 - Testing and Hardening** and **Phase 5 - Deployment and Operations**:

1. Execute comprehensive Postman/Newman tests
2. Create manual E2E test checklist and execute
3. The isolated Oracle A1 qualification environment (no public access) is set up earlier, at about the end of Sprint 9, once the disk layout (#137), the harnesses (#190 and #232 code, the #124 candidate profile) and backup capture (Issue 9.12) are ready; the Pre-production gate measurements and the R2 restore drill run there
4. Test backup, restore and rollback and write the operations runbook and the disaster-recovery document
5. Close the security gates of the Pre-production gate (for example #51, #54, #72, #138, #139, #141-#143 and #291) and configure HTTPS with Let's Encrypt (#250)
6. Deploy the VPS demo over HTTPS only after the #124, #180, #190 and #233 evidence, the applicable security gates, the #136 children, tested recovery and HTTPS are in place, and verify its stability; the demo retains 2048 MiB pending a separate decision under #379; public access stays a separate owner decision, and the site is never indexed by search engines
7. Keep the deployment children of #136 current
8. Enter Phase 6 - Portfolio finalization (README polish, demo video, architecture diagram)

---

## Revision History

| Date | Version | Change |
|---|---|---|
| 2026-07-05 | 1.0 | Initial backlog created from PROJECTPLAN.md, USERSTORIES.md, NFR.md, TRACEABILITY.md |
| 2026-08-08 | 1.0 | Sprint 1 Definition of Done marked complete |
| 2026-08-11 | 1.0 | Registration contract aligned with the Sprint 2 scope |
| 2026-09-18 | 1.0 | Verified Sprint 2 auth closeout recorded |
| 2026-10-06 | 1.0 | Sprint 3 catalog contract frozen (#95): Issues 3.2-3.5, 3.8 and 7.2 updated |
| 2026-10-18 | 1.1 | Platform statements in Issues 1.1 and 1.2 and Assumption 1 changed from Spring Boot 3.x to Spring Boot 4.x after the ADR-002 amendment (Issue #50) |
| 2026-11-03 | 1.3 | Sprint 5 worker design (ADR-010 D25-D28, #122): design authority line, Issues 5.4-5.8 criteria and tests, the Sprint 5 DoD wording, the Issue 10.6 purge rehearsal, the R-002 mitigation and Assumption 10 |
| 2026-11-14 | 1.4 | Sprint 6 streaming design (ADR-011, #104/#105/#107/#126): design authority line, Issues 6.1-6.3 and 6.5-6.8 criteria and tests, Issue 6.4 withdrawn, the Sprint 6 DoD progress line, the catalog visibility criteria in Issues 6.3, 6.5, 7.3, 7.4, 8.1, 8.2 and 8.3 (404 for operations that take a `movieId`, filtered results for lists), the Issue 8.2 history writer, the Issue 9.1/9.4 admin projection, R-014/R-015 and Assumption 7 |
| 2026-11-19 | 1.5 | Browser session design (ADR-012, #72): Issues 6.9 and 6.10 added to Sprint 6, Issue 6.6 depends on Issue 6.9, a Sprint 6 DoD line for the session model |
| 2026-11-22 | 1.6 | Issue 6.6 follows the ADR-011 addendum of 2026-11-22: the D2 budget per hls.js load and terminal HLS load errors in hls.js 1.7.4 (#223) |
| 2026-10-26 | 1.2 | Contract-first API documentation (Issue #120, owner decision 2026-10-18): the Global Definition of Done requires `API-CONTRACT.yaml` updated or confirmed with responses validated in tests instead of OpenAPI annotations, and Issue 10.2 serves the frozen contract in Swagger UI instead of generating a code-first document |
| 2026-11-26 | 1.7 | Sprint 6 closeout (#256): `**GitHub:**` lines under Issues 6.1-6.3 and 6.5-6.10, and the Sprint 6 DoD ticked except the Postman item (#254), with a verified note |
| 2026-11-26 | 1.8 | Owner scope decisions of 2026-11-25/26 (#258): Sprint 7 rewritten on the content model and search (Issues 7.1-7.7, GitHub #259-#264 and #129); Sprint 8 renamed, its items keyed on titles and episodes, Issues 8.8-8.20 added; Sprint 9 renamed, Issues 9.6-9.18 added; the Metadata and Upload milestone (Issues MU.1-MU.7); Issues 10.9-10.11; the Pre-production gate section with conditional items; the dependency flow, Assumptions 3 and 4, external and internal dependencies |
| 2026-12-08 | 1.9 | Owner scope decisions of 2026-12-07/08 (#299): Sprint 8 goal, scope decisions, design authority (ADR-022 added, ADR-017 moved) and GitHub issue lines; library notes on Issues 8.1-8.3, 8.5 and 8.6; Issues 8.11 and 8.12 expanded, with an ADR-013 amendment for the Browse `type` filter and the expected episode count; Issues 8.21-8.33 added (library tracking, hide from Continue Watching, history deletion and mark as watched, the library page, Top Rated, new episodes, the hero, Auto Next, speed, picture-in-picture and theater mode, the subtitle text style, the admin image upload moved from Issue 9.15, image variants, performance evidence); the Sprint 8 Definition of Done; Issue 9.15 moved to Sprint 8 and the ADR-016 amendment at the Sprint 9 start; ADR-017 at the start of the Metadata and Upload milestone and Issue MU.8 (worldwide trending for viewers, which replaces the conditional viewer trending row of the Pre-production gate); Issue 10.9 reduced to Media Session and the shortcut list |
| 2026-12-08 | 1.10 | Library design (ADR-022, #130): contract notes under Issues 8.1-8.7 name the `/api/v1/me/library`, history, rating and ratings-list operations that replace their watchlist, array and rating wording; design pointers under Issues 8.21-8.23 (the first-play trigger, hiding, the progress generation, mark unwatched and the migration) |
| 2026-12-09 | 1.11 | Owner decision of 2026-12-09 (#200): the manual screen-reader rows of Issues 8.8 and 8.33 and the Sprint 8 Definition of Done are optional and no longer a gate; the automated accessibility checks and the manual keyboard rows stay (UI-BRIEF section 13, NFR-017) |
| 2026-12-12 | 1.12 | Sprint 7 closeout: `**GitHub:**` lines under Issues 7.1-7.7 name their pull requests, and the Sprint 7 DoD is ticked except its last item, whose Postman part is not met, with a verified note |
| 2026-12-13 | 1.13 | Owner decisions of 2026-12-09 and 2026-12-12, with the owner's forwarded review of 2026-12-12 (#327): Sprint 8 goal, scope decisions, design authority (ADR-016 with its #320 amendment, ADR-018 and ADR-022 merged; the ADR-022 amendment and ADR-023 added) and GitHub issue lines; the personal 1-10 rating in Issues 8.3, 8.7 and 8.14; Issues 8.4 and 8.25 superseded; Issue 8.26 rewritten as the "Mới thêm" and "Mới cập nhật tập" tabs; the 3-second countdown in Issue 8.28; pinned collections in Issue 8.15; Issues 8.34-8.40 added (custom lists, Follow and in-app notifications, statistics, advanced Browse filters, bulk episode creation, franchise orders and part roles, the Settings page); the Sprint 8 Definition of Done; Issues MU.9 and MU.10 (the external reference score and Top Rated by it) with the Metadata and Upload goal and Definition of Done |
| 2026-12-14 | 1.14 | Owner decisions of 2026-12-14 (ADR-022 decimal ratings amendment, [#336](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/336)): the personal rating becomes a decimal from 1.0 to 10.0 in steps of 0.1 in the Sprint 8 goal, Issues 8.3, 8.7, 8.14 and 8.37 and the Sprint 8 Definition of Done; the viewer's own rating figures of Issue 8.36 are confirmed, in ten ranges; Issues 8.1 and 8.24 gain the "Chưa đặt trạng thái" view and the sort by the viewer's own rating |
| 2026-12-14 | 1.15 | Batch A ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md), #341) covers watch-page focus, controls and shortcut help, the library link and Settings. Follow and in-app notifications are deferred until after the MVP. Home retains the first-playable event. |
| 2026-12-15 | 1.16 | R4 (#305) records the final recommendation and Home availability rules for Issues 8.13, 8.14 and 8.26, including P-B1 and Batch B dependencies and the PostgreSQL evidence due at implementation. |
| 2026-12-31 | 1.17 | Owner schedule for [9A-9K](SPRINT-9.md), single-audio first, conditional MU, 10.10 and 10.11 in 9D, early recovery and telemetry, separate rollout gates |

---

**End of Backlog**
