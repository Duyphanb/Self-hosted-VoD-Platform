# Sprint 8 acceptance record

**Sprint 8 scope accepted by the owner on 2026-12-30.** The [tested main](https://github.com/Duyphanb/Self-hosted-VoD-Platform/commit/e9f900634bf6e214895110b9f0d2b49555edcb34)
is `e9f90063` after [#389](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/389).
[Milestone 7](https://github.com/Duyphanb/Self-hosted-VoD-Platform/milestone/7) had 19 closed issues and four open at the pre-merge audit.
[#307](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/307) tracks final issue closure, the release commit checks and the tag.
**Of 27 DoD rows, 22 passed in scope, one has an accepted exception and four have deferred manual checks.**
The owner moved the [manual portions of rows 12, 14, 20 and 26](#manual-acceptance-and-approval-history)
to **after Sprint 9**, including #247 criterion 4 and the manual part of 8.33.3.
This decision is limited to Sprint 8 closeout. It grants no accessibility or deployment waiver.
Native controls remain the default. Retain the build switch and the ADR-018 and ADR-019 D4 gates.
Row 25 covers [variant budgets and sandbox upload](#variant-and-upload-evidence). The separate image lane stays OFF. The owner accepted row 24 after implementation on 2026-12-29
for Sprint 8 only. Automated evidence does not sign off those manual rows.

[Main CI](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024607),
[Chrome playback](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024484),
[arm64 worker](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024489),
[dependency security](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024494)
and the [push workflow](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024396)
succeeded. Before tagging, verify the actual release SHA, rerun the Chrome smoke and affected
checks, and recheck the open issues and milestone. This record precedes tagging. Deployment is out of scope.

## How to read the evidence

PASS means the stated check was observed in the named scope. FAIL means a requirement was contradicted.
EXCEPTION records an explicit, scoped owner decision. PRE-MERGE identifies a snapshot before the release steps. DEFERRED covers explicit deferrals
and struck-through scope. A row with a deferred manual part is DEFERRED even when its automated checks passed. Row numbers follow the
[Definition of Done](../requirements/BACKLOG.md#sprint-8-definition-of-done), [8.33](../requirements/BACKLOG.md#issue-833-performance-and-quality-evidence)
and the GitHub checklists in order. Each evidence key below supplies the SHA, fixture, method and limits
for the rows using it. **B, F, W and R use `d1cf4078`. C, L, P, Q and T retain the [#386 baseline](https://github.com/Duyphanb/Self-hosted-VoD-Platform/commit/ab00290860694be1cd651e62824ab10dc19a0d8f)
(`ab00290`) for comparison.** S supersedes R on the paths changed by #389. R supersedes the older baseline on #387 paths. H has the
dates or SHAs of the cited evidence.

| Key | Run and how to repeat | Result and boundary |
|---|---|---|
| B | [Backend CI](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051452/job/162483534839), Linux, JDK 21, Flyway and PostgreSQL 16 Testcontainers. Repeat the backend job in [ci.yml](../../.github/workflows/ci.yml). | Common module reported 838 cases including 8 skips. Of these, ProgressApi 66, LibraryVisibilityApi 10, CustomLists 14, CatalogAdministration 23, PlaybackApi 21, HlsApi 15, ImageServing 14, AdminEditorial 11 and ViewerEditorial 8 ran without skips. Vietsub 17 executed of 18. Its opt-in live edge is separate. [Flyway CI](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051452/job/162483535042) ran the seven creation-order and 13 video asset PostgreSQL tests without skips. |
| F | [Frontend CI](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051452/job/162483534907), Linux, locked Node toolchain. In frontend run `npm ci`, `npm test`, `npm run build` and `npm run test:e2e`. | 1,547 tests in 78 files and 182 browser tests passed. See [shell](../../frontend/e2e/shell.spec.ts), [player](../../frontend/e2e/player.spec.ts), [editorial](../../frontend/e2e/editorial.spec.ts) and [Admin](../../frontend/e2e/adminEditorial.spec.ts). |
| L | Direct Windows fixture run. Node 22.22.2, Playwright 1.65.1, Chromium headless shell build 1255 and Firefox build 1572. In frontend run `npm ci --offline --ignore-scripts --no-audit --no-fund`, then `npm run test:e2e` with a free loopback port 18130 and no external base URL. | 87 per engine, 174 passed in 11.9 minutes. Synthetic sessions, responses and playback events. Includes keyboard and axe assertions. No real media inference from this run. |
| W | [Worker CI](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051452/job/162483534755) and [Skeleton](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051452/job/162483534375). Use the worker FFmpeg and isolated stack steps of ci.yml. | Both jobs passed. Skeleton logged seven Newman runs including 45 requests / 103 assertions. The [streaming collection](postman/vod-platform-sprint-6-streaming.postman_collection.json) contains the P03 and P04 requests. The seven WorkerOrchestration integration cases were skipped in the default test phase. Keep crash and restart outcomes under H. |
| C | [Chrome playback](#chrome-playback) on the local custom build and [native CI](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52304274661/job/161758561837). | Real loopback Nginx, isolated storage and worker, synthetic H.264/AAC. One playback scenario per build. |
| P | Direct [player and accessibility checks](#player-and-accessibility) on the enriched catalogue. | Chrome and Firefox on the same Windows host. Automated keyboard actions and local display checks have limited scope. |
| Q | Direct [catalogue measurements](#catalogue-measurements) using the [#129 fixture](../../deploy/catalog_fixture.py). | One local development stack. One viewer per sample series and separate Admin sessions. See also the sandbox supplement. |
| T | Direct [approved lab runs](#approved-lab-runs) with the Q catalogue. | Single desktop sample per route and three bounded read stages. |
| H | Historical evidence in the linked test notes, issue comments and merge records. Run `git show -s --format=%B <sha>` for the cited change and `git diff <sha> e9f90063 -- <affected paths>` to check applicability. | Use those records for their original fixtures and settings. H alone cannot prove a new environment or resolve a later failure. |
| R | [Rechecks after #387](#rechecks-after-387) with the same repository drivers and isolated fixtures, plus the [main Chrome job](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051425/job/162483533772). | Read the specific sample sizes below. Synthetic browser routes, real storage and manual observations are separate. |
| S | [Rechecks after #389](#rechecks-after-389) on `e9f90063`, the corresponding merged tree and retained samples identified below. | Current CI, paired UI and worker measurements, and a separate local UI rebuild. |

## Rechecks after #389

[Compare the two main revisions](https://github.com/Duyphanb/Self-hosted-VoD-Platform/compare/d1cf4078...e9f90063).
The squash has the reviewed [`a6db2a97`](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/389#issuecomment-8210179885)
tree `6ff1b3db9ff913840d6edbac389dc1ae62d93fe5`. All 14 changed file hashes matched.
SHA-256 of `git diff --binary --full-index d1cf4078 e9f90063 -- .` is
`61b3be180a1ad97b7a16e42eb793acb2b5caa9524fe5ac31929b371691f286d8`.
The 583 retained evidence entries include seven R inputs. The UI fixes reserve space for
the header, title actions and Player, wrap M6 at large text sizes and keep fullscreen exit
reachable. The worker changes how new artwork jobs acquire the shared slot.
There was no change to backend reads, schema, catalogue seed, Nginx, the k6 workload or
workflows. Retain the [R SQL and latency measurements](#candidate-read-measurements) and
[k6 run](#candidate-lab-tools) under their original SHA. No new throughput claim follows from them.

[Frontend](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024607/job/163038148484)
passed 1,547 tests in 78 files and 194 browser tests. [Worker](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024607/job/163038148618)
passed all four ArtworkSlotTests. Seven opt-in orchestration cases remained skipped in that phase.
[Backend](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024607/job/163038148271)
reported 838 common tests with eight skips. All 14 ImageServing and 23 CatalogAdministration
cases ran and passed. [Flyway](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024607/job/163038148689)
also passed.

### Chrome on the updated main

[Chrome job 163038147568](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52682024484/job/163038147568)
ran [the playback driver](../../deploy/tests/chrome-playback-smoke.py) with native controls on
Linux, Chrome 159.0.8154.112. The five uploads reached READY after 15.36, 3.36, 3.33, 3.32 and 3.33 s. Authenticated
Nginx playback from private storage recovered segment 14 after a 401, refresh 200 and retry 200.
The progress request also recovered. Audio decoded and frames advanced from 4 to 2,189 across
91.092 seconds of media in 91.168 seconds, including the recovered 84–90 second interval.
There was no media error. A backward seek passed, with 63 seconds saved and resumed. Series
ordering, a single automatic start in fullscreen, paused deep link and Retry passed.
Cleanup found no remaining test resources. The custom full-stack run in R remains historical.

### Viewer states and image budgets

The [merged UI and tests](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/389/files) were measured
with synthetic API data, local media and custom controls on Windows, Chrome 159.0.8154.113
and Firefox 159.0. The 540 before/after pairs use the [R fixture and route definitions](#layout-and-image-budgets).
Match by browser, mode, screen, width and DPR. The after data combine 348 observations
for unaffected screens, 144 after the title alignment fix and 48 after the final M7 fix.
Use the maximum session window of shifts without recent input (gaps below 1 s, span below
5 s) for Chrome. Firefox supplied geometry alone. The observation window extends 280 ms
after releasing images, 510 ms in slow mode.

| Chrome mode | Samples | Above 0.1 before → after | Peak before → after |
|---|---:|---:|---:|
| Full, 11 routes × 7 widths × 2 DPRs | 154 | 49 → 0 | 0.427031 → 0.050991 |
| API delay | 33 | 12 → 0 | 0.297303 → 0.022511 |
| Text 200% | 33 | 19 → 0 | 0.429675 → 0.053398 |
| Images 404 | 33 | 19 → 0 | 0.427031 → 0.020852 |
| Home collections 503 | 6 | 0 → 0 | 0 → 0 |
| CSS zoom 2 | 11 | 1 → 0 | 0.227728 → 0.009750 |

M7 peaked at 0.035658 in full mode. M6 overflow at 320 px and double text fell from
30/26 px to zero on Chrome/Firefox. Six slow Chrome observations with shifts after image
release fell to zero. Timing alone did not identify images as the cause. No sampled boxes
moved across release on either engine. Eight of 84 short Chrome fullscreen observations
needed scrolling inside the waiting area, with the exit button still reachable. See
[the regression cases](../../frontend/e2e/shell.spec.ts). These desktop checks do not
measure OS zoom, assistive technology or field percentiles.

For the state checks, gate ordinary data calls after fixture authentication, then return
empty data or HTTP 422. Empty means no eligible Home items, absent optional title content,
no published parts, empty lists or a 409 unavailable video as appropriate. Each browser and
DPR 1/2 used 320, 390, 768, 1024, 1280, 1440 and 1920 CSS px at height 900, plus 320 and
390 at double root font size. The 11 routes gave 396 pending, 396 empty or unavailable
and 396 error observations. Every pending state exposed a status and every error an alert.
No document overflow was observed. Resizing a page for each state does not measure navigation CLS.

The independent supplement rebuilt the same source with Node 22.22.2 and
`VITE_PLAYER_CONTROLS=custom` and used the existing Playwright dependency. This is a separate
build from the paired captures. Test `/search#q=phim&page=1` and `/library?tab=` with
`history`, `ratings`, `lists` and `stats`. Use an empty page, list or zero statistics as
appropriate. Across 540 additional observations, all 180 pending states exposed a status,
180 empty states showed the expected Vietnamese message, and 180 errors offered retry.
None overflowed. A first partial probe was discarded because navigation to the same fragment
did not reissue the request. The completed run started each case from a blank document.
For a second check on the rebuilt UI, read the complete empty-state text on all 11 original
routes at 1280/1440/1920, both engines and DPRs. All 132 observations matched, including
unavailable video on M7 and absent episode or part data on M4-B, M5 and M6. These checks
supplement the approved layouts in [batches A and B](../design/mockups/phase-2/APPROVALS.md).
They do not create a new approval for a later revision.

For [D2](../architecture/adr/ADR-020.md#d2-variants-and-surfaces), charge the fixture's full
variant length even on repeats, cancellations, failures and fallback. This bounds the cost
of unique transfers in each observed first-view phase from above. Of 540 after samples,
498 fetched images. The other 42 incurred zero observed fetch cost. Both the client and
server ledgers peaked at 28,200 bytes, below even M7's 320 KiB limit, and every sample
fit its own limit. Counts differed in 40 samples. Client peak was four pending to headers
or abort, and the server saw up to eight outstanding including cancelled requests.
The full Chrome server count rose from 793 to 814. No reduction in requests is claimed.
Repeat the full matrix on Search with a 24-hit page, using the same poster fixtures.
All 28 navigations had 24 result links, at most 28,200 observed image body bytes within
960 KiB and no observed geometry change across image release. Chrome's peak CLS was
0.037906, with zero after release. The Firefox check is geometric.

The paired matrix used reduced motion. With motion enabled, check M1 and M2 on both
browsers at 390/DPR 1 and 1440/DPR 2. The current hero started first in all eight runs.
Current content used at most 21,666 of 1,048,576 bytes. Each run fetched exactly one next
backdrop, at most 7,566 of 460,800 additional bytes. No HLS prefetch was observed on Home.
The small fixtures do not saturate the queue, test every scroll position or qualify Silo capacity.

### Serialized video and artwork

[Worker change](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/389/files) and
[slot regression tests](../../worker/queue/src/test/java/com/vodplatform/worker/queue/ArtworkSlotTests.java)
show that a new artwork poll encountering a busy fair lock leaves work queued before reservation
or claim. Recovery remains separate. Both versions kept the image lane OFF, concurrency and
RabbitMQ prefetch at one, T1 and one network-isolated sandbox. The lab used x86-64 Docker
Desktop 29.9.2, one CPU and 1 GiB for the worker, half a CPU and 512 MiB for the sandbox,
FFmpeg 7.1.6 with one thread, and one background viewer through Nginx.

Repeat two video-only controls C1/C2 followed by A1/B1 and B2/A2. Each wave uploads three
72 s 640×360 H.264/AAC clips (testsrc2, 24 fps, 440 Hz). B adds three 640×960 PNGs after
video submission while encoding runs. Calculate active time from start to finish, wait
from queue to start and gaps from each finish to the next start using database timestamps.
Use the median and nearest-rank p95 over six videos per arm. For each metric the repeat
margin is the absolute C1/C2 difference plus 0.001 in its unit.

| After #389 | A video only | B with posters | B minus A | Repeat margin |
|---|---:|---:|---:|---:|
| Active p50, s | 38.308 | 37.582 | −0.726 | 3.350 |
| Active p95, s | 41.194 | 38.010 | −3.184 | 4.182 |
| Wait p50, s | 39.114 | 36.679 | −2.435 | 3.247 |
| Wait p95, s | 79.165 | 73.829 | −5.336 | 6.715 |

| Wave | Active p50 s | Sum of gaps s | First queued to last READY s | Videos/h |
|---|---:|---:|---:|---:|
| C1 | 46.800 | 0.282 | 138.575 | 77.94 |
| C2 | 43.451 | 0.371 | 129.176 | 83.61 |
| A1 | 38.226 | 0.329 | 115.076 | 93.85 |
| B1 | 37.535 | 0.288 | 112.805 | 95.74 |
| B2 | 37.630 | 0.320 | 113.354 | 95.28 |
| A2 | 39.040 | 0.283 | 118.663 | 91.01 |

The active p50/p95 and throughput in both pairs were within repeat variation.
To check the active comparisons, the three times per wave in submission order were
C1 48.183/46.800/43.212, C2 44.001/43.451/41.227, A1 38.390/38.226/38.041,
B1 37.535/37.269/37.632, B2 37.274/37.630/38.010 and A2 41.194/39.040/38.047 s.
Use unrounded times for margins. The throughput margin was 5.671 videos/h. One pair's median wait
fell by 3.883 s, outside its 3.247 s margin in the faster direction. The two mixed waves
had four poster publications between videos before the fix and zero after. Their median
sum of gaps fell from 6.157 to 0.304 s. Background speed varied. The controls define local
repeatability, with no confidence interval or general capacity estimate.

A separate single burst per revision used twelve 24 s 320×180 videos and twelve posters.
Intervening publications fell from seven to zero and total gaps from 16.030 to 1.640 s.
The last poster arrived **44.199 s after the last video**, up from 17.638 s. Continuous
video arrivals may starve artwork. Across both revisions 60/60 measured videos reached
READY on attempt one and 36/36 posters succeeded. An interrupted baseline wave had one
FAILED job outside the sample. The whole wave was repeated. Decoding covered 14 full
HLS videos and the first segment of 24 others. Admission 503s were retried. Uploads were
sequential, so this does not resolve concurrent ingress contention.

[ADR-020 D6](../architecture/adr/ADR-020.md#measurement-gates) separates this local result
from [#232 instrumentation](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/232)
and [#233 A1 qualification](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233).
The 5% bound compares ON with OFF. No ON trial was run. Keep OFF pending the target layout,
long encodes, sustained bursts at cap, 1/2/5/10 viewers, recovery and resource checks.
The short R runs below used a paused worker and cannot be pooled with these results.

### Player and desktop lab after #389

The custom build used local synthetic responses and real HLS segments on loopback.
At 1280×800 open the first episode by keyboard from its title, start with K, sample
after 5.5 s on the first mount and 1.6 s thereafter, pause and go back in the same
document. Count waiting after playback starts outside pause and seek, sample
`getVideoPlaybackQuality()`, and collect Chrome heap after forced GC.

| Browser | Mounts | Median Enter → loadeddata ms | Median K → playing ms | Waiting events | Dropped / frames | Segment / VTT successes |
|---|---:|---:|---:|---:|---:|---:|
| Chrome | 10 | 261.85 | 6.25 | 0 | 4 / 515 | 50 / 20 |
| Firefox | 2 | 2,134.5 | 13.5 | 0 | 16 / 209 | 10 / 4 |

Firefox dropped 15 of those frames on the first mount. There were no observed media
errors. Chrome heap before entry and after 1/5/10 unmounts was 4.13/6.92/8.35/9.18 MiB.
One document and zero videos remained each time. Heap growth warrants a longer run.
Other local build and service startup activity overlapped this measurement window.
The evidence does not isolate the cause of dropped frames or allow a direct comparison with R. The [CI playback](#chrome-on-the-updated-main) verifies the real path.

Repeat [approved Lighthouse desktop](#lighthouse-desktop) 13.9.1 in a fresh Chrome profile
on the loopback build with a simulated signed-in session. Check exact URLs, HTTP 200 on
Hero or Library data, headings and one Hero link or 20 unique title links after navigation.
The first Home probe lacked a confirmed Hero link and was discarded. A complete rerun
waited for route content before validation. At 1350×940, DPR 1, simulated desktop throttling,
both routes scored 100 for performance, accessibility and best practices. Home/Library FCP
was 291/209 ms, LCP 397/342 ms, Speed Index 373/260 ms, TBT 0/0 ms and CLS 0/0.000315.
Diagnostics still flag source maps, back-forward cache and network dependencies. These
single fixture samples are separate from the authenticated full-stack runs in T and R.

### Variant and upload evidence

Check the [D2 caps](../architecture/adr/ADR-020.md#d2-variants-and-surfaces) against the
retained [#374 trials](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303#issuecomment-7901425650)
and a separate synthetic testsrc2 stress set. Each set used 30 posters, 20 backdrops and
30 frames. Check RIFF/WEBP VP8 headers and encoded dimensions for all 1,120 files per set.
Select the first fit at quality 85/80/75/70 for each permitted width and source. All
280 selections per set fit. The two Morevna episodes yielded 280 at Q85. The synthetic
distribution was 215/26/25/14. No size was omitted in these samples.

| Kind | Widths in px | D2 ceilings in KiB | Peak selected bytes, Morevna | Peak selected bytes, synthetic |
|---|---|---|---|---|
| Poster | 192 / 384 / 576 | 36 / 80 / 144 | 15,820 / 37,042 / 61,568 | 9,686 / 55,030 / 136,264 |
| Backdrop | 320 / 640 / 960 / 1440 / 1920 | 40 / 100 / 180 / 300 / 450 | 12,494 / 32,328 / 54,196 / 89,024 / 122,378 | 7,976 / 28,014 / 88,192 / 297,770 / 457,558 |
| Frame | 320 / 640 / 960 | 40 / 100 / 180 | 11,836 / 29,426 / 47,580 | 9,714 / 58,072 / 172,918 |

The SHA-256 of each list of LF-terminated `<digest>  <filename>` rows sorted by filename
is `ad8d6f1397b92929de6c51e6f17cac4b3c9f055136d5efd9050c9f0ea656fc5c` for Morevna and
`6d2adcf94875ed8e2117d95bda201b842bdb1b736fe5745a5056185b3aca9a69` for testsrc2.
[Storage constraints](../../backend/common/src/main/resources/db/migration/V20__protected_images.sql)
and [delivery caps](../../backend/common/src/main/java/com/vodplatform/common/web/ImageController.java)
remain unchanged. Main ran 13 MediaSandbox, four SandboxExchange and 12 WorkerFramePublication
tests without skips. The [sandbox supplement](#sandbox-supplement), #375 and #386 cover
private upload and poster/backdrop processing. The paired job runs above exercise queue
admission after #389. The uploaded and generated samples are separate from the browser fixtures.

Row 25 tests variant budgets and the upload path. The [backlog](../requirements/BACKLOG.md)
assigns the A1 switch decision to pre-production. Earlier reports held this row for target
qualification. This assessment keeps that requirement on the switch, with no change to
[8.31](../requirements/BACKLOG.md#issue-831-admin-image-upload), D6 or the OFF setting.
The tests do not certify representative visual quality, all recovery modes or live capacity.

## Rechecks after #387

**Historical R measurements on `d1cf4078`.** Use [S](#rechecks-after-389) for the current layout, worker scheduling and playback results.

[R scope](https://github.com/Duyphanb/Self-hosted-VoD-Platform/compare/ab00290...d1cf4078)
covers the storage connection pool, viewer and Admin art, episode synopsis, navigation, Library,
player, Home and Admin changes. The worker, deploy drivers, search module and workflows are unchanged.
Use the larger P/Q historical samples for coverage and comparison. The following main checks give
the new observations. No unrelated cold or failure samples were pooled across revisions.

### Real playback

[Main Chrome](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/52519051425/job/162483533772)
ran `python deploy/tests/chrome-playback-smoke.py` on Linux with native controls, Chrome 159.0.8154.112
and the [five uploads](#chrome-playback). READY waits were 9.65, 2.17, 2.18, 2.16 and 2.17 s.
Nginx served authenticated HLS after the worker transcoded to private storage. Segment 14 went
401 → refresh 200 → retry 200. Playback crossed 84–90 s with audio, 90.971 s of media in 91.053 s,
frames 4 → 2,186 and no media error. The progress retry, 30 s seek, 62 s resume, series navigation,
fullscreen handoff, single successor start, paused deep link and blocked reorder passed.

Windows custom controls on Chrome 159.0.8154.113 passed with
`python -B deploy/tests/chrome-playback-smoke.py --project vod-auth-audit-chrome-p28final --custom`.
READY waits were 32.12, 6.83, 7.06, 6.92 and 5.39 s. The same segment recovered after the 401
and refresh. Audio decoded, frames advanced 4 → 2,172 and playback reached 90.440 s in 90.509 s
without media errors. The progress retry, seek, 62 s resume, fullscreen and single successor
start passed. The driver verified cleanup for this run. An earlier attempt was interrupted
during fixture setup and could not verify its teardown. It contributes no playback result.

### Layout and image budgets

Build with `VITE_PLAYER_CONTROLS=custom npm run build` in frontend. Serve the built files on
loopback with a fixture matching the [viewer responses](../architecture/adr/ADR-013.md),
24 synthetic titles, two Hero entries, local HLS and small valid WebPs. Include the nullable episode
synopsis. Use Playwright with Chrome 159.0.8154.113 and Firefox 159.0, reduced motion, height 900,
widths 320/390/768/1024/1280/1440/1920 CSS px and DPR 1 and 2. Start a fresh navigation for each
screen, including a second Home session state and a separate Library resume tab. Reuse the browser
context within each engine and DPR. Wait for the route selector, video readyState ≥ 3 on M7,
two frames, 185 ms and two frames. Release held image responses and observe 280 ms plus two frames.
Sum fixture payload lengths assigned before the server writes each image GET response within
that window, excluding grants. This may count canceled requests and does not measure bytes
actually received by the client. Compare the positions and
sizes of headings, links, image parents and video. For Chromium, group layout shifts without recent
input into windows under 5 s with gaps under 1 s. Report the maximum window sum. Firefox did not
expose this API.

| Screen | Max body bytes, both engines | [D2](../architecture/adr/ADR-020.md) KiB | Chrome CLS > 0.1 of 14 | Peak CLS |
|---|---:|---:|---:|---:|
| M1 Home | 18,866 | 1,024 | 0 | 0.03458 |
| M2 Home, new viewer | 21,666 | 1,024 | 0 | 0.03458 |
| M3 Browse | 28,200 | 960 | 4 | 0.16925 |
| M4-A | 24,016 | 480 | 8 | 0.16925 |
| M4-B | 22,446 | 960 | 3 | 0.19377 |
| M5 | 22,446 | 768 | 4 | 0.16925 |
| M6 Franchise | 28,200 | 960 | 4 | 0.11267 |
| M7 Player | 2,640 | 320 | 14 | 0.42703 |
| M8 Library | 2,540 | 960 | 4 | 0.17133 |
| M8 resume | 2,350 | 960 | 4 | 0.14696 |
| M9 List | 28,200 | 960 | 4 | 0.13939 |

Across 308 samples the observed GET body totals stayed below each D2 budget, with 793 image
GETs per engine and no tracked geometry change across delivery. Small synthetic bodies and a
fixed observation window cannot establish D2 accounting by phase, unique key, fallback and
validated length or variant ceiling. Chrome recorded zero post-release CLS in these samples.
The [Home limit](../architecture/adr/ADR-021.md) is 0.1. Elsewhere 0.1 is a diagnostic reference.
49/154 Chrome samples exceeded it, all outside Home. The earlier #387 development fixture had 41/154,
40 in common. Timing and concurrent host work differed, so the change in count cannot establish
a regression. At 390 px M7 peaked at 0.42703 before delivery. MAIN moved from y=61 to 239, then
the controls, info and loading state shifted. CI F recorded Home/Browse/detail shift sums
0 / 0 / 0.003639 without images in Chromium and P11 Home 0 before and after delayed WebP.

Additional DPR 1 checks bring the total to 540 distinct navigations. Direct loading and these
short observation windows do not verify every interaction or field CLS.

- At 320/768/1280, delay ordinary JSON fixture responses by 160 ms. Refresh, image grants,
  HLS and VTT bypass that delay. Hold images separately for 880 ms and observe for 510 ms
  after release. Of 33 Chrome samples, 12 exceeded 0.1. Six recorded a
  post-release shift up to 0.000422, three each on M4-A and M5 with `library-more` in the records.
  Temporal overlap alone cannot attribute this to image bytes. Firefox added 33 geometry checks.
- At 320/390/1440 set root font size to 200%. **FAIL** for M6 at 320, with horizontal overflow
  of 30 px in Chrome and 26 in Firefox. Both engines had 18/33 cases without image requests.
  At 1280, CSS `zoom: 2` gave no root overflow in 22 samples. Browser and system zoom remain separate.
- At those same three narrow-to-wide widths, return 503 for the collections rail. All 12 Home
  samples kept the Hero link and displayed one alert. For 66 full-route samples force 404 on all
  263 image GETs. No tracked boxes moved across delivery. This does not prove a successful fallback
  image, retry, or visibility revocation.
- The fixture counted up to 8/6 outstanding server requests in baseline Chrome/Firefox and 10
  with forced failures. Aborted fetches can remain at the server. In a separate check instrument
  fetch start, abort and completion at 768/1024 for M1/M4-B, both DPRs, three loads each.
  Across 48 loads there were at most four simultaneous pending fetch calls until response headers
  or abort, up to two aborts and seven server arrivals per navigation. This check does not measure
  in-flight bodies through completion or bound every server queue.

With motion enabled, check Home at 390/2, 1440/1 and 1440/2 (width/DPR), each browser once.
All six changed to the expected second link 2,426–2,483 ms after detecting the first.
Each fetched one next backdrop of 4,000 or 7,566 bytes within the separate 450 KiB limit.
These synthetic bodies establish a sample only. [Hero](../../frontend/src/features/editorial/Hero.tsx)
starts the 2,500 ms timer before the observer detects the first link. Its [tests](../../frontend/src/features/editorial/Hero.test.tsx)
cover the pause policy. Auto Next retains its separate 3 s countdown.

### Manual acceptance and approval history

**Follow-up after Sprint 9.** Record the device, browser, build and observed results against
[#307](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/307) and the caption matrix in
[#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247). Perform the full Library
journey in one session. Check both player builds with a keyboard, including real Windows input
and UniKey in text fields. Inspect the OS caption surfaces, hardsubs and PiP behavior described
below. Reuse the keyboard and caption evidence for row 26. Escalate unreadable samples or
unsupported required paths to the owner under ADR-019 D4.

**Additional automation on `e9f90063`, 2026-12-30.** On Windows, run headless Chrome
159.0.8154.113 and Playwright Firefox 159 with native and custom builds. For each combination
add a title to the watchlist, play over 11 s, rate it and reload Library and History. All four
showed the watching state, saved score and expected episode. The fixture retained writes in
memory. It cannot establish database persistence.

The same matrix passed 84 player checks covering playback, controls, cue changes, focus,
PiP and fallback scenarios. With white, black and paused video backgrounds, compare
glyph cores with outline pixels within 1–3 px using paired masks and a 210/255 intensity
difference threshold. The minimum sampled ratio across 120,271 pairs was 9.68:1 for
app-rendered text. Resizing a child viewport and simulating unavailable APIs test the
app response only. Track state cannot establish native caption visibility or legibility.

The four rounds of owner feedback before the #387 squash include real navigation, score and
status placement, custom list persistence after reload, PiP trouble, resume and finale behavior,
then Library and Admin changes. They do not record the full watchlist → play → rate → verify flow.
A custom list has distinct semantics. The automation in P and R does not supply a human verdict.

For rows 14 and 20, the #387 development checks on Windows exercised both control modes and
both browser engines with local media. A four-line fixture on white, black and paused changing
backgrounds yielded a minimum sampled fill-to-outline ratio of 7.868:1. HARD had no added overlay.
These are pixel and behavior samples. Neither the OS caption surface nor every supported device
was inspected. [ADR-019 D4](../architecture/adr/ADR-019.md) and [ADR-018](../architecture/adr/ADR-018.md)
still require a recorded desktop pass on identified hardware, browser versions and both builds.

- Use timecoded HLS with dialogue, signs and HARD. Compare expected cue and media time at boundaries
  and within cues after pause, seek, rate change, resume, reload, episode and asset changes.
- Check keyboard order, focus, menus, fullscreen, Document and standard PiP or explained fallback,
  resize, exit, one stream and Auto Next hold. Include 320/390 CSS px desktop windows, 200% text,
  forced colors and readable accents on changing scenes with overlay contrast ≥4.5:1.
  Keep the mobile and system zoom deferrals and [Preview disposition](#vietsub-and-preview).

Compare [the approval register](../design/mockups/phase-2/APPROVALS.md) and
[refinements](../design/OWNER-UI-REFINEMENT-2026-12-17.md) with
`gh api repos/Duyphanb/Self-hosted-VoD-Platform/pulls/352/commits`, substituting each PR number.
Dates below are from December 2026. The code column uses earliest visible commit author dates
in UTC. It cannot establish when uncommitted work started.

| Approved designs | Implementation evidence | Limits |
|---|---|---|
| A revision 2, Dec 14, #338 `ddd6965`, #345 `5ab07c8` | M0, M4-A, M8, M10 in #352, M7 controls #353 and M13 bulk and part role #356, all Dec 16. M11 #367 Dec 18. | The register covers the original scope, including the four M7 additions. |
| B revision 2, Dec 15, #349 `52b49b2` | F01 rating in #352 and M9 #354 Dec 16. M3 #362, M1/M2 and M3 #364, M4-B, M5, M6, F02 episode links #365 and Auto Next #366 Dec 17. | Approval dates precede the earliest visible commits of those delivery PRs. |
| Subsequent changes | Admin artwork #375 Dec 21, subtitle QC and Preview #385 Dec 27, editorial Admin #386 Dec 28, viewer, player and Admin revisions #387 Dec 29. | Missing a complete dated pre-code record for these deltas, including the M7 changes. M13 covers only part of Admin. |

**Row 24 — EXCEPTION, accepted after implementation on 2026-12-29.** The owner accepted the
Sprint 8 screens with missing prior records in the last row above, including the Admin catalog
and episode work beyond M13, artwork, Vietsub review and Preview, collections and editorial
management, and the later Home, Library and M7 player changes. The date records acceptance
of that gap. It supplies no evidence of earlier approval. This resolves only the timing criterion.
Sprint 9 retains pre-code mockup approval. Manual testing and #304 state coverage remain separate.

### Isolated candidate lab

Use the [Q procedure](#catalogue-measurements) on Windows and Docker Desktop, PostgreSQL 16.16,
one worker, custom controls, the opt-in [sandbox overlay](../../deploy/docker-compose.sandbox.yml)
and `WORKER_IMAGE_LANE_ENABLED=false`. Start a separate randomly named project with fresh volumes
and a free loopback Nginx port. Validate the project, mapped port and title count before each probe.
Seed 500 titles, 500 episodes and 1,500 aliases. Publish the eight reviewed episodes, pin one collection
and set two Hero entries. The backlog experiment adds 32 draft episodes and 16 posters before the
UI and read tests. Accounts are disposable and separate by run. The initial setup with a failing
broker exited before seeding. Only the later healthy project contributed measurements. Cleanup of that project was verified.

### Encoding with the image lane off

R uses one repeated 24 s synthetic MP4 (910,097 bytes,
SHA-256 `159405c210c3977c67287362d117c1a8d376bba427cf768c845f37e649c7e415`),
from the [Chrome driver's clip helper](../../deploy/tests/chrome-playback-smoke.py).
Send eight uploads to distinct drafts per wave. With no pending jobs or holds, stop only the
isolated worker during queue preparation. For B add eight 640×960 generated PNG posters
(118,610 bytes each) on distinct titles via the Admin API. Check the queues, restart that worker,
poll through READY and image completion, then wait for cleanup before the next wave.
Compare A–B–B–A in order. Use `encoding_jobs` timestamps for queue, active and total time,
excluding video ingress. Use nearest rank for p95, which is the maximum here.

| Traffic | Active median / p95 s | Active sample SD s | Queue median / p95 s | Total median / p95 s |
|---|---:|---:|---:|---:|
| Video only, n=16 | 5.448 / 6.877 | 0.512 | 41.619 / 61.901 | 47.043 / 67.838 |
| Video with queued posters, n=16 | 5.446 / 6.497 | 0.488 | 49.717 / 76.383 | 55.095 / 81.444 |

- A1 to last READY 67.568 s after worker start request. Active seconds in queue order were 6.0188, 5.2927, 5.7483, 5.9437, 5.3491, 5.9260, 5.0244, 5.9380.
- B1 to last READY 80.486 s after worker start request. Active seconds in queue order were 6.3370, 6.4972, 5.7028, 5.5865, 6.4025, 5.9977, 5.1552, 5.0605.
- B2 to last READY 73.107 s after worker start request. Active seconds in queue order were 5.4638, 5.4289, 5.2875, 5.0288, 5.1702, 5.3748, 5.1226, 5.6071.
- A2 to last READY 66.079 s after worker start request. Active seconds in queue order were 5.4028, 5.2949, 5.1567, 5.4929, 4.9055, 5.5799, 4.9074, 6.8774.

All 32 videos reached READY on attempt one. All 16 sandbox poster submissions returned 202
and succeeded. Poster ingress took 77–131 ms while the worker was paused. Queued to published times ranged from 28.070 to 90.161 s.
No publication timestamp fell within an active video interval. That timestamp test cannot exclude
overlapping work between stages. The spread between runs is material relative to the observed
median difference.

A separate H comparison on the same pre-merge image patch with a 12 + 12 backlog with 12 s clips gave active median/p95
5.0897/8.2193 s without image traffic and 4.2531/4.8116 s with it. Short runs, repeated media,
startup order and host load limit both comparisons. Preloading does not measure continuous
ingress contention. These R runs did not define a repeat margin. S reports a separate paired protocol.
[ADR-020](../architecture/adr/ADR-020.md) requires OFF within measurement error of encode-only.
The 5% criterion compares ON with OFF. No ON trial was run. S repeats the 12-job burst and records its limitations. Keep OFF pending target qualification.

### Candidate player measurements

Repeat the [P procedure](#player-and-accessibility) with fresh accounts. Both engines saved
PLANNING, changed to WATCHING, rated 8.7 and showed both values in Library. The script requested
5.5 s of playback on the first mount and 1.6 s on subsequent mounts before pausing. Actual time can
differ under host scheduling. Firefox reached 9.63 s in the first observation. The same [episode
procedure](#episode-changes) verified a new cue on each of four episodes, three advances and the
question on episode four. The URL still identified episode four 3.3 s after the prompt appeared.

| Browser | Mounts | Enter → loadeddata median ms | K → playing median ms | Waiting events / ms | Dropped / frames | Ended → next URL ms | Successful segment / VTT reads |
|---|---:|---:|---:|---:|---:|---|---:|
| Chrome | 10 | 201.9 | 4.2 | 0 / 0 | 0 / 996 | 3067 / 3075 / 3061 | 63 / 14 |
| Firefox | 2 | 403.5 | 3.5 | 0 / 0 | 0 / 265 | 3072 / 3057 / 3044 | 29 / 6 |

Each browser counted one HTTP error. The matching edge logs show an unauthenticated refresh
401 during bootstrap. Client cancellations (499 at Nginx) are separate. No media error was
recorded. Chrome JS heap after explicit GC before entry and after 1/5/10 unmounts was
4,986,992 / 7,546,372 / 8,781,216 / 9,676,028 bytes. This is +2,129,656 bytes from return 1 to 10.
One document and zero videos remained in each snapshot. Nodes were
293 / 394 / 290 / 290 and listeners 225 / 375 / 358 / 358.
This short sample cannot distinguish retained caches from leaks or bound decoder memory.

### Candidate lab tools

Repeat the [owner-approved tools and safety limits](#approved-lab-runs), installed only in
the lab with the reviewed lock and scripts disabled. Lighthouse 13.9.1 used a temporary desktop
profile, a signed-in user with 25 Library titles and one navigation per route. Final URLs, headings,
successful route APIs and the Hero link or 20 distinct title links matched. Each scored
100 / 100 / 100 for performance, accessibility and best practices. Both flagged source maps
and network dependency chains. Home also flagged forced reflow. See the [focused rule](#library-labels).

| Route | FCP ms | LCP ms | Speed Index ms | TBT ms | CLS |
|---|---:|---:|---:|---:|---:|
| `/home` | 214 | 341 | 251 | 0 | 0.00000 |
| `/library` | 207 | 238 | 250 | 0 | 0.00282 |

Run k6 2.4.0 separately after Lighthouse, 12 seconds at each level, alternating Hero and Library.
No additional benchmark ran alongside the load. All HTTP and content checks passed.
Percentiles aggregate the two routes. These short loopback stages cannot establish capacity.

| VUs | Requests | Requests/s | Median ms | p95 ms | Max ms |
|---:|---:|---:|---:|---:|---:|
| 1 | 22 | 1.80 | 50.92 | 94.26 | 96.42 |
| 2 | 44 | 3.64 | 49.94 | 74.89 | 81.41 |
| 4 | 96 | 7.42 | 31.04 | 83.07 | 89.60 |

### Candidate read measurements

Reuse the [Q definitions](#catalogue-measurements) on the sandbox lab. Confirm that the episode
page contains five items, the first includes the `synopsis` key and the target episode has
a frame descriptor. Use a fresh Library viewer with the same
25 PLANNING, rating and list writes, and one progress save. Restart only the backend, alternating
Home and Library three times each. Keep DB and OS caches. Warm group and individual measurements
each discard five then measure 50. Values are median / nearest-rank p95 in ms. For the three
cold and paired samples p95 is the maximum. Use the historical 20-sample sets separately.

| Group | Cold | Immediate repeat | Warm |
|---|---:|---:|---:|
| Home | 484.14 / 549.68 | 87.22 / 107.95 | 89.22 / 164.41 |
| Library | 683.16 / 691.59 | 100.54 / 125.70 | 65.27 / 136.42 |

For each read, prime it and measure three separate `pg_stat_statements` deltas with the same
20 s idle filter as Q. Three one-second idle controls recorded zero residual calls after excluding four recurring background statements. Counts include session
checks and residual background activity. SQL ranges are minimum–maximum. Methods default to GET.

| Route under `/api/v1` | SQL | Of which session | Warm median / p95 ms |
|---|---:|---:|---:|
| `titles` | 5 | 0 | 18.00 / 47.07 |
| `admin/titles` | 5 | 1 | 23.30 / 49.76 |
| `titles/{id}` | 7 | 0 | 48.62 / 103.44 |
| `titles/{id}/episodes` | 3 | 0 | 35.84 / 54.34 |
| `episodes/{id}` | 6 | 0 | 66.30 / 113.68 |
| `me/continue-watching` | 4 | 0 | 48.26 / 98.09 |
| `home/hero` | 1 | 0 | 15.87 / 81.43 |
| `home/collections` | 1 | 0 | 13.24 / 28.69 |
| `me/recommendations` | 1 | 0 | 14.82 / 38.40 |
| `home/availability?tab=added` | 4 | 0 | 26.92 / 73.89 |
| `home/availability?tab=episodes` | 4 | 0 | 22.42 / 32.41 |
| `me/library` | 5 | 0 | 23.17 / 38.57 |
| `episodes/{id}/images/frame/{version}/w320` | 4 | 2 | 20.07 / 29.75 |
| `POST images/grants` | 2 | 1 | 19.86 / 28.02 |

The viewer and Admin lists use page 0, size 20. Library measures request duration, while Home measures the join of five calls. The frame and grant each use one visible episode.
The viewer and Admin read paths include the changed poster projection. The probes observed 20 items per list, without proving a populated poster on every row. The grouped Home requests exercise the
viewer data used by the changed UI. These group times neither repeat #321's cold search
experiment nor measure a browser paint.

## Definition of Done

| Row | Status | Evidence and limits |
|---|---|---|
| 01 Add and remove from watchlist | PASS | B, W, L. Set PLANNING, change or delete the entry. F-017 follows [ADR-022](../architecture/adr/ADR-022.md). |
| 02 Page the watchlist | PASS | B [LibraryVisibilityApi](../../backend/common/src/test/java/com/vodplatform/common/LibraryVisibilityApiIntegrationTests.java) verifies server paging and visibility for `view=TRACKED` and distinguishes it from `ALL`. Q separately observed 20 of 25 entries on the first page of `view=ALL`. |
| 03 Record viewing | PASS | B, P. The first accepted playback save creates history and moves PLANNING to WATCHING. Opening a paused player is insufficient. |
| 04 Recent history | PASS | B ProgressApi and LibraryVisibilityApi, L P05. Sort by last watch then episode ID descending. Q has one history row, so it cannot prove tie order. |
| 05 Decimal personal score | PASS | B, F, L P05. Range 1.0–10.0, step 0.1. Accept 8.70 as 8.7, reject 8.55. P saved 8,7 through the UI. |
| 06 Update own score | PASS | B ProgressApi and W P04. Repeat PUT changes the caller's single rating. Delete is covered separately. |
| 07 Keep rating statistics private | PASS | B, F and H `36499a7`. No cross-viewer average or count in title responses. Caller-only statistics include empty buckets and hidden-title filtering. |
| 08 Loading, empty and error states | PASS | S [viewer states](#viewer-states-and-image-budgets), F [LibraryPage](../../frontend/src/features/library/LibraryPage.test.tsx), L P05. Retry, empty results, invalid input and focus recovery on controlled responses. See the separate [Library recheck](#library-labels). |
| 09 Library ownership | PASS | B two-user tests, including history, statistics, list contents and membership. H [#331](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/331#issuecomment-7769928526) observed 404 on all five cross-owner list operations. |
| 10 Library unit and integration coverage | PASS | B 66 + 10 + 14, F and L. Includes visibility before paging, stale progress writes and concurrent limits. |
| 11 Postman coverage | PASS | W streaming collection. 14 P03 and 4 P04 requests include tracking, history and rating. |
| 12 Manual add → watch → rate → verify | DEFERRED | P and R reproduced the whole sequence with browser automation in both engines. A human pass of this exact sequence is still unrecorded. |
| 13 Title and episode scope | PASS | B, C and P. Tracking and score stay on the title. Progress and history identify individual episodes. |
| 14 Custom controls, keyboard and always-on Vietnamese text | DEFERRED | C, P, [#249 manual rows](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/249#issuecomment-7765749972) and [#247](#vietsub-and-preview). S retested fullscreen layouts. Dialogue and signs have automated coverage. Target captions and D4 are due after Sprint 9. |
| 15 Viewer, franchise, episodes, similar, personal and editorial data | PASS | R and C real series and two orders, Q similar and collections, H `b4baa36` real Spring/PostgreSQL shelves and `ab00290` Hero and collection through Nginx. The Q personal row is empty. |
| 16 Admission, sandbox, streams and private frames | PASS | W, R, C, Q. H `479e4d6`, `677845e`, `2e9d1c8` preceded consumers. [Stream tests](STREAM-SELECTION.md) at `c3053ae` cover six-channel DTS/TrueHD to stereo AAC. Local opt-in sandbox verified separately. A1 and image qualification remain open. |
| 17 Unified library actions | PASS | B, F, L, W. Status views, hide and watch again, history deletion, watched/unwatched, restart, rating removal, account switch and stale-save isolation. |
| 18 Profile edit | PASS | L M11 and F. H `00a4853` covers two-account stack checks, rename errors and reset boundaries in [Settings](SERIES.md#settings-840). |
| 19 Auto Next | PASS | R, C, P and [series tests](SERIES.md#auto-next-828). Three measured switches per browser then the question. Native fullscreen and one-shot starts checked separately. |
| 20 Speed, PiP, theater and readable Vietsub | DEFERRED | H `faa8a47`, P and #247. S covers small fullscreen viewports. Earlier control behavior passed in its recorded scope. Caption contrast and native fallback on target hardware still need manual evidence. |
| 21 Hero, pinned rows and both availability tabs | PASS | B, F, R, L, Q and [editorial checks](#editorial-and-home). First publish pins one. Both tabs populated via actual publication and READY events. Ineligible cases covered in B and L. |
| 22 Custom lists, statistics and Settings | PASS | B, F, L P-CL2 and M11, Q. H `3177a32` and `36499a7` cover the larger lists and completed-title fixtures. |
| 23 Browse, bulk episodes and franchise order | PASS | B, L M13/P20b/S4, C and [Browse](BROWSE.md). H `1ad7d4f` and `60feae4` cover atomic 200-row drafts, duplicate rejection, part roles and unknown year handling. |
| 24 Prior approval for every screen | EXCEPTION | Owner accepted the gaps after implementation on 2026-12-29 for Sprint 8 only. [Batch A and B](../design/mockups/phase-2/APPROVALS.md) record 7 + 7 screens and F01/F02. [Refinements](../design/OWNER-UI-REFINEMENT-2026-12-17.md) include later implementation acceptance. See the [approval timeline](#manual-acceptance-and-approval-history) for the gaps. |
| 25 Variants within budgets and sandbox uploads | PASS | S [variant and upload evidence](#variant-and-upload-evidence), [#303](#protected-images) and Q. Both sets fit the byte and pixel caps. Poster and backdrop processing used the sandbox. Separate lane remains OFF pending A1. |
| 26 Performance and quality | DEFERRED | [8.33](#performance-and-closeout). Read timings and player samples are available. The label regression was retested. Manual keyboard and caption checks are due after Sprint 9. |
| 27 Merged architecture | PASS | H ADR-016 `b1b9bf9`/`b6baf9f`, ADR-018 `a8bbf59`/`96fddef`/`5ab07c8`, ADR-019/021 `73c0791`, ADR-020 `50e00e4`, ADR-022 `4333c98`/`de41fea`/`5f5c089`/`3af7270`, ADR-015 `a3d52e7`, ADR-013 `2d9169a`/`60b8fe0`. See also `d1cf4078` for the ADR-013 episode summary change. ADR-017 withdrawn under #379. |

## Performance and closeout

| Checklist | Status | Evidence and outstanding condition |
|---|---|---|
| 8.33.1, #307.3 SQL, p95 and cold/warm | PASS | Q and R. Read operations under 8.33, including the [sandbox supplement](#sandbox-supplement). R samples the affected reads and cold starts again. No write latency or production extrapolation. |
| 8.33.2, #307.4 Player measurements | PASS | P, R and [S](#player-and-desktop-lab-after-389). Startup, waiting, frame counters, repeated unmounts and retained heap. Short samples give no long-session guarantee. |
| 8.33.3 Browsers, axe and manual keyboard | DEFERRED | F, L, P, T, R and S. The [Library recheck](#library-labels) clears the original rule. #249 predates caption and control changes. Manual keyboard and D4 evidence are incomplete. The screen reader pass is optional under [NFR-017](../requirements/NFR.md). |
| 8.33.4, #307.5 Lighthouse desktop and k6 | PASS | T and R after dependency clearance, plus the separate S desktop fixture. Authenticated routes and bounded read load in separate runs. JaCoCo remains report-only. |
| #307.1 Each DoD row on final main | PASS | All 27 mapped on the verified main SHA, including four manual deferrals and one accepted exception. Repeat affected rows if main moves before release. |
| #307.2 Chrome end to end | PASS | [S on this main SHA](#chrome-on-the-updated-main). Revalidate if main moves. |
| #307.6 All issues closed with evidence | PRE-MERGE | Verify #247, #303 and #304 closure in #307. See the [milestone audit](#milestone-audit). |
| #307.7 Tag v0.8.0 | PRE-MERGE | Record the tag in #307 only after validating the final main commit and Chrome run. |

## Chrome playback

**Historical runs on `ab00290`.** The [R recheck](#rechecks-after-387) and [S main run](#chrome-on-the-updated-main) use the same driver.

Use [the isolated driver](../../deploy/tests/chrome-playback-smoke.py) from repository root with Chrome
installed and the locked frontend test dependencies present. It builds from the checkout, binds Nginx to
an unused loopback port, uses one-minute access tokens and random project credentials, and removes its own
containers, volumes, network and project images. [The browser test](../../frontend/e2e/chrome-playback.spec.ts)
checks the actual recovered segment interval, progress race and frame advancement. It also publishes a
season, compares viewing and release order, exercises fullscreen and history navigation, and blocks a
reordered unavailable successor. Run one smoke at a time.

| Build and command | READY waits in seconds for five uploads | Playback observation |
|---|---|---|
| Local custom, Chrome 159.0.8154.113, `python -B deploy/tests/chrome-playback-smoke.py --project vod-auth-audit-chrome-p28 --custom` | 38.96, 5.54, 5.35, 5.35, 5.24 | PASS. 90.634 s media in 90.693 s wall, frames 4 → 2,177. Separate J/L checks for 10 s steps. Saved and resumed at 62 s. One successor start. |
| Native Linux CI, Chrome 159.0.8154.112, `python deploy/tests/chrome-playback-smoke.py` | 15.28, 3.33, 3.35, 3.30, 3.34 | PASS. 91.089 s media in 91.165 s wall, frames 4 → 2,189. Saved and resumed at 63 s. Native fullscreen held the countdown. One successor start. |

Both runs used a generated 320×180 24 fps 120 s movie plus 18 s fixtures, authenticated upload,
RabbitMQ dispatch, one worker, private Silo storage, reviewed SIDECAR and Nginx playback. Both decoded
audio with no media error. Segment 14 returned 401, one refresh succeeded during recovery and that same
segment returned 200. Playback crossed its 84–90 s interval. Both builds then set `video.currentTime`
to `floor(current seconds) − 30` and checked the seek. The delayed progress 401 retried successfully.
The later page bootstrap refresh is a separate request. The first local startup failed before upload
during concurrent stack startup. The second run completed and the driver verified zero project resources.
No cause was established for the first historical startup failure.

## Player and accessibility

**Historical baseline on `ab00290`.** See [R](#rechecks-after-387) for the affected checks after #387.

Use the Q series with five published episodes, one per-browser viewer and the custom build. Playwright
drives installed Chrome 159.0.8154.113 and its bundled Firefox 159.0 on Windows. The source pattern is
24 s at 24 fps with generated tone. Each SIDECAR displays `[Âm thử]` on [0, 1) s. No private media.
In a 1280×800 tab sign in, select PLANNING on the title, focus the first episode link and press Enter.
Time keydown to video `loadeddata`. Wait for readyState ≥3, focus the frame and time K to `playing`.
Sample after 5.5 s on mount one and 1.6 s on subsequent mounts. Pause, return through history to the
same document, require zero video elements, then repeat with the same account. After the first return
enter 8,7 by keyboard. On the Library page verify WATCHING and 8,7. This is an automated version of row 12.

| Engine | Mounts | Enter → loadeddata, ms | K → playing, ms | Waiting after start | Dropped / total |
|---|---:|---|---|---|---:|
| Chrome | 10 | 196.8 median (147.4–529.7) | 4.5 median (2.6–5.8) | 0 events, 0 ms | 0 / 1,001 |
| Firefox | 2 | 552, 558 | 19, 5 | 0 events, 0 ms | 0 / 167 |

Use `performance.now()`, count `waiting` while playing outside seeks until the next `playing`, and sample
`getVideoPlaybackQuality()` before each pause. Totals sum per-element counters, including frames decoded
during resume. These short windows exclude deliberate seeks, startup waits and the fault-injected C run.
The second UI action occurs after buffering. Neither timer measures physical display latency.
The second Chrome stack was active during part of this run.

After explicit CDP garbage collection, Chrome `Runtime.getHeapUsage.usedSize` was 5,155,068 bytes
before entry and 7,509,804 / 8,722,824 / 9,708,420 after 1 / 5 / 10 returns. Each check found one
document and zero videos. DOM nodes were 364 / 448 / 348 / 351 and listeners 234 / 249 / 232 / 232.
Heap grew **2,198,616 bytes between returns 1 and 10**. Code loading, query retention and media caches
were not isolated. A second viewer with 1.1 s later samples grew from 7,461,556 to 9,658,240 bytes
over returns 1–10. Three live Blob URLs on the title dropped to zero in Library. With no navigation
the latter page held one document, 214 nodes and 211 listeners over 315 s. Heap went from 9,514,024
to 9,454,368 bytes. Growth on remount merits a longer trace before attributing a leak.
This is JavaScript heap only. Decoded surfaces, process memory and Firefox
heap were not measured. H [#353](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/353)
has the earlier five-navigation control-bar comparison using another fixture.

### Episode changes

Reopen episode one, start with K, seek to 0.15 s and require the cue. Verify it disappears past 1.15 s.
Seek in script to 1.1 s before each real end to avoid resetting the interaction counter with another key.
Check the next route, playback and a fresh cue on each new episode. End episode four with episode five still
playable. Both browsers displayed “Bạn vẫn đang xem chứ?” and stayed on episode four for another 3.3 s.

| Engine | Ended → successor URL, ms | First observed cue positions, seconds | Segment / VTT successes across mounts and switches |
|---|---|---|---|
| Chrome | 3,054 / 3,058 / 3,043 | 0.150 / 0.072 / 0.079 / 0.071 | 63 / 14 |
| Firefox | 3,051 / 3,078 / 3,044 | 0.150 / 0.098 / 0.094 / 0.096 | 30 / 6 |

Cue positions are samples inside the interval. They do not estimate synchronization error. For the
sub-second boundary cases see [#247 evidence](#vietsub-and-preview).

### Accessibility observations

At 0.5 s pause the real video with the cue visible, then run the locked axe-core 4.11.1 on the document
at widths 1280, 390 and 320 CSS px, height 800. For each width and browser the cue box intersected
zero visible player buttons or inputs and the page had no horizontal overflow. Six scans returned zero
violations. All six left `color-contrast` and `video-caption` incomplete.

Compare rendered PNGs against two diagnostic captures with black text fill and white stroke respectively.
Use pixels where each RGB component changed by at least 204 in the expected direction. In the original
image take the minimum linear sRGB luminance of those fill pixels and the maximum for the outline, add
0.05 to each and divide. In width order Chrome gave 8.68 / 8.80 / 8.80 to one and Firefox 8.65 to one
at all three widths. Even the smallest samples had 214 or more core and 97 or more outline pixels.
The first canvas probe was inconclusive. Decode saved PNGs from both browsers in the same Chrome
canvas for these results. This checks one short cue on one frame.
These desktop viewport probes do not close the manual PiP, device, long-cue or system-zoom checks.
The supplementary Chrome navigation received one 503 on a private w320 episode frame when planning
the title. Both browsers also returned 401 on an initial unauthenticated refresh. The original mount
series counted two HTTP errors per browser without recording their paths. The later scans recorded
the paths separately. See [the idle reproduction](#episode-frames-after-idle).

## Catalogue measurements

**Historical baseline on `ab00290`.** See [R](#rechecks-after-387) for the affected checks after #387.

Q ran on Windows with Node 22.22.2, Python 3.14.10 and Docker Desktop Engine 29.9.2 on x86-64 Linux
with 12 logical CPUs and 7.72 GiB VM RAM. PostgreSQL 16.16, development Compose limits, loopback
Nginx, one worker and no production overlay. The service images came from `ab00290`. Use distinct
random throwaway project names and credentials, a fresh database, a random loopback edge port, an empty
env file and the [smoke environment helper](../../deploy/tests/chrome-playback-smoke.py).
Set the lab access TTL to 15 minutes and build the custom frontend. An initial lab setting of
30 minutes was outside the 1–15 minute range and prevented startup. Those projects were removed.
Keep timing data and environment values separate.

1. On the disposable postgres service only, start with `-c shared_preload_libraries=pg_stat_statements`
   and run `CREATE EXTENSION pg_stat_statements`. Use [the development fixture](README.md#development-catalogue-fixture)
   with `python deploy/catalog_fixture.py seed --base-url http://127.0.0.1:<port> --email <test-admin> --count 500`
   or call its `seed_catalog` function as here. Validate 500 published TV seasons, 500 draft episodes and
   1,500 aliases. This differs from the pre-ADR-019 movie seed.
2. Order by slug, add four drafts to the first season, then upload the same synthetic 24 s clip to all
   five episodes and the first episode of the next three seasons. Use the worker driver's
   [review_clip](../../deploy/tests/worker-stack-smoke.py) after each READY, then publish by Admin API.
   Count 500 titles, 8 published episodes and 496 drafts. Publish a collection of the four titles in order,
   verify the automatic first pin, then set the first two titles as Hero entries.
3. On a fresh ROLE_USER account set PLANNING on the first 25 titles, alternate ratings 8.7 and 7.3,
   add all 25 to one list and save 9 s on episode one with the current generation. Use separate admin
   authorization for the editorial and Preview reads. Samples include 2 slides, 1 pin, 1 Continue
   Watching card, 4 additions, 1 update, 1 similar item, an empty personal row and one history entry.
4. Use [CatalogClient](../../deploy/catalog_fixture.py) and fresh loopback HTTP connections.
   Measure from request start through the complete response body with a monotonic clock. Exclude login,
   JSON parsing, readiness and database probes. Validate expected HTTP codes, list/search totals and
   page sizes. For timed binary reads require 200, no-store and the `RIFF` prefix for episode frames
   or `WEBVTT` for subtitles. The separate frame probe and sandbox poster checks verify both `RIFF`
   and the `WEBP` marker at byte offset 8. Use nearest rank
   `ceil(0.95 × n)`, reporting milliseconds. Q uses no load generator or new cache. T is a separate run.
5. For each cold sample authenticate before restarting **only this project's backend**, poll aggregate
   health for UP and then request the group. Keep PostgreSQL and OS caches up. Alternate Home then
   Library for 20 pairs of independent starts. Repeat the group once immediately for comparison.
   Home launches Hero, pins, Continue Watching, recommendations and added together in five threads.
   Time to join includes scheduling and validation. The SPA normally stages some requests. This
   measures an API group. Page rendering is measured separately. Library times the first ALL page of 20 by recent activity.
   After the final restart discard five runs per group and time 50, then do the same sequentially
   for individual operations. The first restart overlapped the separate Chrome smoke teardown.

### Latency and SQL results

Cold and immediate repeat each have 20 samples per group. Warm has 50. Medians average the two middle observations.

| API group | Mode | Median ms | p95 ms | Max ms |
|---|---|---:|---:|---:|
| Home | Cold | 436.02 | 609.84 | 751.34 |
| Home | Immediate repeat | 104.10 | 166.50 | 229.59 |
| Home | Warm | 64.61 | 83.37 | 100.68 |
| Library | Cold | 422.93 | 663.63 | 687.35 |
| Library | Immediate repeat | 85.94 | 109.30 | 111.00 |
| Library | Warm | 54.06 | 90.81 | 93.23 |

For SQL, take before/after deltas of PostgreSQL pg_stat_statements top-level calls for the backend role
and this database around one warmed operation. Use a separate equivalent viewer. Exclude transaction
and connection controls. The initial whole-role count changed even at idle. Discard that count series.
Identify the four recurring background query IDs in a 20 s idle window (two at 20 calls, two at 4 and 2).
Exclude those same IDs, then check three idle controls of one second. Each had zero residual calls.
Count three expected responses per operation, priming each just before measurement. Include fresh
session checks in the total and show them separately. SQL counts refer to requests. They exclude ORM bookkeeping outside PostgreSQL.
A frame warmup returned 503 during the first count run. Preserve the first 31 readings including one
idle control and resume the missing rows with another identically populated viewer. The warmup on
resumption also returned 503. Keep these failures separate from the earlier latency samples.

Sequential warm timings below use 50 requests each. Paths are relative to /api/v1 and use GET unless
indicated. A range shows observed minimum and maximum. Admin paths use an administrator. The four
artwork misses were measured separately after the other routes, using absent version or request IDs.

| Route | SQL | Of which session | Median ms | p95 ms | Max ms |
|---|---:|---:|---:|---:|---:|
| `home/hero` | 1 | 0 | 8.62 | 28.18 | 29.58 |
| `home/collections` | 1 | 0 | 31.53 | 48.88 | 64.22 |
| `home/availability?tab=added` | 4 | 0 | 13.34 | 28.16 | 32.52 |
| `home/availability?tab=episodes` | 4 | 0 | 19.34 | 32.26 | 33.77 |
| `me/recommendations` | 1 | 0 | 10.62 | 17.21 | 32.08 |
| `titles/{id}/similar` | 4 | 0 | 23.79 | 43.95 | 49.69 |
| `titles/{id}/collections` | 1 | 0 | 8.67 | 10.49 | 30.67 |
| `collections` | 1 | 0 | 31.70 | 45.49 | 48.47 |
| `collections/{id}` | 1 | 0 | 29.92 | 45.91 | 47.63 |
| `admin/home-editorial` | 2 | 1 | 7.80 | 22.97 | 31.56 |
| `admin/collections` | 3 | 1 | 11.24 | 23.97 | 30.28 |
| `admin/collections/{id}` | 2 | 1 | 7.44 | 8.15 | 31.31 |
| `me/library (ALL, recent, 20)` | 5 | 0 | 48.43 | 73.47 | 89.00 |
| `me/history (20)` | 6 | 0 | 23.11 | 41.10 | 44.43 |
| `me/ratings (recent, 20)` | 5 | 0 | 35.39 | 49.57 | 62.12 |
| `me/stats` | 5 | 0 | 21.31 | 29.57 | 39.16 |
| `me/lists` | 1 | 0 | 7.43 | 8.52 | 8.85 |
| `me/lists/{id}/items (24)` | 5 | 0 | 40.10 | 60.96 | 71.97 |
| `me/lists?titleId={id}` | 2 | 0 | 7.99 | 21.84 | 28.93 |
| `titles/genre-options` | 1 | 0 | 7.05 | 18.59 | 29.49 |
| `titles/{id}` | 7 | 0 | 35.31 | 52.09 | 62.48 |
| `titles/{id}/episodes` | 3 | 0 | 23.78 | 29.12 | 37.74 |
| `episodes/{id}` | 6 | 0 | 33.94 | 59.70 | 82.87 |
| `episodes/{id}/playback` | 7 | 0 | 14.71 | 25.14 | 38.61 |
| `episodes/{id}/progress` | 3 | 0 | 9.12 | 11.84 | 27.05 |
| `admin/video-assets/{id}/subtitles` | 3 | 1 | 10.30 | 11.63 | 21.46 |
| `admin/video-assets/{id}/preview` | 4 | 1 | 10.24 | 13.84 | 30.61 |
| `video-assets/{id}/subtitles/{rev}/{track}` | 1 | 0 | 10.65 | 13.33 | 26.23 |
| `admin/video-assets/{id}/subtitles/preview/{rev}/{track}` | 2 | 1 | 6.98 | 10.71 | 23.70 |
| `episodes/{id}/images/frame/{version}/w320` | 4 | 2 | 15.15 | 20.02 | 32.38 |
| `POST images/grants` | 2 | 1 | 14.22 | 22.52 | 28.03 |
| `POST admin/images/grants (false)` | 2 | 1 | 8.21 | 22.72 | 29.98 |
| `titles/{id}/images/poster/{version}/p192 (404)` | 2 | 1 | 13.29 | 29.67 | 32.00 |
| `admin/titles/{id}/images/poster/{version}/p192 (404)` | 2 | 1 | 7.88 | 9.76 | 33.43 |
| `admin/titles/{id}/images/poster/jobs/by-request/{key} (404)` | 2 | 1 | 9.80 | 18.78 | 28.41 |
| `titles (20)` | 5 | 0 | 41.11 | 57.96 | 70.09 |
| `POST search (20)` | 4 | 0 | 41.00 | 60.25 | 71.62 |
| `POST search/suggestions` | 1–2 | 0–1 | 12.81 | 23.47 | 34.81 |
| `me/continue-watching` | 4 | 0 | 13.73 | 31.30 | 59.12 |

[Issue #321](CATALOG-COLD-START.md) used 30 cold starts per endpoint under 1 CPU and 768 MiB
with a movie fixture. Its extracted build measured 1,144.04 ms list and 1,200.79 ms search at p95.
The [current target](../requirements/NFR.md#mvp-performance-targets) is 1,500 ms for those cold requests
and 1,000 ms for ordinary list/search. It does not impose either cold bound on Home or Library.
Q does not repeat that capped comparison. A1 still belongs to #124. Do not infer a cache requirement.
For the larger ADR-022 fixtures see H `36499a7` (statistics p95 16.37 ms, 100 samples, 300 completed
titles) and `3177a32` (50 lists 44.30 ms, 100-item page of a 1,000-title list 37.26 ms).


### Sandbox supplement

The base stack leaves artwork processing off. For positive artwork reads, use the same SHA and
500-title seed in a second isolated project with [the sandbox overlay](../../deploy/docker-compose.sandbox.yml),
the same PostgreSQL setup and `WORKER_IMAGE_LANE_ENABLED=false`. Give the first two titles one
published franchise in order (MAIN, SIDE_STORY). Upload one synthetic 12 s episode on the first,
review the cue as above and publish. READY took 3.94 s. Upload two generated 640×960 RGB PNGs
(118,610 bytes apiece), one on each title, with separate admins and request keys. Both returned
202 then SUCCEEDED. The second admin received 404 on the first job. Measure status for that admin's
own second job and read the first title's current poster. Use the approved asset for the Preview
playlist and first transport segment. Require no-store and valid signatures on binary responses.

Repeat the sequential method with five warmups, 50 timed requests and three SQL deltas per row.
The 20 s idle control identified five background IDs for capacity, encoding and image jobs. Three further one-second controls had zero
residual calls. One setup GET for the viewer poster returned 503 before a successful retry.
Exclude setup from the warm series. See [poster behavior after idle](#episode-frames-after-idle). HLS paths are absolute. The two tables provide 2,700 warm
timings and 162 SQL deltas over 54 scenarios, including four negative cases and reference reads.
The read scope follows 8.33. It excludes mutations, unshipped routes, variant permutations and
external capacity testing. The two fixtures have different publication counts and service warmup.

| Route | SQL | Of which session | Median ms | p95 ms | Max ms |
|---|---:|---:|---:|---:|---:|
| `titles/{id}/images/poster/{version}/p192` | 4 | 2 | 53.87 | 116.42 | 130.11 |
| `admin/titles/{id}/images/poster/{version}/p192` | 4 | 2 | 12.37 | 26.74 | 31.89 |
| `POST admin/images/grants (true)` | 2 | 1 | 6.55 | 7.40 | 19.95 |
| `admin/titles/{id}/images/poster/jobs/by-request/{key}` | 2 | 1 | 6.16 | 7.71 | 30.73 |
| `admin/video-assets/{id}/vietsub-review` | 2 | 1 | 7.65 | 24.17 | 31.49 |
| `/hls/admin/video-assets/{id}/master.m3u8` | 2 | 1 | 9.60 | 10.90 | 33.11 |
| `/hls/admin/video-assets/{id}/segments/{name}` | 2 | 1 | 13.27 | 16.56 | 28.03 |
| `franchises/{id}` | 5 | 0 | 12.47 | 33.67 | 38.57 |
| `admin/franchises/{id}` | 6 | 1 | 24.09 | 43.28 | 59.66 |
| `admin/franchises` | 2 | 1 | 8.29 | 9.75 | 25.04 |
| `admin/episodes/{id}` | 3 | 1 | 7.80 | 9.03 | 18.70 |
| `admin/titles/{id}/episodes` | 4 | 1 | 9.37 | 10.54 | 32.31 |
| `admin/titles/{id}` | 8 | 1 | 25.46 | 36.89 | 45.97 |
| `admin/titles (title, 20)` | 5 | 1 | 23.81 | 28.99 | 58.42 |
| `users/me` | 1 | 0 | 6.76 | 8.73 | 20.31 |

## Approved lab runs

**Historical baseline on `ab00290`.** See [R](#rechecks-after-387) for the affected checks after #387.

On 2026-12-28 the owner authorized both tools for the isolated lab subject to dependency review.
The coordinator cleared the versions below before execution. Neither is a project or global install.
Only filtered results are reported here. No cloud output, usage reporting or automatic extension download.
JaCoCo stays report-only. These lab observations do not establish field performance or capacity.

### Lighthouse desktop

Use [GoogleChrome Lighthouse 13.9.1](https://www.npmjs.com/package/lighthouse/v/13.9.1)
(Apache-2.0, GitHub OIDC provenance checked in the review). The reviewed lock had zero install scripts
and a clean audit at review time. In an isolated tool directory with Node 22.22.2 run
`npm ci --ignore-scripts --no-audit --no-fund --prefer-offline`. Use the library with its desktop
config and Puppeteer Core 26.3.0. Launch installed headless Chrome 159.0.8154.113 through a pipe
with an ephemeral profile, background networking disabled and non-loopback name resolution blocked.

Use Q after all API and player measurements with a new viewer and the first 25 titles in PLANNING.
Sign in via the UI, wait for the Hero and retain session storage (`disableStorageReset`).
Navigate once each to Home then Library. Check both Lighthouse final URLs and the live URL against the
target, require the Vietnamese H1, a 200 from Hero or Library, and one Hero link or 20 distinct
title links. All guards passed. Desktop simulation used 1350×940 at 1×, 40 ms RTT, 10,240 Kbps
and 1× CPU. This is a signed-in, primed profile with generated fallback art.

| Route | Performance / accessibility / best practices | FCP ms | LCP ms | Speed Index ms | TBT ms | CLS |
|---|---|---:|---:|---:|---:|---:|
| `/home` | 100 / 100 / 100 | 181 | 339 | 268 | 0 | 0 |
| `/library` | 100 / 100 / 100 | 206 | 239 | 265 | 0 | 0.00271 |

Both runs flagged source maps and network dependency chains. Home also flagged forced reflow.
Scores mask a Library finding. See [the label check](#library-labels).

### k6 read load

Use the [Grafana k6 v2.4.0 Windows amd64 archive](https://github.com/grafana/k6/releases/tag/v2.4.0)
(AGPL-3.0). SHA-256 before extraction matched
`aaa90b3afc336faf90172c7addf45c4f41305f6f188e3d564f79466e80ac68e3`.
Run the portable binary with a clean environment, empty local JSON config,
`--no-usage-report`, `K6_AUTO_EXTENSION_RESOLUTION=false` and no external modules.
Use only loopback Nginx and one new disposable viewer shared across VUs with the same 25 entries.
Run each level separately for 12 seconds after Lighthouse with no other test traffic. Finish the current
iteration, pause one second between levels. Each VU alternates GET Hero and the first Library page as in Q,
sleeping 0.5 s after each read. Disable redirects. Abort on a non-200, unexpected response (expect
1–5 slides and 20 entries), duration over 1,500 ms or 2 s timeout. This is a local safety cutoff.
The reported k6 `http_req_duration` aggregates both routes and excludes connection setup.
Use its built-in percentiles here.

| VUs | Checks passed / requests | Requests/s | Median ms | p95 ms | Max ms |
|---:|---:|---:|---:|---:|---:|
| 1 | 24 / 24 | 1.90 | 23.87 | 46.16 | 62.10 |
| 2 | 48 / 48 | 3.77 | 27.83 | 66.70 | 74.90 |
| 4 | 96 / 96 | 7.54 | 27.80 | 66.76 | 89.78 |

No HTTP failures in 168 requests. No writes during the measured stages, streaming load, distinct-user
contention or sustained soak. No simultaneous browser or SQL measurements.

## Milestone audit

Read the [issue list](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues?q=milestone%3A%22Sprint+8+-+Library%2C+Player+Core+and+Viewer+UI%22)
with `gh api 'repos/Duyphanb/Self-hosted-VoD-Platform/issues?milestone=7&state=all&per_page=100'`,
excluding pull requests. Check the task lists and closeout comments, then match those claims to the
merged tree, tests and the rows above. For the first 18 closed issues, the next table groups 129 checklist entries in issue order. The six checks for the nineteenth, [#306](#editorial-and-home), follow separately.
Each range carries the recorded acceptance outcome and evidence for that slice, including five
superseded entries. This is a historical closeout audit. It does not assert that every old migration,
hardware or UI test was repeated. The Library recheck is recorded separately.

| Closed issues | Evidence checked and limits |
|---|---|
| [#299](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/299#issuecomment-7491329676) 1–4, #327 1–5, [#341](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/341#issuecomment-7723286398) 1–5 | PASS H `f064f8d`, `96fddef`, `5ab07c8`. Scope, amendments, [approved screens](../design/mockups/phase-2/APPROVALS.md) and D14. Follow deferred. Superseded 8.4 and 8.25 are excluded. |
| [#130](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/130#issuecomment-7522821156) 1–6, #329 1–5, #336 1–5 | PASS H `4333c98`, `de41fea`, `3af7270`. ADR-022, ownership, decimal amendment, [HTTP contract](../architecture/API-CONTRACT.yaml). |
| #300 1–8, 10–15, 17–30, #301 1–6, [#331](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/331#issuecomment-7769928526) 1–14, #131 1–6 | PASS B, F, W, L, P, Q and H `513902f`, `36499a7`, `19f231f`, `3177a32`, `f660809`, `00a4853`. #331 has a UI closeout comment. See rows 01–13, 17–18, 22. |
| #300 9, 16, 31–33 | DEFERRED from scoring. Struck through in the issue. Use the replacement migration and decimal rules. Site-wide rating summaries were superseded. |
| #301 7 | PASS F and R for the covered keyboard and accessible-name checks, including the [Library recheck](#library-labels). Retain the original translation and layout scope. Manual checks remain separate. |
| #190 1–6, #302 1–6, #199 1–4 | PASS H `479e4d6`, `677845e`, `2e9d1c8`, `c3053ae`, `50e00e4` and W. Local admission and sandbox, stream fixtures and image design. Target sizing and #303 are separate. |
| [#249](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/249#issuecomment-7765749972) 1–5 | PASS H `faa8a47`. Owner recorded Chrome and Firefox keyboard-only, UniKey, Windows Vietnamese, PiP and 200% checks on 2026-12-16. Predates ADR-019 captions and the #387 speed, keyboard and PiP changes. |
| [#305](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/305#issuecomment-7880967925) 1–6 | PASS B, F, L and H [recommendations](RECOMMENDATIONS.md) and [first availability](FIRST-AVAILABILITY.md), [R4 review](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/348#pullrequestreview-6346011954) at `a3d52e7`, `02e6a55`, `7b18862`, `b4baa36`, `b1e41ef`, `3534e30`. Pre-S5 only. Live activation checks stay with #371. |
| #323 1–3, #325 1–4 | PASS H `5a0b3ce`, `e0e550e` and W. Skeleton Maven cache and Sprint 7 Newman plus Admin reads. No guarantee against future registry throttling. |
| [#381](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/381#issuecomment-7939785340) 1–5 | PASS H `9429202`, [research index](../INDEX.md#yuumé-research-and-planning). Research provenance only. |

The original snapshot had unticked boxes on #130, #299, #331, #341 and #381.
Their linked comments supplied the evidence. Later checklist updates on closed issues or
merged PRs record retrospective reconciliation. They do not establish what was checked
at merge time or when a screen was approved.

The [documentation index](../INDEX.md) and [ADR register](../architecture/README.md)
now distinguish the Sprint 8 deliveries from deferred checks and future work. Current-only
Preview and sidecars shipped in #384 and #385, including ADR-018 D7 support in #385.
P26 shipped in #386. #387 updated PiP, review and the 2.5 s Hero. The [D4 checks](#vietsub-and-preview)
are due after Sprint 9. S5 (#371) and markers (#377 and #378) remain separate. For Library, compare
#334 and #340 for #300, #352 for #301, and #342 and #354 for #331. The #367 native countdown,
#370 availability tabs and #374 post-encode frame delivery were already recorded.
The four issues open at inspection are mapped below and in [#307](#performance-and-closeout).
The local acceptance evidence now covers all listed #303 and #304 rows. Their GitHub
checklists and closure are separate actions. #247.4 still needs human evidence.
Interpret their older wording through the frozen ADRs. The row numbers below follow the original
checklists in order, with ranges sharing one verdict.

### Protected images

[#303](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303) spans 8.19–20 and 8.31–32.
Use [the image test procedures](IMAGES.md), B ImageServing, W and L P11 plus
[ADR-020](../architecture/adr/ADR-020.md). H `1384f90`, `c825ab7`, `246b5f9` are the serving,
frame and upload merges. [#374 closeout](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303#issuecomment-7901425650)
records the frame sample. [#375](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/375)
distinguishes sandbox evidence from deployment readiness.

| AC | Status | Evidence and limit |
|---|---|---|
| 1 Private serving | PASS | B and H. Signed out 401, hidden or DRAFT 404 on viewer routes, role recheck, no-store. Q exercised private w320 bytes and a grant. Direct Q returned 401 signed out and 404 for the current version under a DRAFT episode or a mismatched version. All three used no-store. |
| 2 Blob revocation | PASS | L P11 pagehide and missed logout, F image cache tests, H P26 logout. Session and admin/viewer scopes stay separate. |
| 3 Bounded reads | PASS | F and H. 8 MiB, 64 entries and four browser transfers, joined reads and discarded results. Peak four Silo reads in the editorial fixture. See the pre-merge five-tab comparison and the R fetch probe. Pool tail latencies remain open. |
| 4 READY and black openings | PASS | W [post-encode checks](IMAGES.md#post-encode-integrity-and-variants-820-and-832), H `c825ab7`. Optional frame failure preserves READY. Corrupt HLS fails integrity. The blinded D4 decision below retains T1. |
| 5 Cost and frame restore | PASS | H local scope. Two 617.52/628.04 s Morevna sources, 208 segments, six matching WebPs. 5,251.06 s per media hour including 374.12 s integrity and 14.91 s frames, excluding queue and storage. Cold restore of 281 objects and 182 history rows in 11.638 s. Production backup and full queue recovery unverified. |
| 6 Upload rejections and DRAFT | PASS | B, L and H `246b5f9`. Invalid type, truncation, animation, dimensions and 8,454,144-byte envelope plus one tested. Private Admin preview only. H #386 real sandbox poster and backdrop. Q sandbox processed two synthetic posters and rejected a different admin’s job lookup. |
| 7 Unchanged speed with separate lane off | PASS | [Paired OFF workload](#serialized-video-and-artwork). Active p50/p95 and throughput stayed within the predeclared local repeat margins in both pairs. The 12-job burst exposed longer artwork waits. No ON or target-capacity claim. |

H selected 280 variants at Q85 in 1,120 trials across 30 adapted posters, 20 backdrops and 30 frames
from two sources. Four amd64 color comparisons differed by at most 2/255. The owner scored nine blind comparisons with four T1 wins, two T2 wins, one tie and two
both poor. Retain T1 under D4. The [idle failure and recheck](#episode-frames-after-idle)
are separate from the remaining D6 pool p95/p99, representative media-hour distribution,
resource and target recovery checks.

### Viewer and Auto Next

[#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304) covers 8.11–12 and 8.28.
Reproduce with L P20b, S4, M7 and P22, F
[HlsPlayer tests](../../frontend/src/features/player/HlsPlayer.test.tsx), B CatalogAdministration,
C and P. See [series verification](SERIES.md) and [ADR-018 D10](../architecture/adr/ADR-018.md#d10-auto-next-issue-828).

| AC | Status | Evidence and limit |
|---|---|---|
| 1 Layout approval and every state | PASS | [Approved A/B layouts](../design/mockups/phase-2/APPROVALS.md) for the original brief. [S](#viewer-states-and-image-budgets) covers loading, empty or unavailable, and error states across all three required desktop widths. Row 24 records the timing exception for later revisions separately. |
| 2 Type and expected count | PASS | H `2d9169a`, `60b8fe0`, `60feae4`. [ADR-013](../architecture/adr/ADR-013.md), API, V19 and B. Planned count creates zero episodes. |
| 3 Real data and row isolation | PASS | Q, L delayed and failed rows, retry, empty and focus transfer. B and [Browse](BROWSE.md) exercise server filtering, ordering and paging. |
| 4 Shift and first viewport budgets | PASS | [S](#viewer-states-and-image-budgets). No full Chrome case exceeded 0.1, no sampled geometry changed across image delivery, and both first view and next slide fit their separate budgets. Firefox geometry only. No field percentile claim. |
| 5 Immediate successor | PASS | B, C, F. Two playable episodes and a blocked third. A changed or unready immediate successor cannot be bypassed. |
| 6 Publish and navigate a series | PASS | R and C real Admin publication, franchise orders, episode grid, playback and a blocked reorder on both builds. |
| 7 Default on and remembered opt-out | PASS | L P22, M11 cross-tab disable and F preference tests. Browser storage failure is scoped to the tab. |
| 8 Real end only | PASS | F 90% and ended-save tests, P actual video end. No transition at completion threshold. |
| 9 No implicit double start | PASS | F covers reload, POP, stale nonce, identity and retry. C checked single start, history, paused deep link and retry. |
| 10 Hold and cancel once | PASS | F both modes, L P22 and C fullscreen. Three seconds, focus hold, Escape and cancellation preserve preference. |
| 11 Recheck access and asset | PASS | F delayed recheck and changed asset, C blocked reorder. |
| 12 Stay within title and report finale accurately | PASS | B and F distinguish the last available episode from all watched, including an unwatched prior episode. |
| 13 Autoplay denied | PASS | L P22 manual button over video at 320 CSS px with controlled denial. |
| 14 Still watching | PASS | P and R recorded three consecutive advances per browser, then the question and no further navigation for 3.3 s. F covers reset by interaction and no extra save. |
| 15 Logout | PASS | F sign-out retires pending countdown and switch. |

### Vietsub and Preview

[#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) covers 8.9–10 and 8.30.
Use [ADR-019](../architecture/adr/ADR-019.md), [the security rules](../architecture/SECURITY.md),
B, C, F, L and P. H [#384](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/384)
at `df4c190` and [#385](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/385)
at `24e1d5c` contain the API and playback deliveries.

| AC | Status | Evidence and limit |
|---|---|---|
| 1 ADR and contracts | PASS | H `73c0791` (#380) records approval and the affected frozen contracts. |
| 2 Admin, validation and rights | PASS | B, F and H P17 edge. Admin check before parse, SRT/VTT parsing, size and UTF-8 negatives, unchanged rejected data, scoped review and invalidation. The frozen grammar permits safe i/b/u. Blanket markup rejection in the older issue is superseded. |
| 3 Visibility and isolation | PASS | B, C, H and P. DRAFT/archived, signed-out, stale attempt/revision and hidden content tested. Current READY only. Preview has separate authorization and no viewer history. Future S5 activation is excluded. |
| 4 Caption sync and manual rows | DEFERRED | S retested the fullscreen waiting layout and exit. P and R sampled dialogue on actual episode changes and H boundary, pause, reload, speed, resume, forced signs, HARD, PiP and keyboard cases. Complete the target checks below after Sprint 9. |
| 5 Authenticated HLS | PASS | B 15 HLS and 21 playback tests, C recovery through decoded media, F/L retry, revision and session budgets. |

H P17 ran the opt-in liveEdge check separately. P18 used Windows Chrome 159.0.8154.113 and Firefox
Nightly 159.0, generated HLS, fixture responses and isolated profiles. Native and custom each passed
34 player cases. Eight real-media fixture runs included [1001, 2001) and [28750, 29000) ms boundaries.
In an earlier desktop timing sample 8 of 4,255 observations differed near cue edges by at most 37 ms.
Historical Chrome Document PiP measurements found a minimum 18.34:1 over 8,450 glyph-core and
outline pairs. Firefox standard PiP controls the caption background. These results do not verify
target-device playback, native fallback and captions across the supported window sizes. Recheck the
actual keyboard, focus, fullscreen, contrast and caption paths on the target. **DEFERRED** per owner
for P18 mobile and system zoom. Four long lines at 320 CSS px and 200% text required scrolling.

**Accepted P3 observation.** In the Preview fixture return dialogue 503 and forced 403, then reverse
their response order. The UI stops but one extra GET can follow. H `24e1d5c` recorded no write or
viewer effect. Keep it as an accepted residual issue. A separate change could cancel the obsolete retry.

### Editorial and Home

[#306](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/306) covers 8.15 and 8.27.
Use [ADR-021](../architecture/adr/ADR-021.md) and the [editorial reproduction steps](EDITORIAL.md).
B, F and R check #387. S rechecks Home after #389. [Closeout](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/306#issuecomment-8185468809) recorded #306 as closed. H #386 uses the earlier 0/4/500-title
PostgreSQL fixture, the UI matrix and a sandbox stack with four synthetic approved movies.

| AC | Status | Evidence and limit |
|---|---|---|
| 1 Lifecycle and 0–3 pins | PASS | B Admin and Viewer. Draft, publish, archive and restore to draft, first default pin, explicit zero and up to three. Hide below four visible titles. Q observed one pin at four. |
| 2 Ordered Hero | PASS | B, F and R. Up to five playable entries, viewer-specific targets, 2.5 s rotation plus up to 1 s for a pending image, Browse fallback, pause, focus and reduced motion. No HLS prefetch. The previous four-second baseline has been superseded. |
| 3 Locking | PASS | B 11 Admin tests. Role checks, concurrent revision and withdrawal conflicts, retries and rollback on third failed attempt. #288 remains separate. |
| 4 Count after visibility | PASS | B 8 Viewer tests cover hidden members at multiple positions, 0/1/3/4 visible and retained order. A published empty series shell can count. Hero still requires playback eligibility. |
| 5 Protected art | PASS | L and H. Authenticated variants, generated poster or gradient on failure. #386 sandbox Chrome decoded 74 frames from Hero, five segments and one VTT. |
| 6 Fixed statement count | PASS | H 15 MockMvc observations, one catalogue statement plus one uncached session check and zero object reads for each. Q checks warm route counts. |

**F-031.** [Home stability](EDITORIAL.md#home-stability) reports 11/13 Chrome cases above 0.1 on the
earlier baseline and 0/13 on the P26 v3 fixture. Peak 0.37945 → 0.02563 (390 px, doubled text on v3).
v4 changed Hero and its test, with 20 focused browser cases. The v3 matrix was not rerun as v4.
The historical 0.12878 with images off at `3534e30` is a separate observation. L and F recorded
zero on the tested Home case. Firefox lacks the Layout Instability API, so its printed zero
is **unavailable**. These sums exclude recent input. These lab observations cannot establish field percentiles.
H Chrome at 1440 transferred 277,566 bytes for the current backdrop and six posters, within the
1,024 KiB first-view budget. The next slide used 176,190 bytes of its separate 450 KiB allowance
under [ADR-020](../architecture/adr/ADR-020.md). H used intercepted API data with Silo artwork.
Q Home group timings cover metadata only.


## Findings and follow-up

### Library labels

**PASS on R for the focused rule.** Chrome 159.0.8154.113, 1350×940, 20 links. Repeating the same
axe-core rule on a new signed-in profile returned zero violations and zero incomplete checks.
None of the 20 links had the original title-only mismatch. This does not establish a full WCAG pass.

**Historical failure on T.** Repeat the Lighthouse Library setup. In a separate clean profile
at 1350×940 wait for 20 rows and explicitly run axe-core 4.11.1 with only
`label-content-name-mismatch`. All 20 title links were flagged. Each
[Library row](../../frontend/src/features/library/LibraryPage.tsx) used the title alone while
the link also displayed the content type and year. Voice users may have trouble targeting a row by its
full visible label. Verify what counts as the label with speech input and the accessibility tree before
making a WCAG finding. The player scans above target a different document and rule set.

### Episode frames after idle

**Candidate evidence.** The [image reader](../../backend/common/src/main/java/com/vodplatform/common/storage/ImageReads.java)
now has a dedicated pool of up to five idle connections with a 20 s idle lifetime.
The historical pre-merge comparison (H, `ab00290` plus the two-file image reader and test
patch incorporated in #387) went from 6/22 failed GETs to 0/22.
Its five-tab run observed up to four transfers per tab, 20 across tabs, 60 actual GETs
and zero remaining URLs after logout. An isolated cold PostgreSQL and object-store restore
took 22.497 s to resume service. The run including queued work and six matching WebPs
took 138.75 s. There was no replay on the observed restart. These checks do not simulate
a production incident or establish IAM, crash recovery or target throughput.

On R, use a fresh authenticated viewer and the current p192 poster and w320 episode frame.
For each resource fetch twice, leave it idle for 36 s, then repeat twice. Both first reads
after the gap returned 200 (22.5 and 35.0 ms). All four responses per resource matched
the original WebP digest, 1,926 and 5,554 bytes respectively. The Admin poster bytes matched.
Signed out on the viewer poster returned 401, a viewer on the Admin poster 403 and an invalid
frame version 404. Every response checked carried no-store. Pre-merge integration testing for #387 also
observed poster and frame success after 36 s. A short clean run cannot exclude recurrence.

**Historical intermittent failure on Q.** On Q read the current w320 frame of episode one with a valid
viewer session. The same 5,554-byte WebP returned 200 at gaps of 0, 2, 12 and 25 s. After each of
two 35 s gaps the first GET returned 503 in 13.9 and 37.2 ms. Immediate repeats returned 200 in 17.6
and 80.4 ms. All responses used no-store. Five quick title visits per browser returned 15/15 frames
each. In Chrome go back to Library, wait 36.5 s and reopen the title. One of three initial reads failed
on the first visit and two on the second. The last retry responses arrived at
1,419 and 1,352 ms from navigation. After 5.4 s all three Blob images were in the DOM and the
episode link was visible. The old observations alone did not identify the underlying failure.

The second sandbox poster showed the same pattern. Its first published read and two reads after
36 s gaps returned 503. Each immediate repeat returned a 1,926-byte WebP. Signed out returned 401
and a viewer using the Admin path got 403. Set the second title to DRAFT and replay the same version.
The viewer path returned 404 for both roles. The Admin path returned 200 for the admin. Viewer and
Admin grants returned false and true respectively. All tested poster GETs used no-store.
See `protect.log`. These denials are distinct from the availability failures.

### Three priorities

1. **Playback and layout.** Keep the M6 and M7 regression checks. Investigate the dropped
   frames and retained heap with longer, matched sessions and controlled host load. Include
   the short fullscreen layouts and real caption timing in both engines.
2. **Desktop acceptance after Sprint 9.** Record one complete watchlist journey and the remaining D4 matrix
   on identified devices. Check speech targeting and focus after the Library changes. Keep
   approval gaps separate from new test results. The small Admin filter-reset observation
   can be tracked separately from release blockers.
3. **Encode and playback capacity.** Instrument queue delay, ingress, memory, object reads
   and long-session playback on the target profile. Keep image processing serialized while
   collecting the paired trials. Retain the OFF configuration if resource or playback limits fail.

Lab scripts, profiles, generated media and raw measurements stay outside version control.
Reproduce with the linked repository drivers, fixture definitions and measurement procedures above.
