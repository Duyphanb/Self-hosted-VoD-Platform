# Non-Functional Requirements

## Operating Assumption

The MVP targets a single Oracle Cloud Free Tier VPS, expected baseline: Ampere A1 ARM, 2 OCPU, 12 GB RAM, Ubuntu Linux, Docker Compose, Nginx, PostgreSQL, RabbitMQ, MinIO, backend, worker, and frontend.

## Requirements

| ID | Category | Requirement | Measure / Acceptance |
|---|---|---|---|
| NFR-001 | Deployability | The full stack must run through Docker Compose locally before VPS deployment. | A documented command starts all required containers and health checks pass. |
| NFR-002 | Resource fit | MVP runtime must fit on a 2 OCPU / 12 GB RAM VPS under demo load. | Baseline containers start with stable memory use and no repeated OOM restarts during smoke testing. |
| NFR-003 | Upload limits | Maximum upload size and allowed declared MIME types must be configurable. | `.env.example` exposes `MAX_UPLOAD_SIZE_MB` and an allowlist for MP4, MKV, WebM, and MOV; backend rejects files above the configured limit or outside the allowlist. MAX_UPLOAD_SIZE_MB defaults to 2048 MiB; equal file/request/upload-edge ceilings include multipart overhead, other edge routes 1 MiB. Signature family must match the allowlisted declaration. Issue 4.6/4.7 records a synthetic non-VPS 2 GB transport/storage rehearsal; #180 measures a genuine 2 GB upload on the target VPS (saving wait, temp peak, memory, disk and concurrent-upload headroom) before public deployment. |
| NFR-004 | Encoding stability | Worker concurrency and prefetch are 1 for MVP, with exactly one non-overlapping replica. | One encoding job is processed at a time. Conditional claim/finish, restricted processes with owner product caps and measured deadlines (ADR-010 D26/D28), startup orphan recovery and a long-job/second-queued-job test per ADR-010; increasing replica count requires a recovery decision. |
| NFR-005 | Playback readiness | A ready video must be playable in a modern desktop browser. | A smoke test plays generated HLS for at least 60 seconds without manual file access. |
| NFR-006 | Progress durability | Accepted playback progress must be durable and must not remain only in memory or in a cache. | Each accepted progress update is committed to PostgreSQL before the API responds (ADR-011 D9); a reload right after an update resumes from it. |
| NFR-007 | API security | Protected APIs must reject unauthenticated requests and enforce roles. | Auth and RBAC tests cover user-only, admin-only, and anonymous access. |
| NFR-008 | Secret handling | Secrets must not be committed. | `.env.example` uses placeholders; real secrets are supplied through environment variables. |
| NFR-009 | Data storage | Raw and processed media must be stored in object storage for MVP. | MinIO buckets store raw uploads and HLS artifacts; app containers do not rely on permanent local media files. |
| NFR-010 | Search quality | Search must use real database-backed title metadata, ignore Vietnamese diacritics (including đ/Đ) and match admin-managed aliases ([ADR-015](../architecture/adr/ADR-015.md), delivered in #277/#279). | Search tests seed real titles through the admin API and verify display-title and alias matches with and without diacritics, Japanese and romaji names, and description, genre, actor and director matches, with one result per visible title and no hidden title in items or counts (Issue 7.5 relevance fixture). |
| NFR-011 | Observability | Each runtime must expose enough diagnostics for demo operations. | Backend has health endpoint and structured logs; worker logs job lifecycle and failures. |
| NFR-012 | Documentation accuracy | Docs must match implemented behavior. | README, OpenAPI, Postman, and deployment docs are reviewed before each release milestone. |
| NFR-013 | Testability | Business rules must be covered by automated or documented manual tests. | Traceability file maps each MVP feature to planned test evidence before implementation. |
| NFR-014 | Portability | Local and VPS deployment must use the same service names where practical. | Compose env vars use stable service aliases: `postgres`, `rabbitmq`, `minio`, `backend`, `worker`, `frontend`, `nginx`. |
| NFR-015 | Error handling | API failures must be predictable and machine-readable. | Backend uses centralized ApiError responses; edge-generated API 413/502/503/504 preserves status and emits the same shape/requestId. Browsers may expose early body rejection as status 0; SPA checks inputs and reports an unknown upload result after ambiguous failures, without inferring acceptance from videoStatus or auto-resubmitting; deliberate re-upload is safe with in-flight 409 or extra storage after completion. |
| NFR-016 | Browser UX | User-facing async states must be explicit. | Frontend screens for major flows include loading, error, empty, and success states. |
| NFR-017 | Accessibility | The web UI targets WCAG 2.2 Level AA on guest, access, viewer and admin screens in the verified desktop browsers. | Each UI change provides the required evidence listed in [section 13 of the UI design brief](../design/UI-BRIEF.md#13-evidence-each-ui-pull-request-provides) for the changed screen states, including the token contrast test, the automated scan, keyboard, text resize and reflow and the applicable manual WCAG checks. A manual screen-reader pass is optional and not a gate (owner decision, 2026-12-09): at most once, before any public deployment. Only tested full pages and complete processes may be described as meeting the target. |

## MVP Performance Targets

These are demo-grade targets, not production SLA commitments.

| Area | Target |
|---|---|
| Login API | Responds within 1 second under local demo conditions. |
| Movie list API | Responds within 1 second for up to 500 seeded movies, except the first request after a backend start (below). |
| Search API | Responds within 1 second for up to 500 seeded movies using PostgreSQL FTS, except the first request after a backend start (below). |
| First list or search request after a backend start | The first catalogue list or search request through Nginx after aggregate health reports UP, on the 500-title fixture, responds within 1.5 seconds at p95 under the backend limits in `deploy/docker-compose.prod.yml`, with PostgreSQL and the OS caches warm, measured over at least 30 restarts per endpoint. This bound replaces the 1-second targets above for that one request only (owner decision 2026-12-14, [#321](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/321)). It is re-measured on the A1 VM with [#124](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/124); a miss there reopens the class-data-sharing option piloted in #321. |
| Playback progress save | Client sends updates every 5 to 10 seconds (10 seconds in ADR-011 D13); backend accepts without visible playback interruption. |
| Encoding | Completion time depends on source size and VPS resources; correctness is prioritized over speed. |
| Recovery | Unpublished QUEUED is recovered by backend relay without an age timeout; worker deadlines/startup fail interrupted PROCESSING as safe FAILED. Before Sprint 9 re-upload; afterwards admin retries only newest FAILED. |

## Documentation Requirements

- Requirement IDs must be stable after implementation begins.
- Architecture docs must not contradict these NFRs.
- Any NFR change must update `TRACEABILITY.md` and the relevant implementation plan.
