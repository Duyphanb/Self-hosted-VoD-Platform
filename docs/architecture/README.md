# Architecture Docs

Status: Frozen for MVP implementation

Use this folder for Phase 2 architecture and design.

## Document Map

Choose the contract sections relevant to the task; this list is not a required reading order. Use [the documentation index](../INDEX.md) for task-based routing.

1. `SYSTEM-ARCHITECTURE.md`
2. `ERD.md`
3. `API-CONTRACT.yaml`
4. `SEQUENCE-DIAGRAMS.md`
5. `INFRASTRUCTURE.md`
6. `SECURITY.md`
7. `OBSERVABILITY.md`
8. `adr/`

## ADR Index

| ADR | Decision |
|---|---|
| [ADR-001](adr/ADR-001.md) | Modular monolith plus worker |
| [ADR-002](adr/ADR-002.md) | Java 21 / Spring Boot 4.x / Maven |
| [ADR-003](adr/ADR-003.md) | PostgreSQL and Flyway |
| [ADR-004](adr/ADR-004.md) | MinIO-compatible storage / PGSTY Silo |
| [ADR-005](adr/ADR-005.md) | RabbitMQ encoding queue |
| [ADR-006](adr/ADR-006.md) | FFprobe / FFmpeg / HLS |
| [ADR-007](adr/ADR-007.md) | Body-based refresh tokens (superseded by ADR-012, Issue 6.9 shipped in #237) |
| [ADR-008](adr/ADR-008.md) | Case-insensitive email identity |
| [ADR-009](adr/ADR-009.md) | Catalog visibility, archive retention and slugs. Stable genre IDs delivered in [#396](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/396) for #288. Publication and private conversion delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). |
| [ADR-010](adr/ADR-010.md) | Upload transport, video asset lifecycle, encoding handoff and cleanup (Sprint 4-5 and the ADR-013 S2 rules delivered, pre-S5 READY finish delivered in #360, D29–D36 delivered in [#395](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/395), [S5 activation](../testing/SPRINT-9C.md) in #371). The S5 worker and retirement handoff delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). Optional RAW chapter probe delivered in [#398](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/398). |
| [ADR-011](adr/ADR-011.md) | Authenticated HLS playback, player behaviour and playback progress (Sprint 6 and the ADR-013 S2 rules delivered; D17 in #395 and S5 in #371; Redis removed by #234). Activation-aware playback and progress delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). |
| [ADR-012](adr/ADR-012.md) | Browser session: HttpOnly refresh cookie, in-memory access token, sessions and bounded revocation (Issue 6.9 delivered in #237, Issue 6.10 in #251) |
| [ADR-013](adr/ADR-013.md) | Content model: franchises, titles, episodes and asset activation (S1-S3 delivered in #272/#274/#287; P-B1 delivered in #356, pre-S5 P24a locks and cutover in #360, P20a Browse backend delivered in [#362](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/362), S4 series navigation and V19 delivered in [#365](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/365), S5 in #371). Catalog versions and private drafts delivered in [#396](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/396) for #288. Episode activation and publication delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). Per-attempt marker carry delivered in [#398](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/398). |
| [ADR-015](adr/ADR-015.md) | Search and discovery: normalizer, aliases, search tables, tiers, suggestions, similar titles, the personal Home row and the Home row order (SR-1/SR-2 delivered in #277/#279, SR-3 in #317 and [SR-4 seed and timings](../testing/SPRINT-7-SEED-TIMINGS.md) in #319; M3 Search backend delivered in [#363](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/363), RC-1 backend delivered in #359, P24a first availability delivered in #360 (V18, pre-S5), [RC-2 API](../testing/RECOMMENDATIONS.md) delivered in [#368](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/368), title shelf and personal Home row delivered in #369, P24b endpoint and two Home tabs delivered in #370, S5 activation in #371). Alias scope clarification delivered in [#396](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/396) for #288. First availability on activation and publication delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). |
| [ADR-016](adr/ADR-016.md) | Media pipeline foundations: the disk capacity ledger with upload admission before parsing and the encode's byte ceiling, the media sandbox interface, the two-stage probe and stream selection, and the post-encode stage with the HLS integrity decode (Sprint 8 part merged in #316 for #190, amended in #320 on 2026-12-13; encode ceiling and disk admission delivered in #339 and #346 for #190, sandbox and stream selection delivered in #355 and #357 for #302, post-encode stage delivered in [#374](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/374) for #303, P13 sandbox ICC processing delivered in [#375](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/375); Sprint 9 amendment planned). Bounded chapter discovery delivered in [#398](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/398). |
| [ADR-018](adr/ADR-018.md) | Player controls and Auto Next: control bar, [focus-scoped hotkeys](adr/ADR-018.md#d3-keyboard), shared menus, device preferences, fullscreen, picture-in-picture, theater mode, the kept native path, episode switches, Auto Next with its 3-second countdown and the "Bạn vẫn đang xem chứ?" prompt, and the Settings page's player part (frozen, merged in #313; amended in #328 for #327 and for #341 ([owner decisions of 2026-12-14](../design/mockups/phase-2/APPROVALS.md)); controls and preferences delivered in #353 for #249, native default, episode switching delivered in #365, Auto Next in #366, and player Settings and native countdown in #367). P18 delivered captioned picture-in-picture under D7 in [#385](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/385). [#387](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/387) updated PiP error handling. See the [D4 checks deferred until after Sprint 9](../testing/SPRINT-8-CLOSEOUT.md#vietsub-and-preview) for #247. Explicit navigation and manual EOF handling delivered in [#398](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/398). |
| [ADR-019](adr/ADR-019.md) | Vietnamese subtitles as a release requirement and Sprint 8 read-only Admin Preview (design delivered in [#380](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/380)). Sprint 8 delivered the P17 backend in [#384](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/384) and P18 frontend in [#385](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/385). [#387](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/387) updated review, Preview and PiP. [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) still requires the [D4 checks deferred until after Sprint 9](../testing/SPRINT-8-CLOSEOUT.md#vietsub-and-preview). S5 activation and expanded Preview ([#371](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/371)) use V36 and V37. The [9D checks](../testing/SPRINT-9D.md) cover the V38 editor (#377) before viewer controls (#378). Candidate Preview and Vietsub carry delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). Confirmed markers and chapters delivered in [#398](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/398). |
| [ADR-020](adr/ADR-020.md) | Protected title artwork, episode frames and original retention (design approved for #199, viewer serving delivered in #373 for #303, worker frames and WebP variants delivered in [#374](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/374), P13 admin upload and preview delivered in [#375](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/375) for #303, separate lane off) |
| [ADR-021](adr/ADR-021.md) | Editorial collections and Home hero (design delivered in [#380](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/380), [P26 implementation](../testing/EDITORIAL.md) for #306). P26 shipped in [#386](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/386). [#387](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/387) updated the Hero interval to 2.5 seconds. Smart rules remain outside P26 (9.17). Editorial no-op and draft rules delivered in [#396](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/396) for #288 |
| [ADR-022](adr/ADR-022.md) | Library and tracking: tracking statuses replacing the watchlist, history deletion, restart, mark watched or unwatched, hide from Continue Watching, personal ratings from 1.0 to 10.0 in steps of 0.1, personal statistics, personal custom lists and the progress generation (frozen, merged in #311; personal ratings and statistics amendment merged in #330 for #329; custom lists amendment merged in #332 for #331; decimal ratings amendment merged in #337 for #336; #300 backend delivered in #334 and #340). The #301 Library UI shipped in [#352](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/352). The #331 custom list backend shipped in [#342](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/342) and its UI in [#354](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/354). Timeline-aware progress generation checks delivered in [#397](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/397). |

## Purpose

- define the modular monolith plus worker architecture
- freeze the MVP domain model
- define the baseline API contract
- document key runtime flows
- document infrastructure, security, and observability decisions
- capture trade-offs in ADRs

## Boundary

Do not add implementation code here. Changes to frozen decisions require explicit authorization; a feature request alone is not authorization to redesign its contract. For an authorized architecture change, update the relevant ADR and affected docs in the same bounded task.
