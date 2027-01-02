# Sprint 9 delivery plan

Owner decision of 2026-12-31. This schedule updates the [backlog](BACKLOG.md) and
[project plan](PROJECTPLAN.md). It records scope, dependencies and evidence due. Only the
implementation, review and test record for a specific SHA can establish delivery. Existing ADRs,
source rights, security rules and release gates still apply. A pending amendment must be accepted
before the work it governs.

## Two orders of work

Review the user journey from the shared interface through catalog creation, upload, queue,
version review, publication, playback, discovery and return visits. Review operating procedures
and failure paths alongside the screens. Follow the dependency order below. Close 9A before
implementing 9B. Prepare recovery, PR29 and PR30 early, even though their group is 9I.
Rehearse restore and rollback before the first risky
data change, including any in 9B. Verify backups again after each format change.

PR01 through PR37 are planning IDs. The table retains all 60 work IDs. PR01 and PR02 merged together in
[#393](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/393). The Owner combined PR03–06 (B01–B08)
in [#395](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/395) for [#394](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/394), including
[#168](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/168). The four sections keep their own
criteria. P1–5 cover create and manage alongside PR06, P6–10 cover pairing and uploads, P11–17 cover Queue
and manual retry. B09 stays in PR09. The estimate with PR13 and PR14 deferred falls from 34 to **31** including
#393 and conditional Follow, or 30 after #393 and 29 if Follow stays deferred. These counts are estimates.

**PLAN-08B through PLAN-12B.** Review may overlap the preceding implementation with a code and ADR checkpoint.
Each implementation still needs its own authorization and prerequisites. Review Appearance after 9G–9H,
preferably before 9K, with completion required before MVP. Split PR20 only if one provider blocks independent
progress. Preserve deferred work as deferred. Require evidence per pull request, per group and again at 9K.

| Group | Plan ID | Work IDs | Effective order and scope |
| --- | --- | --- | --- |
| 9A | PR01 | A01 A04 | Shared shell, Studio and 22 Account in #393. Keep 07 redirecting from `/admin` to 08 at `/admin/titles`. Search only the current page of 20. No dashboard. |
| 9A | PR02 | A02 A03 | Reuse PR01 for 02 Home, 03 Browse/Search, 04 Detail and 06 Library. Check 05 Player shell consistency, controls, focus and return path. See the [9A decisions](../design/SPRINT-9A.md). |
| 9B | PR03 | B01 B02 | After 9A, settle job and attempt states, list and retry (#168). See the pre-S5 rules below. |
| 9B | PR04 | B04 B05 | Apply the approved [ADR-010 D29–D36](../architecture/adr/ADR-010.md#sprint-9b-amendment-for-394-d29d36) to dispatch, pause, cancellation and recovery. |
| 9B | PR05 | B03 B06 | Queue controls follow PR03 and PR04. Test stale views and conflicts across two tabs. |
| 9B | PR06 | B07 B08 | Batch pairing after PR05. Review exceptions by ID and send one file at a time. |
| 9C | PR07 | C01 | S5 migration and Preview after PR03 and a recovery rehearsal. |
| 9C | PR08 | C02 | After PR07 verify SAME, NEW, stale progress and A → B → A on retained eligible versions. |
| 9C | PR09 | C03 B09 | After PR06–08 activate and publish eligible rows only. Keep PR07–09 compatible as one release boundary. |
| 9C | PR10 | C04 C05 | [Catalog versions and draft recovery](../testing/README.md#catalog-edit-versions-288) after PR01 and #200, before metadata writes. |
| 9D | PR11 | D01 D03 | Editor and chapter candidates after PR09 and the PR29 amendment. |
| 9D | PR12 | D02 D04 | Viewer markers after PR08 and PR11. Check boundaries, pause and credits after the ending. |
| 9D | PR13 | D05 D06 | Deferred. V2 readers, track choice and preference still require PR07, PR08, PR29 and the V2 design. |
| 9D | PR14 | D07 | Deferred. V2 writer still requires PR09, PR13 and the viewer gate. |
| 9D | PR15 | D08 D09 | After PR09, PR11, PR12 and PR29 keep embedded text candidates (9.11) and subtitle failure handling (9.10). |
| 9D | PR16 | D10 | Move 10.10 here after PR07 and PR29. Verify seek without images, ownership by version and backup. |
| 9D | PR17 | D11 | Move 10.11 here. Measure ASS and PGS separately with rights-cleared samples (#248). |
| 9E | PR18 | E01 | Prepare ADR-014 early. Settle rights, retention, mapping, attribution and withdrawal before using each source. |
| 9E | PR19 | E02 | Conditional MU.1 after PR10 and PR18. Preserve manual edits, provenance, unlink and revocation. |
| 9E | PR20 | E03 | MU.2 shared comparison and TMDB movie import after PR10 and PR19. Splitting PR20 if access is blocked still needs an Owner decision (PLAN-10). |
| 9E | PR22 | E05 | Prioritize AniList MU.4 once PR20 delivers the shared comparison flow and AniList use is cleared. Independent of TMDB TV. |
| 9E | PR21 | E04 | TMDB TV MU.3 after MU.2 and 7.3, subject to season and episode mapping and rights. |
| 9F | PR23 | F01 F02 | Credits after PR02 and PR22. Verify the exact part, roles, approval and artwork rights. |
| 9G | PR24 | G01 G02 | After PR02 and 8.15 use only admin type, genre and year for 9.17. Hold both audio and subtitle language rules for 9.9 and 8.9. |
| 9G | PR25 | G03 G04 | MU.5 needs MU.2 and MU.4. MU.8 additionally requires the viewer pilot below. |
| 9G | PR26 | G05 G06 | MU.9 and MU.10 after PR02 and PR19, with source permission, exact mapping and ADR-015 D14 placement for the row. |
| 9H | PR27 | H01 H02 H03 | After A03 and approval of the private data rules, start with read-only Rewatch, then Smart Library. No metadata dependency. |
| 9H | PR28 | H04 H05 | Follow and in-app notifications (8.35) deferred until after MVP. Reopening requires an Owner decision, PR02, PR09 and event rules. |
| 9I | PR29 | I01 | Early ADR-016 amendment for media exchange, chapters, images, backup, source management and remux. Preserve the separate V2 prerequisites. |
| 9I | PR30 | I08 | Prepare bounded telemetry (#232, 9.18) early. Keep metrics free of private inputs. |
| 9I | PR31 | I02 | Capture and manifest (9.12) after PR07, PR16 and PR29. Include every stored variant. Verify before A1. |
| 9I | PR32 | I03 | After PR31 verify off-VM copies, checksums, R1 restore and export. |
| 9I | PR33 | I04 | After PR09 and PR32 reconcile RAW references in dry-run only. Keep deletion disabled. |
| 9I | PR34 | I06 I07 | After PR01, PR11 and PR29 check exact-frame capture and crop through the protected image pipeline. |
| 9J | PR35 | I05 J01 J02 | After PR29 and PR30 separate remux, test-only 1080p calibration and offline PC/GPU measurements. Keep PR14 for V2-dependent qualification. |
| 9J | PR36 | J03 J04 | After PR12 and PR15 measure subtitle assistance and marker suggestions with human review. |
| 9K | PR37 | K01 | Reconcile all IDs against integrated evidence and the independent release gates below. |

## Upload, activation and publication

- **9B before S5.** Distinguish episode, file, asset, job and attempt. Under
  [ADR-019](../architecture/adr/ADR-019.md) newest READY still wins. Require DRAFT on the movie
  title itself or the affected series episode before replacement or retry. Check again at job
  creation. Missing withdrawal returns `409 VIDEO_DRAFT_REQUIRED`. Block publication while
  any admitted upload, retry or unfinished job could change the winner. Recheck after settlement.
  Only the newest FAILED asset is retryable. Two concurrent eligible retries give one 202 and
  one 409. Determine eligibility on the server across all pages.
- **Batch evidence.** Use 35 episodes across three titles (13 + 10 + 12), season and broadcast
  numbering, wrong seasons, SP1, duplicate names, missing and extra files. Catalog fixtures
  require valid media for a real playback test. Keep the one-shot 2048 MiB multipart limit.
  After a lost response, reconcile even at 100% before any new user-initiated upload. Never
  replay automatically. MU.6 and MU.7 stay withdrawn (#379). The 2,000,000,000-byte #180 test is separate.
- **9C catalog writes (#288).** Apply [ADR-013 D4](../architecture/adr/ADR-013.md#d4-order-membership-and-the-multi-episode-guard)
  and [ADR-009](../architecture/adr/ADR-009.md#stable-genre-assignments-288) to edits, archive and reordering.
  Check the entity and each affected list separately. A stale edit requires a comparison and explicit save.
  Keep the existing Home and collection conditions. Future metadata writes must use the same checks.
  [C-P16](../architecture/adr/ADR-013.md#d19-private-editor-drafts) autosaves private drafts by account
  and target. Restore or discard explicitly. Keep draft conflicts and cleanup separate from Save.
- **9C from S5.** Ship PR07–09 together in #371 after #396. The [release checks](../testing/SPRINT-9C.md)
  cover independent activation and publication, private conversion, real QA samples, rights withdrawal,
  progress generations and the two separately confirmed batch passes. Per [ADR-013 D7](../architecture/adr/ADR-013.md) only each episode's current
  winner migrates to active. Retire all other historical READY rows, including any with missing
  objects. None becomes a candidate. Without a winner the pointer stays null. Keep Preview
  isolated from viewer history. Check the exact target after carry inside activation. A change
  to reviewed data requires private activation under DRAFT, fresh QA and explicit republication.
  Preserve **#371 → #377 → #378** and both ADR-019 D6 evidence sets. Verify the
  [9D editor and worker](../testing/SPRINT-9D.md) before enabling the player in the same pull request.

## Playback and discovery

- Keep [ADR-016 D9](../architecture/adr/ADR-016.md) ingest and raw inputs unchanged. V1 takes
  the usable default audio stream, otherwise the first usable one. Verify actual target audio in QA.
  Genre promises no language. Sources without audio stay video-only. Audio present but entirely
  unusable still fails. Do not infer a preferred language or provide a track menu.
- Retain [ADR-018](../architecture/adr/ADR-018.md) control behavior and ADR-019 D4 Vietsub protection.
  Check optional subtitle failures separately from release requirements. Extraction failure keeps READY.
  Reopening 9.9 and audio in 9.10 needs a packaging amendment, isolated reader fixtures, Preview parity,
  real playback and track-switch evidence. Keep production V1 and refuse V2 activation while gated.
- MU within Sprint 9 remains conditional on a separate ADR-014 and rights by source and use. A missing
  permission blocks that integration. Keep manual entry available. Viewer Trending needs a two-week
  pilot with at least four mapped, published and playable titles on most days. Hide the tab, page and
  Home row whenever fewer than four qualify. Top Rated independently requires four eligible titles,
  approved placement and a verified external score kept separate from personal ratings.

## Recovery, experiments and acceptance

- A **queue pause** stops claims while uploads may continue. A **disk-admission pause** stops new
  reservations and thus claims that need them. A **backup drain** quiesces all writers relevant to
  the capture, including uploads and activation. Each has independent state. An empty disk ledger
  alone cannot establish a consistent snapshot.
- Capture the dump and a complete manifest including HLS, subtitles, fonts, PGS, images and thumbnails.
  Test every format present. PR31 still requires the PR14 V2 fixture before full acceptance.
  Record V1 evidence separately while that dependency is deferred. R1 and automatic dump checks
  cannot qualify R2. Keep RAW release locked until the runbook, isolated R2 volume restore (#136),
  sign-in, single- and multi-audio playback, track switch, per-object checks and Owner authorization.
  Apply provider withdrawals and replay later unlinks before serving restored data.
- A1 needs #137, #190, #232, the #124 test profile and backup capture from PR31. Reserve G1–G6 for
  the [1080p gate](BACKLOG.md#pre-production-gate). Default enablement still requires 9.9, all six
  checks and real browser playback. PR17, PR35 and PR36 produce measurement reports only. Record
  negative results or blockers such as missing rights, samples or hardware. No automatic rollout.
- At PR37 record each ID's disposition, SHA, tests, CI, independent review, remaining gates and
  reopening conditions. Verify the actual supported journey with an admin and two isolated viewers,
  including failure, retry, migration, rollback and restore. Retain the Postman list and retry checks
  and a manual failed-job-to-successful-retry test. Keep the [Sprint 8 manual items](../testing/SPRINT-8-CLOSEOUT.md)
  12, 14, 20 and 26 due after Sprint 9. Sprint acceptance, MVP and public release remain separate.
- **Before MVP**, replace the Account-only “Giao diện · Sắp có” placeholder with a working Appearance
  setting. Review its function and storage after 9G–9H and test keyboard, accessibility and mobile.
  This does not schedule a particular theme, density control or additional PR. Avatar C remains future work.
