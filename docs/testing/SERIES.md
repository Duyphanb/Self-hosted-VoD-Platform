# Viewer series navigation (#304, S4)

Ship the viewer, backend and V19 together. The [ADR-013 acceptance matrix](../architecture/adr/ADR-013.md#d14-implementation-slices)
covers the series slice. Auto Next, recommendations and activation are separate changes.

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
wrap to satisfy [UI-BRIEF section 7](../design/UI-BRIEF.md). The list fetches synopsis on demand from episode detail.
Viewer episode lists and details project current duration independently of progress (ADR-020 D3).
The UI uses a placeholder until protected thumbnails ship.
Use the latest visible progress timestamp, including microseconds, then episode ID to resolve ties.
For a finished playable anchor the title asks for its immediate successor even when all playable episodes
are complete. This distinguishes a blocked successor from the end of a part outside Continue Watching.
Ordinary links open paused. Only the rechecked manual successor action can grant a one-time start.

Use the [D13 fence](../architecture/adr/ADR-013.md#d13-migration-cutover-and-rollback). Stop uploads, stop the
edge and backend, drain the queue and running jobs, then stop the worker. Back up and test restore before
migration. Keep all writers stopped for checks. On failure restore V18 and validate the previous deployment
before restarting. On success start backend and worker, then enable the new viewer at the edge. Publish series
only after the viewer routes are available. After writes reopen use a forward fix to retain new values and
avoid stranding published series on an older viewer.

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
