# Editorial collections and signed-in Home verification

[ADR-021](../architecture/adr/ADR-021.md) governs #306. This is local implementation evidence
against base `24e1d5c51b57d79a7c382e4edb1e5100a1ec7e85`. The guest landing page is unchanged.
The measurements below describe specific fixtures. Repeat the release checks against final main for F-031.

## Database and API

Run in `backend` with JDK 21 and Docker available to the existing PostgreSQL Testcontainers harness.

```sh
mvn -B -ntp -pl common -am test -Dtest=EditorialUpgradeTests,AdminEditorialIntegrationTests,ViewerEditorialIntegrationTests -Dsurefire.failIfNoSpecifiedTests=false -Dlogging.level.com.vodplatform.catalog.editorial.viewer=DEBUG
mvn -B -ntp -pl common -am test -Dtest=PostgresMigrationTests,MultipartRouteFilterTests,CatalogWriteRetryTest,CatalogWriteRetryTransactionTest -Dsurefire.failIfNoSpecifiedTests=false
```

- D1. Rehearse [V30](../../backend/common/src/main/resources/db/migration/V30__editorial_collections.sql)
  on populated V29, preserve the existing user and title, check restrictive references and position
  bounds. Compare a fresh Flyway database to the committed schema snapshot. The local run used
  PostgreSQL 16.15, disposable databases and no existing application volume.
- D2. The Admin suite exercises the HTTP filters, fresh role checks, validation, revision conflicts,
  draft edits, first publication, unpinned orders, swaps, archive and restore to draft with the
  previous slot occupied. Use two connections and barriers for competing writes and withdrawal.
  A test trigger forces SQL states `40001` and `40P01`. The third failed attempt rolls back.
- D3. The viewer suite checks each projection against OpenAPI. Exercise publication, withdrawal
  between reads, hidden members at either end and in the middle, 0/1/3/4 visible members,
  0–3 pins, paging, covers and chips. A published empty series shell can count. Hero still requires
  a playable episode. A real draft Preview info request leaves no viewer activity or recommendation
  signal. Exercise 0–5 slides, resume, replay, a blocked immediate successor and a later ready episode.
  That later episode must never replace the blocked one.
- Each of 15 MockMvc reads below issued one catalog statement plus one uncached session check
  and made zero object reads. The two Home metadata requests add two catalog statements.
  Detail and chips return 404 when the subject is absent. The other samples return 200.

### Local query measurements

The fixture grows from empty to four and 500 approved movies with posters. At 500 it groups
members into 200/200/100 and uses five Hero backdrops. Each cell shows HTTP elapsed ms, response
body bytes and a separate `EXPLAIN (ANALYZE, BUFFERS)` execution in ms. HTTP includes framework
and test validation overhead. The plan runs after the request. These single observations are
sensitive to planner statistics, warmup and concurrent work.

| Read | Empty | Four | 500 |
| --- | ---: | ---: | ---: |
| Directory | 116.2 / 49 / 4.2 | 100.5 / 1062 / 9.3 | 323.5 / 3096 / 324.8 |
| Detail | 15.6 / 173 / 1.7 | 137.9 / 3360 / 13.2 | 292.1 / 12383 / 278.0 |
| Chips | 17.7 / 163 / 1.4 | 34.8 / 109 / 1.1 | 16.0 / 109 / 2.1 |
| Pins | 78.9 / 2 / 2.5 | 112.6 / 2341 / 8.6 | 393.4 / 20590 / 527.2 |
| Hero | 17.4 / 2 / 1.1 | 77.2 / 1517 / 7.8 | 79.1 / 1896 / 18.9 |

Check actual rows and loops with both fresh and stale statistics. Initial broad joins repeatedly
evaluated release eligibility. On the final fixture, the selective chips and Hero plans probe
one and five review rows respectively. The batch queries still process up to 500 members.
Pins were the most expensive read in this sample. No production throughput claim follows.

## Browser verification

Use Node 22.22.2 and the locked frontend dependencies. From `frontend` run the build, lint and
the focused suites. Run the application tests with the existing E2E fixture server on loopback.

```sh
npm run build
npm run lint
npm test -- --maxWorkers=1 src/features/admin/AdminEditorialPage.test.tsx src/features/editorial src/features/movies/homeAvailability.test.tsx src/features/movies/discovery.test.tsx src/features/movies/imageCache.test.ts src/features/movies/components/ProtectedImage.test.tsx src/features/movies/components/PosterArt.test.tsx src/features/movies/components/MovieCard.test.tsx src/features/movies/pages/MovieDetailPage.test.tsx src/app/AppRoutes.test.tsx src/features/progress/continueWatchingQueries.test.ts src/features/progress/continueWatchingApi.test.ts
npm run test:e2e -- e2e/editorial.spec.ts e2e/adminEditorial.spec.ts
```

- Verify real keyboard order, focus after reordering, accessible control names and axe checks.
  Verify that the Admin count excludes an unavailable movie still listed in Browse and includes
  a published empty series shell. Test independent retries, keyboard focus through an empty
  or successful response, directory and member paging, chip links, Back, image withdrawal and
  denied playback. Confirm that the selected availability tab remains usable with a slow Hero.
