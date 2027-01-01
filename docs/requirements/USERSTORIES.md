# User Stories

## Story ID Convention

Use stable IDs in the format `US-###`. Do not renumber existing stories after implementation begins.

## MVP Stories

### US-001 - Register Account

As a guest, I want to create an account so that I can use protected VoD features.

Acceptance criteria:

- Registration accepts email, password, and display name.
- Invalid email, weak password, or duplicate email returns a validation error.
- Passwords are stored as BCrypt hashes, never as plaintext.
- New users receive `ROLE_USER` by default.
- The registration response does not expose password data.

### US-002 - Login And Receive Token

As a registered user, I want to log in so that I can access protected APIs.

Acceptance criteria:

- Login accepts valid credentials and returns the user profile and JWT access token in JSON; the refresh token travels only in the HttpOnly `vod_refresh` cookie. [ADR-012 Issue 6.9](../architecture/adr/ADR-012.md) supersedes the original body-based refresh-token delivery.
- Invalid credentials return a generic authentication failure.
- JWT secret and expiration settings come from environment variables.
- Protected APIs reject missing, expired, or malformed tokens.

### US-003 - Logout

As a logged-in user, I want to log out so that the frontend clears my authenticated session.

Acceptance criteria:

- The frontend removes local authentication state on logout.
- Protected pages redirect unauthenticated users to login.
- The backend behavior is documented if tokens are stateless for MVP.

### US-004 - Role-Based Access Control

As an admin, I want admin-only operations protected so that regular users cannot manage media.

Acceptance criteria:

- Admin upload, metadata mutation, encoding retry, and admin dashboards require `ROLE_ADMIN`.
- Regular users receive a forbidden response for admin APIs.
- Frontend admin routes are hidden or blocked for non-admin users.

### US-005 - Browse Movies

As a user, I want to browse available movies so that I can choose something to watch.

Acceptance criteria:

- Movie list returns persisted movies from PostgreSQL.
- Results support pagination.
- Response includes enough metadata for list cards.
- Loading, empty, and error states are handled in the frontend.

### US-006 - View Movie Details

As a user, I want to view movie details so that I can decide whether to watch it.

Acceptance criteria:

- Detail page shows title, description, release year, genres, people metadata, the viewer's own rating, and video availability status. Since 2026-12-09 no average or count of this site's ratings across viewers is shown ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)).
- Missing movie IDs return a not-found response.
- The page does not expose admin-only controls to regular users.

### US-007 - Manage Movie Metadata

As an admin, I want to create, update, and delete movie metadata so that the catalog stays accurate.

Acceptance criteria:

