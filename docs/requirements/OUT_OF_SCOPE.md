# Out Of Scope

This document prevents scope creep. Features listed here must not be implemented unless a later task explicitly moves them into scope.

On 2026-11-25 and 2026-11-26 the owner moved several items into scope (#258), more on 2026-12-07 and 2026-12-08 ([#299](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/299)), and on 2026-12-09 and 2026-12-12 they moved some items in and others out ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327); some came through the owner's independent review of the Sprint 8 plan, forwarded on 2026-12-12, and say so). Each section lists them under "Moved into scope" with the design that will govern them; until that design merges, the frozen ADRs govern. The "Allowed focus" lists keep the scope approved before 2026-11-25; `BACKLOG.md` and `TRACEABILITY.md`, not this document, say what is delivered. Items marked "conditional" start only when their trigger is met; the trigger is evidence, a dependency or a third party, never an "after MVP" label.

## Architecture And Platform

Out of scope:

- microservices split
- Kubernetes
- Kafka
- Elasticsearch (the single rule is in the Search section)
- managed AWS production stack such as ECS, RDS, ALB, or full S3-first architecture
- service mesh
- multi-region deployment
- more than one active video encode: several encode workers, encode concurrency above one, or overlapping worker replicas. A separately budgeted admin-image job, when it is enabled after measurement, is not a second video encoder ([ADR-020](../architecture/adr/ADR-020.md))
- paid hosting, a paid storage service, or a CDN for video (Cloudflare's free CDN terms exclude video; a private Cloudflare One route or a direct HTTPS origin is compared in #250)
- search-engine indexing (SEO), at any stage
- a large simultaneous-viewer target: the platform serves a handful of private viewers (#233 measures the reference load)

Reason: the project direction is a modular monolith plus worker running through Docker Compose on one VM. Public exposure is a separate owner decision after HTTPS, backup and resource evidence (#136, #250).

## Media And Streaming

Out of scope:

- live streaming
- DRM
- payments-gated streaming
- 4K output, native HDR or Dolby Vision output, and real-time transcoding
- bulk re-encoding of the existing library, to 1080p or otherwise
- AI scanning of the whole library (for example automatic intro detection), heavy AI analysis, model training, a self-hosted LLM or persistent embeddings
- MP4 range streaming as the primary playback architecture
- real-time encoding updates through WebSocket or SSE
- native HLS playback (`video.src`), AirPlay and casting, which cannot send the bearer header ([ADR-011 D1](../architecture/adr/ADR-011.md#player-transport-and-authentication-d1-d4))
- subtitle authoring beyond importing timings, and OCR of bitmap subtitles
- surround-sound passthrough (audio is encoded to AAC stereo)
- importing an HLS package prepared elsewhere
- automatic skipping of intros or endings
- automatic playback on page entry: a reload, back or forward, a deep link, Retry or a shared link never starts playback by itself (Auto Next, below, is the only automatic start)

Moved into scope (owner, 2026-11-25/26):

- **1080p default for new encodes (conditional):** after the target-VM gate (#124, #233) passes, with preset, CRF and maxrate taken from that measurement; no upscaling; existing 720p assets stay as they are (ADR-016, frozen in #316)
- **multi-audio:** planned under ADR-016 and ADR-018, deferred beyond Sprint 9. Keep V1 selection until the separate V2 gates pass ([schedule](SPRINT-9.md)).
- **wider source support:** DTS and TrueHD audio converted to AAC; MPEG-2 video once real samples and a deinterlace policy exist (conditional); VC-1 only after Debian fixes CVE-2026-125199 and a media sandbox exists (conditional); PGS subtitles always preserved as `.sup` files, whether or not rendering ships, never dropped silently (ADR-016, frozen in #316)
- **remux:** a spike only; copying source video into the package ships only if the spike measures a gain on the target VM (ADR-016, frozen in #316)
- **HDR-to-SDR conversion (conditional):** a corrective conversion when HDR sources exist; native HDR output stays out
- **an extra 720p rendition with adaptive switching (conditional):** only if #233 shows that viewers need it
> **[ADR-019](../architecture/adr/ADR-019.md) amendment.** Replace remembered subtitle preferences and styling with always-on vi or approved HARD. Include batch matching, authorized waveform preview and undo in Sprint 8. Require reviewed markers and chapter controls after activation in Sprint 9. No automatic skipping or synchronization dependency.

- **subtitles:** admin-prepared SRT and WebVTT sidecars or licensed verified Vietnamese hardsub. Worker candidates wait for 9.11. Styled ASS and PGS rendering require separate adoption after #248.
- **custom player controls:** an own control bar with shortcut help, menus, captions and hotkeys always active only while the player has focus ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md)), with a temporary switch back to native controls until the keyboard checks pass; Media Session later, in Sprint 10 (ADR-018, frozen in #313; controls shipped in #353 for #249, native remains the default)
- **timed markers:** intro, ending and chapter markers confirmed by the admin, shown as skip buttons and chapters
- **"Tập tiếp theo" (next episode):** an explicit button that starts the next episode once; never on reload or a shared link

Moved into scope (owner, 2026-12-07/08, #299):

- **Auto Next (automatic playback of the next episode):** on by default, with a remembered setting to turn it off; only after the episode really ends (not at the 90 % completion mark), after a 3-second countdown the viewer can cancel (owner, 2026-12-09, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)); access and the asset checked again before the switch; never on reload, back or forward, a deep link or Retry; never past a hidden or unready episode, never to another title or franchise part; a manual play button when the browser blocks autoplay; "Bạn vẫn đang xem chứ?" after three consecutive automatic advances without interaction (ADR-018, frozen in #313 and amended in #328, which amends ADR-011 D8 and ADR-013 D4; Issue 8.28 shipped in #366 with native countdown in #367)
- **playback speed and picture-in-picture,** moved from Sprint 10 to Sprint 8, and **theater mode**; player preferences remembered on the device for each viewer (ADR-018, frozen in #313; Issue 8.29 shipped in #353, captioned PiP in #385 with updates in #387, [manual D4 checks](../testing/SPRINT-8-CLOSEOUT.md#vietsub-and-preview) remain open)
- **subtitle readability:** one responsive overlay under ADR-019 D4. No settings, automatic translation, OCR or extraction in 8.9.

Allowed focus:

- one reliable HLS output path
- one fixed output profile that fits a 1280x720 box (720x1280 for portrait) without upscaling ([ADR-010 D27](../architecture/adr/ADR-010.md#sprint-5-worker-media-decisions-d25-d28))
- admin-visible encoding status

## Upload Experience

Out of scope:

- presigned direct upload to object storage
- virus scanning
- resumable browser uploads after network loss or reload (#379, MU.6 and MU.7 withdrawn)
- raising the deployed upload limit above 2048 MiB under the former MU.7 plan

Moved into scope (owner, 2026-11-26):

- **a larger, configurable size limit (conditional):** 8 GiB remains a target. Under #379 a new Owner decision on the route and qualification is required before reconsideration. Retain the one-shot route, #190 disk admission, #180 decimal 2 GB baseline and #233.

Allowed focus:

- backend receives `MultipartFile`
- validates type and size
- stores raw file in MinIO
- publishes an encoding job

## Search

Out of scope:

- Elasticsearch or OpenSearch, until a relevance fixture shows that PostgreSQL cannot meet quality or latency
- personalized search ranking
- indexing provider descriptions (TMDB or AniList)
- indexing TMDB-derived values, unless TMDB's permission is recorded in ADR-014 first (eligible AniList name aliases are indexed)

Moved into scope (owner, 2026-11-03 and 2026-11-26):

- **accent-insensitive search with admin-managed aliases**, through a versioned Java text normalizer (ADR-015, delivered in #277/#279)
- **a `pg_trgm` typo fallback:** selected by the Issue 7.5 relevance fixture and delivered in #279. It runs for eligible queries only when the strict tiers find no visible title under the same filters.

Allowed focus:

- PostgreSQL full-text search over real title metadata
- title suggestions, at most five

## Metadata And Providers

In scope (owner, 2026-11-24 and 2026-11-26): admin-only TMDB import (#245) and AniList import one title at a time (#246), each reviewed before apply (ADR-014, planned). The display title and slug stay the admin's own, and provider names become provenance-tracked aliases. The admin's own description always wins; provider text is used only when the admin has none, and admin-edited content is never overwritten automatically. TMDB data is refreshed by the admin or removed before its six-month limit.

Out of scope:

- bulk import and scheduled synchronisation (automatic TMDB refresh only if the owner asks)
- mirroring provider images, such as TMDB posters
- provider calls triggered by viewers
- external scores shown beside one another from several providers or blended into one number, and any external score whose provider terms and exact title or season mapping are not recorded, IMDb included (owner, 2026-12-09 and 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))
- NFO import or export
- other providers (MAL, TheTVDB, OMDb) unless a measured gain justifies one
- AniList staff, voice actors, characters and studios, until a follow-up issue after #246 (including full Detail tabs and cards in the [owner decision](../design/OWNER-UI-REFINEMENT-2026-12-17.md)). Year and season ranks remain research pending ADR-014
- airing schedules (needs provider terms and reliable dates)

Moved into scope (owner, 2026-12-09 and 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327); conditional):

- **one external reference score** from one named source, shown apart from the viewer's own rating and never blended with it, and a **Top Rated row** ranked by that score, in the Metadata and Upload milestone (ADR-014, planned; BACKLOG Issues MU.9 and MU.10). The trigger is the provider's terms for this use recorded in ADR-014 and evidence of an exact title or season mapping.

## User Product Features

Out of scope:

- comments
- social features, including friends
- public profiles
- notification channels outside the website: Web Push, Discord and Telegram (removed by the owner on 2026-12-09, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)); email about new episodes is later work that needs its own design (address verification, opt-in and unsubscribe)
- **Follow and in-app notifications** are deferred until after the MVP ([owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md), reversing Q1 of 2026-12-12, [Issue 8.35](BACKLOG.md#issue-835-follow-and-in-app-notifications)). Home uses the first-playable event delivered in #360 and #370 for [Issue 8.26](BACKLOG.md#issue-826-new-titles-and-new-episodes-tabs) (#305).
- public reviews and a social feed (removed by the owner on 2026-12-09); a personal rating is not a review
- a community score: an average or count of this site's ratings across viewers anywhere, admin included, and any ranking computed from them, such as a Top Rated row (owner, 2026-12-09 and 2026-12-12)
- measuring real viewing time, which needs recorded viewing sessions and a retention policy (owner, 2026-12-09: later); the basic statistics do not need it
- avatar (option C for future review), password changes and theme selection. The [2026-12-31 Appearance decision](SPRINT-9.md) requires a working setting before MVP but leaves the specific control and persistence model for review.
- learned or collaborative recommendation engines, and numeric "% match" scores
- a trending row, section or page computed from this site's own viewers (a handful of private viewers is no meaningful population, and it would expose other accounts' history); the owner confirmed this on 2026-12-08 and dropped a local popularity section ("Phổ biến trên Yuumé") from the Sprint 8 plan; provider trending charts are a different item, below
- sharing lists
- brand hubs, a franchise type of collection, and third-party brand logos used as decoration (attribution that a provider's terms require, such as TMDB's, stays)
- mobile app
- offline download
- subscription plans

Moved into scope (owner, 2026-11-24 to 2026-11-26):

- **series, seasons, OVAs and films** with episodes and an optional franchise ([ADR-013](../architecture/adr/ADR-013.md), #244)
- **rule-based recommendations without scores:** "Tương tự" (similar titles) on the title page, the next part of a franchise, and one Home row "Vì bạn đã xem X"; with no eligible seed there is no personal row and Home shows "Mới thêm" beside any other eligible row; reasons are shown as text (ADR-015, RC-1 backend delivered in #359, RC-2 API delivered in #368, title-page shelf and personal Home row delivered in #369)
- **collections:** editorial and smart collections built from the owner's own data, a Collections page and up to three pinned Home rows, one by default (ADR-021; the default comes from the owner's forwarded review of 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327))
- **studio and creator pages (conditional):** once enough titles carry that data
- **personal named lists:** conditional until the owner asked for them; superseded 2026-12-09 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)): they moved into scope as personal custom lists, below
- **worldwide trending:** first an admin-only list of trending titles missing from the library (provider charts, fetched on demand, nothing stored); then, for viewers (conditional), a Home row and a "Trending" tab and page with a "Trending thế giới" section of playable library titles beside a separate "Phim nổi bật" section of titles the admin features, never merged into one ranking; it ships after the provider terms allow it and a two-week pilot shows at least four playable matches on most days, hides whenever fewer than four playable titles remain, and the tab appears only while the worldwide section is enabled (ADR-014, planned; BACKLOG Issue MU.8, owner decision 2026-12-08)

Moved into scope (owner, 2026-12-07/08, #299):

- **one library ("Thư viện của tôi"):** the watchlist, history, ratings, Continue Watching and per-title tracking statuses on one set of data, with the watchlist as one view of the statuses; hiding a title from Continue Watching, deleting history, marking an episode watched and restarting a title, each distinct (hiding ≠ deleting history ≠ resetting progress); "Dự định xem" becomes "Đang xem" automatically on the first play, and "Hoàn thành" is never set automatically (ADR-022, frozen in #311; #130; BACKLOG Issues 8.21-8.24)
- **a "Đánh giá cao" (Top Rated) row** from this site's own ratings: superseded 2026-12-12 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)). The rating is a personal score, from 1.0 to 10.0 in steps of 0.1 since 2026-12-14, with no community score (2026-12-09), and Top Rated moved to the Metadata and Upload milestone, ranked by one verified external score (Metadata And Providers, above; BACKLOG Issues 8.25 and MU.10)
- **a "Mới cập nhật tập" row** of series with a newly playable episode: superseded 2026-12-09 ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)): "Mới thêm" and "Mới cập nhật tập" are one Home section with two tabs, keyed on the moment an episode first becomes truly playable (owner, 2026-12-12; ADR-015, Issue 8.26 delivered in #360 and #370, S5 activation pending in #371)
- **a Home hero** of admin-managed entries in the admin's order (ADR-021; BACKLOG Issue 8.27)

Moved into scope (owner, 2026-12-09 and 2026-12-12, [#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)):

- **personal custom lists ("Danh sách riêng"):** private, one title in several lists, never shared; at most 50 lists per viewer and 1,000 titles per list (the owner's forwarded review of 2026-12-12) (ADR-022, Issue 8.34 delivered in #342 and #354)
- **basic personal statistics** from the library and history, without measuring real viewing time (ADR-022, Issue 8.36 delivered in #340 and #352)

Allowed focus:

- profile
- watchlist
- watch history
- rating
- continue watching

## Admin And Operations

Out of scope:

- rich analytics dashboard
- storage billing dashboard
- multi-tenant admin
- complex user moderation
- admin user lock/unlock unless explicitly requested

Moved into scope (owner, 2026-11-25/26):

- **activation of encoded assets with Admin Preview:** a separate admin-only preview route, audited, `no-store`, writing no viewer progress or history ([ADR-013](../architecture/adr/ADR-013.md); ADR-019). [Preview phase split](../architecture/adr/ADR-019.md#preview-permission-and-release-sequencing) advances only read-only preview of current READY to Sprint 8. Activation and version management stay in Sprint 9.
- **release of source files (conditional):** originals are archived long-term on the owner's PC or NAS, not on the VM; a file on the VM is released only after activation, a verified SHA-256 of the off-VM archive copy, the current HLS package in a verified backup set and a passed R2 volume-restore drill (#136), with an explicit owner confirmation for the exact files released (ADR-016, frozen in #316)
- **backups:** a database dump, small files and one verified archive copy are mandatory; block-volume backups with rotation inside the free limit; restore tests; a disaster-recovery document; an admin download of one title's HLS package. No step may cost money or delete the source volume without the owner's consent (ADR-016, frozen in #316; #136)

Allowed focus:

- title, episode and metadata CRUD
- video upload
- encoding status
- failed-job retry

## Observability

Out of scope:

- Prometheus beyond the bounded instance used for the target-VM measurements (#232)
- Grafana
- Loki
- distributed tracing
- a general alerting system

Allowed focus:

- health endpoint
- basic logs
- Docker health checks if useful
- bounded internal metrics (#232)
- backup-failure email alerts and an admin banner (ADR-016, frozen in #316)

## Rule For Reconsidering Scope

A deferred item can be reconsidered only after:

1. upload -> transcode -> HLS playback is stable
2. local Docker Compose is working
3. core tests and docs are updated
4. the user explicitly asks to promote the item into scope

The items moved on 2026-11-25/26 met these conditions: Sprint 6 verified the media flow end to end, and the owner promoted each item explicitly (#258). The items moved on 2026-12-07/08 met them too: the owner approved each one explicitly (#299). The items moved in or out on 2026-12-09 and 2026-12-12 were decided explicitly by the owner too ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)).