- Check a fresh four-second turn, at most one extra second for pending art, immediate manual
  navigation, hover, focus, explicit play, hidden documents and live reduced-motion changes.
  Reordering or withdrawing a manually selected slide must clear its old live announcement.
  Keep the user's pause across failed and empty responses until explicit Play. Measure the
  indicator center at 320 and 390 CSS pixels.
  Timer and visibility transitions use controlled clocks and DOM events. No video prefetch.
- With a signed-in session and an offline browser, let every Home read reach its own error
  state. Check that reconnect refreshes the query-backed rows and that the personal shelf
  can be retried separately. The offline test controls TanStack's online manager and fetch.
- The local matrix used Chrome 159.0.8154.113 and Playwright Firefox 159.0 on the baseline and
  candidate builds. Use the same signed-in fixture in both builds. Delay one Home response at
  a time by 670 ms, including the two new responses on the candidate. Mix empty and failed rows,
  omit image descriptors, fail images, delay WebP by 410 ms and return decodable images.
  Record the first visible region bounds and time, shifts without recent input and their nodes,
  image requests, Blob creation and revocation. Sign out at the end of each case.
- Browser API responses were intercepted fixtures representing the visible subset of empty,
  small and 500-title catalogs. A local adapter fetched the WebPs from a disposable Silo instance.
  Spring and PostgreSQL were tested separately. The matrix does not exercise Nginx, the full
  authenticated image proxy or upload, transcode and HLS playback together.

### Home stability

Chrome sums below exclude recent input. Firefox did not expose Layout Instability entries.
Check geometry, focus and viewport overflow there. The zoom case models 1280 × 900 at 200%
using 640 × 450 CSS pixels and DPR 2. Also double the root text size independently.
Separately compare disposable browser profiles with native zoom set to 100% and 200% and
viewport emulation disabled. The candidate's Chrome width changed from 1264 to 632 CSS pixels
and Firefox from 1280 to 640. In both, DPR went from 1 to 2 with no horizontal overflow.
Also check long titles across 13 widths with 100%, 150% and 200% text in both engines.
Screen reader testing remains a manual check.

| Scenario | Baseline Chrome | P26 Chrome |
| --- | ---: | ---: |
| 1280, loaded images | 0.00413 | 0 |
| 1440, delayed Continue Watching | 0.08105 | 0 |
| 320, slow images and Hero | 0.30216 | 0 |
| 390, failed images and delayed pins | 0.37945 | 0 |
| Empty, no images | 0.35305 | 0 |
| Delayed personal row, no images | 0.21480 | 0 |
| Failed Continue Watching, no images | 0.13063 | 0 |
| Delayed availability, earlier rows empty | 0.17070 | 0 |
| Delayed Hero, no images | 0.17383 | 0 |
| Mixed failures at 390 | 0.32103 | 0 |
| Effective 200% zoom | 0.18757 | 0 |
| Forced colors | 0.10468 | 0 |
| 390, double text | 0.28506 | 0.02563 |

Every sampled candidate Home was within 0.1. At 320 the baseline main region moved from
y=61 to 199 and a later content block shifted when an earlier row arrived. The remaining
double-text shift was main content moving from y=627 to 555 during session resolution.
No shift was attributed to image arrival. Keep the historical #304 Chromium observation of
0.12878 with images disabled for the F-031 comparison.

Hero loading and settled boxes matched at 288 × 416, 358 × 416, 1216 × 448 and 1344 × 504
for the four widths. With Continue Watching delayed at 1440, Hero appeared at 481/1175 ms
and Continue Watching at 1202/2015 ms in Chrome/Firefox. With Hero delayed at 320 the first
watching row appeared at 434/1144 ms and Hero at 1018/1665 ms. These timestamps are relative
to navigation and include fixture and browser overhead.

Render the rows and generated posters while the first Hero request is pending. Defer poster
transfers so the current visible backdrop is admitted first. An empty response or an error
also releases the posters. Hold four transfers open in the browser tests and assert their order.

With distinct high-detail WebPs at 1440, Chrome transferred 277566 bytes for the current
backdrop and six posters plus 176190 for the next slide. At 390 and 320 the combined total
was 391862 bytes. The small slow-image case at 320 used four transfers and 36088 bytes.
With no images there were zero object reads. The collection directory and detail samples
used 12/30096 and 4/10032 transfers/bytes respectively. Peak simultaneous Silo reads were
four. No live Blob URLs remained after logout. Cache tests separately exercise the 64-key
limit, round budgets, coalescing, withdrawal and discarded reads.

## Rollback

Withdraw the collection navigation, pages and chips, both new Home reads, Hero and Admin
editorial operations together. Restore the previous signed-in order of Continue Watching,
personal recommendations and availability. Keep V30 and all editorial rows, pins, versions
and memberships intact. Use a compatible backend that retains migration history and disables
the editorial routes. Check the old Home and ordinary playback authorization before rollout.
