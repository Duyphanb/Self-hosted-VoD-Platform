# Project Plan

## Delivery Model

This project is delivered in small, reviewable batches. Phase 1 defines requirements only. Architecture and implementation are intentionally deferred to later phases.

## Phase Plan

| Phase | Focus | Required Outputs | Exit Criteria |
|---|---|---|---|
| Phase 0 | Project harness and AI infrastructure | Repo skeleton, `AGENTS.md`, environment baseline, prompt notes | Repo structure is stable and Codex rules are clear |
| Phase 1 | Requirements and planning | Requirement documents under `docs/requirements/` | MVP scope, stories, NFRs, risks, glossary, and traceability are defined |
| Phase 2 | Architecture and design | System architecture, ERD, API contract, sequences, infrastructure, security, observability, ADRs | Architecture is reviewed before implementation |
| Phase 3 | Feature development | Backend, frontend, worker, tests, docs updates | MVP features implemented and tested |
| Phase 4 | Testing and hardening | Postman, Newman plan, manual E2E checklist, known limitations | End-to-end flow is stable |
| Phase 5 | Deployment and operations | Production compose, Nginx, deployment docs, backup/restore, rollback, runbook | VPS demo is healthy over HTTPS |
| Phase 6 | Portfolio finalization | Polished README, demo video, architecture image, CV-aligned claims | Project is interview-ready |

## MVP Sprint Plan

See `BACKLOG.md` for detailed sprint backlog with issues, acceptance criteria, dependencies, and definition of done per sprint.