- Admin can create and edit movie title, description, release year, genre, actor, director, and related video asset metadata.
- Select one or more existing genres by ID. Creating a genre is separate and renaming it preserves its assignments.
- Reject stale metadata, archive and ordering changes. Preserve the authorized admin's edits for comparison
  and explicit reapplication. A lost response requires readback before another decision (V34, #288).
- Recover private autosaved drafts after reload or on another device with the same authorized account.
  Discard only the observed version. Warn when changes are unsynchronized (V35, C-P16).
- Required fields are validated.
- Delete behavior is explicit and documented before implementation.
- API responses use DTOs, not JPA entities.

### US-008 - Upload Video

As an admin, I want to upload a video file so that it can be processed for streaming.

Acceptance criteria:

- Upload accepts configured allowed video MIME types only: MP4, MKV, WebM, and MOV for MVP.
- Upload enforces configured size limits.
- Raw video is stored in MinIO.
- A new video asset and attempt-1 job are committed together as QUEUED in PostgreSQL for each upload; UPLOADED is reserved. At most one in-flight asset per movie; a competing upload returns 409.
- An encoding job is published after commit; a pending publication is recovered by the job-row outbox/relay ([ADR-010](../architecture/adr/ADR-010.md)). A pending or failed replacement preserves the previous current READY playback.
- Upload returns a status that the admin UI can display.

### US-009 - Process Encoding Job

As the system, I want a worker to process encoding jobs asynchronously so that uploads do not block API requests.

Acceptance criteria:

- Worker consumes jobs from `video-encoding-queue`.
- Worker marks assets as `PROCESSING` before media work begins.
- Worker runs FFprobe to extract useful metadata.
- Worker runs FFmpeg to generate HLS output.
- Worker uploads HLS artifacts to MinIO.
- Worker marks successful jobs as `READY`.
- Worker marks failed jobs as `FAILED` with diagnostic information suitable for admin review.

### US-010 - Play HLS Video

As a logged-in user, I want to play a ready video in the browser so that I can watch it without manual file handling.

Acceptance criteria:

- Playback is allowed only for authenticated users.
- Backend returns playback information for ready assets.
- Frontend plays `.m3u8` HLS output through hls.js only; a browser that hls.js cannot run in shows an unsupported-browser state (ADR-011 D1).
- Player shows loading, buffering, and error states.
- Not-ready or failed assets are shown with clear status.
- On watch-page entry the player receives focus once unless I already chose another target. Its hotkeys are always active only while it has focus ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md), [ADR-018 D3](../architecture/adr/ADR-018.md#d3-keyboard)).

### US-011 - Resume Playback

As a user, I want playback to resume near my last watched position so that I can continue watching later.

Acceptance criteria:

- Frontend sends progress updates every 5 to 10 seconds while playing, and when playback pauses, seeks, ends or the page is hidden.
- Backend commits each accepted update to PostgreSQL before responding (ADR-011 D9).
- The server marks a movie finished (watched) when playback reaches its end or 90% of its duration. Reopening a movie resumes at the saved position; only a movie played to the end starts again from the beginning.
- Movie detail or watch page can retrieve the last saved position.
- Continue-watching list shows recently started but unfinished movies.

### US-012 - Search Catalog

As a user, I want to search films and series so that I can quickly find relevant content.

Acceptance criteria:

- Search supports title names and aliases, description, genre, actor, and director, with one result per title.
- PostgreSQL full-text search supports Vietnamese accent folding (including đ/Đ), Japanese text and romaji aliases (ADR-015, delivered in #277/#279).
- Title suggestions, at most five, are available for the frontend.
- Search uses real persisted title metadata and never reveals unpublished titles or the names linked only to them.
- Empty query and no-results behavior are defined.

### US-013 - Manage Watchlist

As a user, I want to add and remove movies from my watchlist so that I can save movies for later.

Acceptance criteria:

- User can add a movie to their watchlist.
- User can remove a movie from their watchlist.
- Watchlist is scoped to the authenticated user.
- Duplicate watchlist entries are prevented.

### US-014 - Watch History

As a user, I want a watch history so that I can see what I have watched recently.

Acceptance criteria:

- Starting or updating playback records a watch history entry.
- User can retrieve their own recently watched movies.
- Users cannot read another user's watch history.

### US-015 - Rate Movie

As a user, I want to give a title my own score so that I can remember how much I liked it and find it again.

Acceptance criteria:

- User can create, update or remove their own rating for a title.
- A rating is a decimal from 1.0 to 10.0 in steps of 0.1 (owner decision, 2026-12-14; an integer from 1 to 10 from 2026-12-09, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)); other values are rejected, never rounded.
- The rating is personal: no average or count of this site's ratings across viewers is returned or shown anywhere; the rating figures in the viewer's own statistics (US-022), confirmed by the owner on 2026-12-14, count only that viewer's ratings.
- Users cannot submit ratings for another user.

### US-016 - Admin Encoding Status And Retry

As an admin, I want to inspect video processing status and retry failed jobs so that recoverable processing errors can be handled.

Acceptance criteria:

- Admin dashboard shows uploaded videos and encoding status.
- Failed assets expose safe diagnostic information.
- Retry is allowed only for the newest asset of its movie when `FAILED`; conditional claim and next-attempt insert prevent double retries. Others return 409 VIDEO_ASSET_NOT_RETRYABLE.
- Retry publishes a new encoding job without duplicating movie metadata.

### US-017 - Run Local Stack

As a developer, I want to run the full stack locally so that I can test the complete flow before deployment.

Acceptance criteria:

- Docker Compose starts frontend, backend, worker, PostgreSQL, RabbitMQ, MinIO, and Nginx when those components exist.
- `.env.example` documents required variables.
- Local smoke test proves health checks and basic connectivity.

### US-018 - Deploy Demo To VPS

As an operator, I want to deploy the app to an Oracle Cloud Free Tier VPS so that the project has a public demo.

Acceptance criteria:

- Deployment instructions cover required VPS packages and environment variables.
- HTTPS is configured through Nginx and Let's Encrypt.
- Named volumes preserve database and object storage data across container restarts.
- Rollback and backup procedures are documented before production-style demo use.

### US-019 - Update User Profile

As a logged-in user, I want to update my display name so that my profile reflects how I want to appear in the app.

Acceptance criteria:

- User can update only their own display name.
- Display name validation matches registration rules.
- Response returns the updated profile DTO.
- Users cannot update email, roles, password, or another user's profile through this endpoint.

## Stories Added 2026-12-13

The owner decided these on 2026-12-09 and 2026-12-12 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)); the BACKLOG issue of each is named in brackets.

