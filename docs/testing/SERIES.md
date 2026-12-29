# Viewer series navigation (#304, S4)

Ship the viewer, backend and V19 together. The [ADR-013 acceptance matrix](../architecture/adr/ADR-013.md#d14-implementation-slices)
covers the series slice. [Auto Next](#auto-next-828) builds on S4. Recommendations and activation are separate changes.

## Verification

- From the repository root run `python deploy/tests/schema-snapshot.py` and
  `python deploy/tests/episode-cutover-migration-smoke.py` on disposable Docker resources.
  The first compares a fresh installation with the snapshot. The latter restores the populated V18 dump,
  checks every public data row, forces a V19 DDL collision and checks version and data rollback before retrying.
  It compares indexes and checks V16/V19 constraints, null defaults and backend/worker grants.
- Run `mvn verify` in `backend` with Docker. In the common module, `CatalogAdministrationIntegrationTests`
  publishes a prepared series, verifies caller-only completion, both part orders, plan compatibility,
  the ordinal label and the blocked successor. `ContinueWatchingApiIntegrationTests` exercises the D8 anchor
  and the successor's own progress. MockMvc validates the served shapes in
  [API-CONTRACT.yaml](../architecture/API-CONTRACT.yaml).
- In `frontend` run `npm test`, `npm run lint`, `npm run build` and `npm run test:e2e -- --grep "S4 loads"`.
  The Playwright fixture isolates loading, retry, empty results, hidden gaps, keyboard, accessibility and 320 px reflow.
- Run `python deploy/tests/chrome-playback-smoke.py` from the repository root with Chrome installed.
  This owns a unique local Compose project. It uploads generated video for a film and two series episodes.
  Chrome publishes the prepared title, marks the first episode watched, verifies the CTA and switches
  in fullscreen. It checks Back, Forward, reload, ordinary links and Retry after a failed playback read.
  The M5 film variant keeps its part switcher and title history action.
  The third episode has no media. Reordering it into second position tests the final server recheck.
  Optionally set `VOD_SERIES_SHOTS` to a private local output directory for fixture screenshots.

## Presentation and rollout

The title page displays visible, playable and expected totals separately from progress. M13 uses the admin
total including archived episodes. Only the viewer franchise detail supplies roles. The release-year view
keeps the admin's viewing position on each poster. The compact part strip scrolls horizontally above 320 CSS px. At 320 px the cards
wrap to satisfy [UI-BRIEF section 7](../design/UI-BRIEF.md). Episode cards show nonblank synopsis text directly.
The viewer episode page includes a nullable synopsis per row (ADR-013 D11). Verify that long text
wraps, missing text reserves no space and neither scrolling nor opening Detail starts per-row episode GETs.
Viewer episode lists and details project current duration independently of progress (ADR-020 D3).
The UI uses a placeholder until protected thumbnails ship.
Use the latest visible progress timestamp, including microseconds, then episode ID to resolve ties.
For a finished playable anchor the title asks for its immediate successor even when all playable episodes
are complete. This distinguishes a blocked successor from the end of a part outside Continue Watching.
Ordinary links open paused. Both manual and automatic starts use the same rechecked successor and one-time grant.

Use the [D13 fence](../architecture/adr/ADR-013.md#d13-migration-cutover-and-rollback). Stop uploads, stop the
edge and backend, drain the queue and running jobs, then stop the worker. Back up and test restore before
migration. Keep all writers stopped for checks. On failure restore V18 and validate the previous deployment
before restarting. On success start backend and worker, then enable the new viewer at the edge. Publish series
only after the viewer routes are available. After writes reopen use a forward fix to retain new values and
avoid stranding published series on an older viewer.

## Settings (8.40)

Open Cài đặt from the account menu at `/account`. The M11 tests in `shell.spec.ts` use fixture APIs.
For a real profile check, point `VOD_E2E_BASE_URL` at the Nginx origin of a fresh disposable Compose
stack with Spring Boot and PostgreSQL. Run `npx playwright test stack.spec.ts` from `frontend`.
This creates test accounts. The M11 case verifies two PUTs, the header, session refresh on reload,
account isolation after switching back and the four-field marker as the only localStorage entry.
The Chrome media smoke exercises actual uploads and playback.

| Acceptance check | Evidence to run |
|---|---|
| US-019, F-023 | M11 in shell.spec.ts checks read-only email, PUT payload, retry, header, trimmed value and unchanged storage. authForm.test.ts covers Unicode bounds and controls. |
| ADR-012 | AuthContext.test.tsx checks the unchanged marker and cache, logout, account change, same-user login and concurrent refresh. Other tabs learn the new name on refresh. |
| F-044 | M11 checks keyboard navigation, axe, reflow and anchor visibility across the 1024 px breakpoint, invalid preferences, reset preserving hidden fields and another account, and a second tab disabling Auto Next. PlayerFrame.test.tsx covers unavailable storage. |
| #304 | The Auto Next group in HlsPlayer.test.tsx runs in both modes, including queued off/on events during the countdown and during a pending recheck. |

## Auto Next (8.28)

[ADR-018 D8–D11](../architecture/adr/ADR-018.md#d8-the-kept-native-path) governs P22 for #304.
The preference defaults to on per viewer on this device. Custom controls offer the toggle before playback.
[Settings](#settings-840) offers the same opt-out before playback in both modes. Native remains the default
and keeps its end-card toggle. Both modes start a three-second countdown when eligible.

| Acceptance check | Evidence to run |
|---|---|
| Only a current run's ended event opens the card after the finished save is queued. No trigger at 90%. | `HlsPlayer.test.tsx` Auto Next and series cases, Chrome with uploaded HLS |
| Three visible seconds, keyboard hold, Escape, one-time cancellation, device preference | Fake timers, `PlayerFrame.test.tsx`, P22 Playwright with reduced motion, keyboard, axe and 320 px reflow |
| Hide, PiP, standard or WebKit video fullscreen, focus during a pending read, seek, replay, pagehide, sign-out, fatal error, Retry or asset replacement | Fake timers and delayed responses. Both modes run the timer and pending Escape cases. Chrome covers video fullscreen with real media. |
| Recheck the current episode and asset. Never skip an unavailable or changed successor or cross parts. | D9 tests for reordered, unavailable, replaced and failed reads. Chrome moves an unready episode ahead of the old successor. |
| One start, one media element and at most one live Hls. Ordinary navigation and Retry stay paused. | `episodeStart.test.ts`, HlsPlayer blocked play and session tests, Chrome Back, Forward, reload, deep link, Retry and fullscreen |
| Pause after three automatic advances, with no extra save. No question at the finale. | Four-episode timer scenarios include interaction resets, both answers and pointer movement. Completion uses fresh positive and equal playable and completed counts after the save settles. |

Run `npm test` and `npm run lint` in `frontend`. With each of `VITE_PLAYER_CONTROLS=native` and
`VITE_PLAYER_CONTROLS=custom`, run `npm run build` and
`npm run test:e2e -- player.spec.ts shell.spec.ts --grep "M11|P22|M7 panel|S4 |player.spec.ts"`.
The Chromium and Firefox fixtures dispatch media events. They do not decode the series video.
Run `python deploy/tests/chrome-playback-smoke.py` from the root and repeat with `--custom` for real Chrome.
Each run builds its own isolated Compose stack. Both scenarios let the countdown switch after exiting video fullscreen
without pressing “Phát ngay”. P22 in shell.spec.ts separately activates that button with Enter. Browser-specific PiP and
WebKit events in unit tests are simulations. This evidence does not change the #249 manual keyboard gate.

## Episode list performance

On 2026-12-17 the Owner accepted `collection()` and `refreshEpisodes()` for the expected use of series
with fewer than 100 episodes. This assumption imposes no limit on the database, API or Admin UI.
No 300- or 1,000-episode benchmark, optimization task or Sprint 9/10 commitment is required.
Revisit only if load testing in #233 identifies a bottleneck or the Owner expands the intended use.

### Local method and limits

One run per size and control mode used Chrome, an 18-second FFmpeg HLS clip and Playwright fixture APIs.
Other tests were running on the host. Open time covers navigation, initialization, requests and rendering
until the last row appeared in the DOM plus two animation frames. These single observations cannot establish
percentiles, React CPU cost, relative player speed, production latency or concurrent capacity.

Each event cell counts episode-list GETs started / progress PUTs started, including cancelled requests.
Exclude playback, detail, Continue Watching and HLS reads. Play through the 10-second save, pause after
the second changes, seek to 16.8 seconds, play to the end and select the next episode. At seek, swap rows
3 and 4 and verify their names in the DOM. In custom mode also hide the last row. In native mode keep
the count stable and check partial progress and the final watched marker.

### Custom · reorder and hide one episode

| N | Open to render (ms) | Open GETs | 10 s | Pause | Seek | Ended | Switch | N after seek |
|---|---|---|---|---|---|---|---|---|
| 12 | 859 | 1 | 1 / 1 | 1 / 1 | 1 / 1 | 2 / 2 | 1 / 0 | 11 |
| 100 | 836 | 1 | 1 / 1 | 1 / 1 | 1 / 1 | 2 / 2 | 1 / 0 | 99 |
| 101 | 800 | 2 | 2 / 1 | 2 / 1 | 1 / 1 | 2 / 2 | 1 / 0 | 100 |
| 250 | 1605 | 3 | 3 / 1 | 3 / 1 | 3 / 1 | 4 / 2 | 3 / 0 | 249 |

### Native · reorder only

| N | Open to render (ms) | Open GETs | 10 s | Pause | Seek | Ended | Switch | N after seek |
|---|---|---|---|---|---|---|---|---|
| 12 | 3438 | 1 | 1 / 1 | 1 / 1 | 1 / 1 | 2 / 2 | 1 / 0 | 12 |
| 100 | 1117 | 1 | 1 / 1 | 1 / 1 | 1 / 1 | 2 / 2 | 1 / 0 | 100 |
| 101 | 1250 | 2 | 2 / 1 | 2 / 1 | 2 / 1 | 3 / 2 | 2 / 0 | 101 |
| 250 | 912 | 3 | 3 / 1 | 3 / 1 | 3 / 1 | 4 / 2 | 3 / 0 | 250 |

### Refresh cost

`collection()` reads pages of 100 sequentially. Each successful save can trigger `refreshEpisodes()`
to cancel an earlier read and invalidate the open list. A pause immediately before ended can save twice
with different finished states. The first refresh can stop before its last page. Hiding one episode at
101 rows reduces the next read to one page. The server still checks the immediate successor before switching.