| Sprint | Goal | Deliverables |
|---|---|---|
| 1 | Foundation | Maven multi-module structure, frontend scaffold, worker scaffold, Compose baseline, health endpoint, Flyway V1 |
| 2 | Auth | Register, login, logout, JWT, RBAC, route guards |
| 3 | Movie CRUD | Movie domain model, metadata APIs, admin UI, pagination |
| 4 | Upload | Validation, raw upload to MinIO, video asset status, RabbitMQ publish |
| 5 | Worker | Queue consumer, FFprobe, FFmpeg HLS, status transitions, failure handling baseline |
| 6 | Streaming | Playback API, HLS delivery, player integration, progress save/resume |
| 7 | Content model and search | Titles and episodes with optional franchises (ADR-013), search on titles with accent folding and aliases (ADR-015), UI overhaul phase 1 |
| 8 | Library, player core and viewer UI | One library ("Thư viện của tôi") with tracking statuses, history management and a personal rating from 1.0 to 10.0 per title, history per episode, custom lists and basic statistics; a Settings page with the profile; own player controls with shortcut help, speed, picture-in-picture, theater mode and Auto Next (3-second countdown), always-on Vietsub with authorized preview and release review; viewer pages with advanced Browse filters, series pages with franchise orders and part roles, bulk episode creation; discovery rows (similar titles, personal row), the "Mới thêm" and "Mới cập nhật tập" tabs, editorial collections and the Home hero; protected images with variants and the admin image upload; media, image, player, library and collection designs with disk admission and the media sandbox |
| 9 | [9A-9K](SPRINT-9.md) | Viewer and Studio, upload and queue, versioned Preview and activation, V1 playback, markers, subtitles, seek thumbnails (10.10), discovery, private lists, recovery, artwork and measured experiments including 10.11 |
| 9E-9G | Metadata and Upload (conditional) | Retain MU IDs. After ADR-014 and per-use rights, build the shared comparison flow and prioritize AniList before TMDB TV. Trending and external scores have separate gates. MU.6 and MU.7 stay withdrawn |
| 10 | Polish | Error handling, docs, Swagger/OpenAPI, Postman, VPS preparation, Media Session |
| Pre-production gate | Target-VM evidence | Measure encode, upload and mixed load. Qualify 1080p, source-file release and the image lane separately. Keep one-shot uploads at 2048 MiB and the decimal 2 GB test (#180). The 8 GiB target needs a new Owner decision on the mechanism and qualification (#379). Verify backups and HTTPS. |

## Implementation Principles

- Build local end-to-end before deployment polish.
- Keep one active video encode (worker concurrency and prefetch 1, one non-overlapping replica); a separately budgeted admin-image job runs beside it only after its measured gate ([ADR-020](../architecture/adr/ADR-020.md)).
- Freeze ERD and API contract before broad feature implementation.
- Add tests with behavior changes.
- Update docs when behavior, configuration, or contracts change.
- Promote an optional feature only by an explicit owner decision recorded in `OUT_OF_SCOPE.md`; the media path became stable with Sprint 6. Conditional items wait for their measured trigger, never for an "after MVP" label.

## Milestone Gates

### Gate 1 - Requirements Ready

- `VISION.md` describes product direction.
- `USERSTORIES.md` covers major MVP features with acceptance criteria.
- `NFR.md` defines measurable constraints.
- `OUT_OF_SCOPE.md` prevents scope creep.
- `TRACEABILITY.md` maps features to planned evidence.
- `DOMAINGLOSSARY.md` stabilizes shared vocabulary.
- `RISKREGISTER.md` lists execution risks and mitigations.

### Gate 2 - Architecture Ready

- ERD reviewed.
- OpenAPI baseline reviewed.
- Upload, encoding, playback, and progress flows documented.
- Security boundaries documented.
- Deployment topology documented.

### Gate 3 - Local MVP Ready

- Admin upload works.
- Worker produces HLS.
- User playback works.
- Progress/resume works.
- Search and user library features use real data.
- Local Compose stack is documented and repeatable.

### Gate 4 - Demo Ready

- VPS deployment works over HTTPS.
- README and docs match reality.
- Smoke tests and known limitations are documented.
- CV claims are limited to working functionality.

## GitHub Task Workflow

- Each task maps to a GitHub Issue created before its branch, labeled with one `type:`, one `priority:`, and at least one `area:` label, and assigned to the sprint milestone or `Pre-production gate`.
- Branches are named `{type}/{issue-number}-{short-desc}` with the types listed in `AGENTS.md`.
- Commit messages and pull request titles use conventional commits; pull requests follow `.github/pull_request_template.md`.
- Branches are refreshed with GitHub's Update branch, not manual sync commits.
- If a pull request fully completes an issue, its body includes a closing keyword such as `Closes #5`; if it only contributes, it references the issue without closing it.
- `main` accepts squash merges only, after required checks pass, an independent review is posted on the pull request (for AI-authored changes, by a different agent and model; see `AGENTS.md`), and the owner reads the diff.
- Before an issue closes, its acceptance criteria are ticked or a closeout comment links the evidence.
- A sprint is complete when its milestone has no open issues and its Definition of Done evidence is recorded.

## Current Next Step

Phase 3 - Feature Development is active.

- This is a personal, open-ended project with no external deadline. Sprints run in `BACKLOG.md` order with the full MVP scope, and progress is measured by each sprint's Definition of Done, not by issue counts.

- [Sprint 8](../testing/SPRINT-8-CLOSEOUT.md) closed at [v0.8.0](https://github.com/Duyphanb/Self-hosted-VoD-Platform/releases/tag/v0.8.0).
  The owner accepted the layout approval timing exception for Sprint 8 only. The manual parts of items 12, 14, 20
  and 26 are due after Sprint 9. The [Owner plan of 2026-12-31](SPRINT-9.md) orders UX review by journey
  and implementation by dependency. Prepare backup safety, ADR-016 and telemetry early. Defer multi-audio
  without weakening the V2, R2 or 1080p gates. Require working Appearance settings before MVP.
  Avatar C remains future work and Follow stays deferred until after MVP.
- The [Sprint 6](../testing/SPRINT-6-CLOSEOUT.md) and [Sprint 7](../testing/SPRINT-7-CLOSEOUT.md) records describe
  coverage at each tag. The follow-ups added the Sprint 6 Postman collection (#254), the Sprint 7 collection and
  the missing admin read tests (#325). The [cold-start measurements](../testing/CATALOG-COLD-START.md) and the
  [separate first-request target](NFR.md#mvp-performance-targets) closed #321. Target-host checks remain with
  #124, #180 and #233 before public deployment.

### Delivery and decision history

- Sprints 1–3 delivered the foundation, [authentication](../testing/SPRINT-2-CLOSEOUT.md) and the
  [movie catalogue](../testing/SPRINT-3-CLOSEOUT.md). Independent checks on merged `main` verified Sprint 2.
  The fresh-machine storage limitation in #14 was separate from the verified authentication and catalogue prerequisites.
- [Sprint 4](../testing/SPRINT-4-CLOSEOUT.md) delivered upload and closed #167 and #118.
  The non-blocking issues #119, #121, #103 and #117 moved to Sprint 5 at that point.
- [Sprint 5](../testing/SPRINT-5-CLOSEOUT.md) delivered the worker and closed #103 and #117. On 2026-11-13
  the owner moved #124 and #190 to the Pre-production gate, #104 to Sprint 6, and #121, #199 and #200
  beyond Sprint 6. Sprint 6 closed #125 and moved #127 to the Pre-production gate and #239, #254 and #255 to Sprint 7.
- On 2026-11-25/26 the owner decided the scope and order of the remaining work ([#258](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/258)): Sprint 7 - Content Model and Search, Sprint 8 - Library, Player Core and Viewer UI, Sprint 9 - Admin Operations and Media, then the Metadata and Upload milestone with Sprint 10 - Polish, and the Pre-production gate for target-VM evidence. Each design lands as an ADR pull request before its implementation; GitHub issues are created at each sprint start. #199 moved to Sprint 8, after the media design it depends on.
- On 2026-12-07/08 the owner expanded Sprint 8 ([#299](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/299)): one library with tracking statuses, Auto Next on by default, speed, picture-in-picture and theater mode, the subtitle text style, the Top Rated and new-episodes rows, the Home hero, image variants and the admin image upload (moved from Sprint 9). The Trending tab and page ship with worldwide trending in the Metadata and Upload milestone, and no ranking is computed from this site's own viewers. ADR-017 moved to the start of that milestone (later withdrawn along with MU.6 and MU.7 under #379), and the A1 measurement of #190 became a row of #137. The Sprint 8 issues are #299-#307 with #130, #131, #190, #199, #247 and #249; their designs (ADR-016, ADR-018 to ADR-022 and amendments of ADR-013 and ADR-015) are written while Sprint 7 finishes, and each Sprint 8 implementation starts only after its design merges. The owner also decided on 2026-12-08 that these Sprint 8 design pull requests come before the edge pull request for #57 and #127 (Pre-production gate), which blocks no local work.
- On 2026-12-09 and 2026-12-12 the owner changed Sprint 8 again ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)): the rating became a personal score from 1 to 10 with no community score (a decimal from 1.0 to 10.0 in steps of 0.1 from 2026-12-14), so the Top Rated row moved to the Metadata and Upload milestone, ranked by one verified external score; the Auto Next countdown lasts 3 seconds; "Mới thêm" and "Mới cập nhật tập" became one Home section with two tabs, counted from the moment a title or episode first becomes playable; and custom lists, basic statistics, advanced Browse filters, bulk episode creation, franchise orders and part roles, and a Settings page joined the sprint (BACKLOG Issues 8.34 and 8.36-8.40). Web Push, Discord, Telegram, Social Feed, Friends and Reviews were removed, and avatar, password change and theme deferred. On 2026-12-12 the owner approved the Sprint 8 plan built on these decisions with conditions; the owner's independent review of that plan, forwarded the same day, settled the remaining product details recorded in `BACKLOG.md`. The owner approves the mockups of each screen, in two batches, before that screen's code.
- The [owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md) defers Follow and in-app notifications until after the MVP ([Issue 8.35](BACKLOG.md#issue-835-follow-and-in-app-notifications)). Home keeps the first-playable event ([Issue 8.26](BACKLOG.md#issue-826-new-titles-and-new-episodes-tabs), #305). The control bar includes shortcut help in Issue 8.8.

### Selecting the next work

- Resolve open P0/P1 security or repository-governance gates that explicitly block the selected feature batch before starting that batch.
- Pre-production support, architecture, and deployment gates may remain tracked while feature development continues on the approved baseline, but must be resolved before public deployment. Priority alone does not make an issue a feature-development blocker.
- Select the next dependency-safe implementation issue from `BACKLOG.md`.
- GitHub Issues and pull requests are the operational source for the currently active batch.

## Metadata and Upload · 2026-12-17 scope note

[Detail refinement](../design/OWNER-UI-REFINEMENT-2026-12-17.md) uses existing data in S4. Extended credits
and tabs remain deferred until after #246. Provider year and season ranks and filtered Browse links are research
for MU.9/MU.10 pending ADR-014, without a delivery date or a new milestone.