### US-020 - Keep Personal Lists

As a user, I want to keep my own named lists of titles so that I can group titles my way, apart from my tracking statuses.

Acceptance criteria:

- User can create, rename and delete private lists and add or remove titles; one title can be in several lists (Issue 8.34).
- Lists are never visible to another user, admin included, and are never shared.
- Deleting a list leaves tracking statuses, ratings and history unchanged.
- A user has at most 50 lists of at most 1,000 titles each.

### US-021 - Follow a Title

Follow and in-app notifications are deferred until after the MVP ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md), [Issue 8.35](BACKLOG.md#issue-835-follow-and-in-app-notifications)). The first-playable event stays with Home (US-024).

### US-022 - See My Viewing Statistics

As a user, I want simple statistics of my library so that I can see what and how much I have watched.

Acceptance criteria:

- Statistics show titles per tracking status, completed episodes and my top genres (Issue 8.36); the number of titles I rated, my own rating average and my distribution in ten ranges from 1,0 to 10,0 (confirmed by the owner on 2026-12-14).
- A total duration of completed episodes is labelled as an estimate, never as viewing time.
- Only my own data and visible titles count.

### US-023 - Manage My Settings

> **[ADR-019 D4](../architecture/adr/ADR-019.md#d4-always-on-display-and-accessibility) amendment.** Settings omit subtitle controls. Keep audio, shortcut help, existing preferences and reset coverage.

As a user, I want one Settings page so that I can change my profile and my player preferences in one place.

Acceptance criteria:

- The page edits the display name (US-019), Auto Next and default speed, later also audio language (Issue 8.40). It lists the player shortcuts as help ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md)).
- Player preferences are stored on this device for this user and take effect in the player.
- Before MVP, replace the temporary “Giao diện · Sắp có” label with a working Appearance setting after review of its behavior, storage and accessibility. Avatar C, password changes and theme selection remain separate future decisions ([Owner schedule](SPRINT-9.md)).

### US-024 - See What Is New

As a user, I want to see newly added titles and newly added episodes so that I notice new things to watch.

Acceptance criteria:

- Home shows one section with the tabs "Mới thêm" and "Mới cập nhật tập" (Issue 8.26).
- A title counts as new from the moment it first becomes watchable; a title with nothing watchable yet is not new.
- Episodes playable at a title's launch contribute to "Mới thêm". Later playable episodes can put the title
  in "Mới cập nhật tập", with up to three labels and the remaining count for the latest eligible update group.
- Re-encoding, replacing a video or republishing preserves first availability. Titles already playable at
  cutover appear after live additions in "Mới thêm". Legacy episodes do not fill "Mới cập nhật tập". See
  [ADR-015 D20](../architecture/adr/ADR-015.md#d20-first-availability-and-the-home-availability-read).
