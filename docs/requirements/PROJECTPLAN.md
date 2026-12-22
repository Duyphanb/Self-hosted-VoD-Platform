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
| 9 | Admin operations and media | Encoding dashboard and retry per episode, activation with Admin Preview, markers, multi-audio, backup receipts and source-file tracking, the frame crop tool, smart collections |
| Metadata and Upload | Metadata and upload | TMDB and AniList import with review, admin trending list, worldwide trending for viewers once its gate passes, one external reference score and a Top Rated row ranked by it once their gate passes |
| 10 | Polish | Error handling, docs, Swagger/OpenAPI, Postman, VPS preparation, player polish (Media Session, seek thumbnails) |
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

- Sprint 1 - Foundation, Sprint 2 - Auth and Sprint 3 - Movie CRUD are complete; Sprint 3 is verified in the [Sprint 3 closeout](../testing/SPRINT-3-CLOSEOUT.md). Sprint 4 - Upload has its Definition of Done verified in the [Sprint 4 closeout](../testing/SPRINT-4-CLOSEOUT.md); #167 and #118 were finished in Sprint 4 and the other non-blocking issues (#119, #121, #103, #117) moved to Sprint 5, so the milestone has no open issues left and the sprint is complete. Sprint 5 - Worker has its Definition of Done verified in the [Sprint 5 closeout](../testing/SPRINT-5-CLOSEOUT.md); #103 and #117 close with it, the A1 measurement (#124) and #190 move to the Pre-production gate, #104 moves to Sprint 6, and #121, #199 and #200 follow Sprint 6 (owner decision, 2026-11-13). Sprint 6 - Streaming has its Definition of Done verified in the [Sprint 6 closeout](../testing/SPRINT-6-CLOSEOUT.md) except the Postman item (#254); #125 closes with it, #127 moves to the Pre-production gate, and #239 (the code health audit after `v0.6.0`), #254 and #255 are in Sprint 7. Sprint 7 - Content Model and Search has its Definition of Done verified in the [Sprint 7 closeout](../testing/SPRINT-7-CLOSEOUT.md), except the Postman part of its last item; every issue in its milestone is closed. The first-request latency after a backend start (#321) is in the Pre-production gate. Sprint 8 is in design. The genuine VPS measurements are tracked in #124, #180 and #233 before public deployment.
- Sprint 2 acceptance criteria and DoD were independently verified on merged `main`; see [closeout evidence](../testing/SPRINT-2-CLOSEOUT.md). The fresh-machine full-stack MinIO limitation in Issue #14 remains separate from the verified Auth/catalog prerequisites.
- On 2026-11-25/26 the owner decided the scope and order of the remaining work ([#258](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/258)): Sprint 7 - Content Model and Search, Sprint 8 - Library, Player Core and Viewer UI, Sprint 9 - Admin Operations and Media, then the Metadata and Upload milestone with Sprint 10 - Polish, and the Pre-production gate for target-VM evidence. Each design lands as an ADR pull request before its implementation; GitHub issues are created at each sprint start. #199 moved to Sprint 8, after the media design it depends on.
- On 2026-12-07/08 the owner expanded Sprint 8 ([#299](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/299)): one library with tracking statuses, Auto Next on by default, speed, picture-in-picture and theater mode, the subtitle text style, the Top Rated and new-episodes rows, the Home hero, image variants and the admin image upload (moved from Sprint 9). The Trending tab and page ship with worldwide trending in the Metadata and Upload milestone, and no ranking is computed from this site's own viewers. ADR-017 moved to the start of that milestone (later withdrawn along with MU.6 and MU.7 under #379), and the A1 measurement of #190 became a row of #137. The Sprint 8 issues are #299-#307 with #130, #131, #190, #199, #247 and #249; their designs (ADR-016, ADR-018 to ADR-022 and amendments of ADR-013 and ADR-015) are written while Sprint 7 finishes, and each Sprint 8 implementation starts only after its design merges. The owner also decided on 2026-12-08 that these Sprint 8 design pull requests come before the edge pull request for #57 and #127 (Pre-production gate), which blocks no local work.
- On 2026-12-09 and 2026-12-12 the owner changed Sprint 8 again ([#327](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/327)): the rating became a personal score from 1 to 10 with no community score (a decimal from 1.0 to 10.0 in steps of 0.1 from 2026-12-14), so the Top Rated row moved to the Metadata and Upload milestone, ranked by one verified external score; the Auto Next countdown lasts 3 seconds; "Mới thêm" and "Mới cập nhật tập" became one Home section with two tabs, counted from the moment a title or episode first becomes playable; and custom lists, basic statistics, advanced Browse filters, bulk episode creation, franchise orders and part roles, and a Settings page joined the sprint (BACKLOG Issues 8.34 and 8.36-8.40). Web Push, Discord, Telegram, Social Feed, Friends and Reviews were removed, and avatar, password change and theme deferred. On 2026-12-12 the owner approved the Sprint 8 plan built on these decisions with conditions; the owner's independent review of that plan, forwarded the same day, settled the remaining product details recorded in `BACKLOG.md`. The owner approves the mockups of each screen, in two batches, before that screen's code.
- The [owner decision of 2026-12-14](../design/mockups/phase-2/APPROVALS.md) defers Follow and in-app notifications until after the MVP ([Issue 8.35](BACKLOG.md#issue-835-follow-and-in-app-notifications)). Home keeps the first-playable event ([Issue 8.26](BACKLOG.md#issue-826-new-titles-and-new-episodes-tabs), #305). The control bar includes shortcut help in Issue 8.8.
- Resolve open P0/P1 security or repository-governance gates that explicitly block the selected feature batch before starting that batch.
- Pre-production support, architecture, and deployment gates may remain tracked while feature development continues on the approved baseline, but must be resolved before public deployment. Priority alone does not make an issue a feature-development blocker.
- Select the next dependency-safe implementation issue from `BACKLOG.md`.
- GitHub Issues and pull requests are the operational source for the currently active batch.

## Metadata and Upload · 2026-12-17 scope note

[Detail refinement](../design/OWNER-UI-REFINEMENT-2026-12-17.md) uses existing data in S4. Extended credits
and tabs remain deferred until after #246. Provider year and season ranks and filtered Browse links are research
for MU.9/MU.10 pending ADR-014, without a delivery date or a new milestone.
