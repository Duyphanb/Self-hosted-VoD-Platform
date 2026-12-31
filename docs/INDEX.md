# Documentation Index

Use this map when the task needs context. Select relevant sections and follow dependencies as needed; phase labels describe project organization, not reading restrictions. There is no mandatory document stack for every edit.

## Source of truth

Frozen requirements and architecture govern implementation. Planning/status documents describe intended work, not proof of completion. `docs/reports/` contains archival plans and may use obsolete names.

| Task or decision | Relevant source |
|---|---|
| MVP scope and exclusions | [VISION.md](requirements/VISION.md), [OUT_OF_SCOPE.md](requirements/OUT_OF_SCOPE.md) |
| Acceptance criteria, constraints, terminology | [USERSTORIES.md](requirements/USERSTORIES.md), [NFR.md](requirements/NFR.md), [DOMAINGLOSSARY.md](requirements/DOMAINGLOSSARY.md) |
| Backlog issue, dependencies, planned next step | Specific issue in [BACKLOG.md](requirements/BACKLOG.md), [PROJECTPLAN.md](requirements/PROJECTPLAN.md); verify status against current code/GitHub when relevant |
| Requirement coverage and risks | [TRACEABILITY.md](requirements/TRACEABILITY.md), [RISKREGISTER.md](requirements/RISKREGISTER.md) |
| Runtime/module boundaries | [SYSTEM-ARCHITECTURE.md](architecture/SYSTEM-ARCHITECTURE.md), relevant [ADR](architecture/adr/) |
| Tables, fields, constraints, migrations | [ERD.md](architecture/ERD.md); use frozen names such as `people`, `title_credits`, `episodes` |
| HTTP methods, paths, payloads, status codes | [API-CONTRACT.yaml](architecture/API-CONTRACT.yaml), affected flow in [SEQUENCE-DIAGRAMS.md](architecture/SEQUENCE-DIAGRAMS.md) |
| Authentication, authorization, uploads, HLS access | [SECURITY.md](architecture/SECURITY.md) and the affected API/sequence. [ADR-012](architecture/adr/ADR-012.md) covers browser sessions, refresh cookies and revocation. |
| Upload transport, asset/current rules, encoding handoff and media cleanup | [ADR-010](architecture/adr/ADR-010.md), [ADR index](architecture/README.md#adr-index); Sprint 4-5 and the per-episode rules of ADR-013 S2 delivered. D29–D36 delivered in [#395](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/395) ([verification](testing/SPRINT-9B.md)). S5 activation and the VPS measurements (#124, #180) planned |
| Disk capacity ledger and upload admission, the encode's byte ceiling, media sandbox, two-stage probe and stream selection, post-encode stage, HLS integrity decode | [ADR-016](architecture/adr/ADR-016.md); merged in #316 for #190 (Sprint 8 part), amended in #320 on 2026-12-13, encode ceiling and disk admission delivered in #339 and #346 for #190, sandbox and stream selection delivered in #355 and #357 for #302, post-encode stage delivered in [#374](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/374) for #303, P13 sandbox ICC processing delivered in [#375](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/375); the [Sprint 9 plan](requirements/SPRINT-9.md) keeps backup, source management and remux in the early amendment and defers multi-audio |
| HLS proxy responses, player rules (hls.js, token refresh, errors, start position), playback progress, completion and continue watching | [ADR-011](architecture/adr/ADR-011.md); Sprint 6 and the per-episode rules of ADR-013 S2 delivered; D17 and S5 planned |
| Player control bar, [focus-scoped hotkeys](architecture/adr/ADR-018.md#d3-keyboard), menus, device preferences and the Settings page's player part, fullscreen, picture-in-picture, theater mode, episode switches and Auto Next | [ADR-018](architecture/adr/ADR-018.md); frozen (merged in #313), amended in #328 (#327) and for #341 ([owner decisions of 2026-12-14](design/mockups/phase-2/APPROVALS.md)); controls and preferences delivered in #353 (#249, native default), [manual episode switches](testing/SERIES.md) and [Auto Next](testing/SERIES.md#auto-next-828) implemented for #304. [Settings (#131)](testing/SERIES.md#settings-840) and native countdown under D8 shipped in #367. P18 delivered captioned picture-in-picture under D7 in [#385](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/385). [#387](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/387) updated PiP error handling. See the [D4 checks deferred until after Sprint 9](testing/SPRINT-8-CLOSEOUT.md#vietsub-and-preview) for #247. |
| Title, episode and franchise visibility, archive retention, catalog slugs and matching | [SECURITY.md](architecture/SECURITY.md#title-and-episode-visibility), [ADR-009](architecture/adr/ADR-009.md) |
| Content model (franchises, titles, episodes), Browse filters, expected episode count, part roles and ordering, bulk creation, asset activation and Admin Preview | [ADR-013](architecture/adr/ADR-013.md); S1-S3 and P-B1 delivered. [P20a Browse backend](testing/BROWSE.md) delivered in [#362](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/362). [M3 Search backend](testing/BROWSE.md#m3-search-backend) delivered in [#363](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/363) for #304. P20b delivered in #364. [S4 series navigation and V19](testing/SERIES.md) delivered in [#365](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/365) for #304. S5 planned |
| Accepted designs delivered in [#380](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/380). Sprint 8 delivered the P17 backend in [#384](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/384) and P18 frontend in [#385](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/385). [#387](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/387) updated review, Preview and PiP. [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) still requires the [D4 checks deferred until after Sprint 9](testing/SPRINT-8-CLOSEOUT.md#vietsub-and-preview). S5 activation and expanded Preview ([#371](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/371)), then the marker editor ([#377](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/377)) and viewer controls ([#378](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/378)) remain planned. P26 shipped in [#386](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/386). [#387](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/387) updated the Hero interval to 2.5 seconds. See [P26 implementation and tests](testing/EDITORIAL.md). Smart rules remain outside P26 (9.17). | [Vietnamese subtitle release review and read-only Admin Preview](architecture/adr/ADR-019.md) (#247), [local timing and ASS trials](testing/VIETSUB-LAB.md) and [editorial collections and Home hero](architecture/adr/ADR-021.md) (#306) |
| Protected artwork, frame selection, upload, source retention and image budgets | [ADR-020](architecture/adr/ADR-020.md), design approved for #199. Viewer serving delivered in #373 for #303. Worker frames and WebP variants delivered in [#374](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/374). P13 admin upload and preview delivered in [#375](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/375) for #303 with the separate lane off |
| Library and tracking: tracking statuses (the watchlist), history list and deletion, restart, mark watched or unwatched, hide from Continue Watching, personal ratings from 1.0 to 10.0 in steps of 0.1, personal statistics and personal custom lists | [ADR-022](architecture/adr/ADR-022.md); frozen (merged in #311), personal ratings and statistics amendment merged in #330 for #329, custom lists amendment merged in #332 for #331, decimal ratings amendment merged in #337 for #336, #300 backend delivered in #334 and #340. The #301 Library UI shipped in [#352](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/352). The #331 custom list backend shipped in [#342](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/342) and its UI in [#354](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/354). |
| Search, aliases, suggestions, similar titles, recommendations and the Home row order | [ADR-015](architecture/adr/ADR-015.md); SR-1 through SR-4 delivered, including [seed and timings](testing/SPRINT-7-SEED-TIMINGS.md); M3 Search backend delivered in [#363](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/363). RC-1 backend delivered in [#359](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/359) for #305. P24a delivered in [#360](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/360) with V18 for publication and pre-S5 READY ([rehearsal](testing/FIRST-AVAILABILITY.md)). [RC-2 API](testing/RECOMMENDATIONS.md) delivered in [#368](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/368) for #305. The title shelf and personal Home row shipped in #369. The P24b read and two Home tabs shipped in #370. S5 activation remains pending |
| Compose, network exposure, storage, environment configuration | [INFRASTRUCTURE.md](architecture/INFRASTRUCTURE.md); private buckets are `vod-raw`, `vod-hls`, `vod-thumbnails` |
| Logs, health, metrics | [OBSERVABILITY.md](architecture/OBSERVABILITY.md) |

## Implementation and verification

- [Implementation conventions](../Codex_Usage_Notes.md#implementation-conventions): backend, frontend, and worker rules; read the applicable section when changing code.
- Current code and tests live in `backend/`, `frontend/`, `worker/`, and `deploy/`. Inspect the paths needed to understand and verify the change.
- [README.md](../README.md): local stack commands and runtime limitations. Check destinations and data persistence before running commands that mutate state.
- [CI workflow](../.github/workflows/ci.yml), module POMs, and [frontend scripts](../frontend/package.json): current build/lint/test commands. Select relevant checks rather than treating the entire CI workflow as a per-edit checklist.
- [Testing docs](testing/README.md): test evidence and hardening guides. [Dependency security](testing/DEPENDENCY-SECURITY.md) covers dependency scans.
- [Deployment docs](deployment/README.md): deployment and production preflight guidance. Reading a runbook does not authorize production operations.

## Yuumé research and planning

[Decision points after Sprint 8](reports/FUTURE-IMPROVEMENTS.md) connect the [open-source survey](reports/OPEN-SOURCE-RESEARCH.md), [subtitle preparation and timing experiments](testing/AI-VIETSUB-BENCHMARK.md), [video quality comparison](testing/VIDEO-QUALITY-BENCHMARK.md) and [Vietsub workflow prototype](design/mockups/vietsub/README.md). These records preserve evidence and proposals. The frozen contracts and issue acceptance criteria govern delivery.

## Optional Codex guidance

- [Ghi chú review kỹ thuật](reports/ENGINEERING-REVIEW-NOTES.md): đọc khi chọn ưu tiên hardening, thiết kế upload/worker/playback hoặc cân nhắc sau MVP. Tổng hợp trao đổi của người dùng; các đề xuất chưa thay thế frozen contracts hay trạng thái GitHub hiện tại.
- [Batch prompt](ai-prompts/BATCH-RUNNER.md): specify a bounded outcome and completion evidence when preparing a task.
- [Sprint guide](ai-prompts/SPRINT-EXECUTION-GUIDE.md): backlog dependencies and issue acceptance checks when implementing a sprint issue.
- [Instruction maintenance](../Codex_Usage_Notes.md#instruction-maintenance): where guidance belongs and when a skill is justified.

Repository-wide boundaries and completion criteria live in [AGENTS.md](../AGENTS.md). These optional guides add context without imposing another reading sequence or overriding frozen contracts.

## Viewer design decisions

[Owner UI refinement, 2026-12-17](design/OWNER-UI-REFINEMENT-2026-12-17.md) records the M4-B, M5 and M7 A2
decisions and separates S4 from UX-3, extended credits and provider ranking research.

[Sprint 9 schedule](requirements/SPRINT-9.md) maps 9A-9K, the retained work IDs, deferrals and technical gates.
[Yuumé Sprint 9A](design/SPRINT-9A.md) maps the Viewer, Studio and account designs to existing contracts.
