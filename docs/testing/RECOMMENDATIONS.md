# Personal recommendations API verification (#305, RC-2)

[ADR-015 D13](../architecture/adr/ADR-015.md#d13-the-personal-row-rc-2-backlog-issue-814)
governs `GET /api/v1/me/recommendations`. The endpoint computes one row from the authenticated caller's
signals. The Home UI and P24b are separate work. No migration or recommendation store is required.

## PostgreSQL and HTTP

Run from the repository root with Java 21 and Docker.

```sh
mvn -f backend/pom.xml -pl common -am verify \
  -Dtest=RecommendationApiIntegrationTests,SimilarTitlesApiIntegrationTests,CatalogAdministrationIntegrationTests,SearchApiIntegrationTests,ProgressApiIntegrationTests,PostgresTestDatabaseCoverageTests \
  -Dsurefire.failIfNoSpecifiedTests=false
```

[RecommendationApiIntegrationTests](../../backend/common/src/test/java/com/vodplatform/search/RecommendationApiIntegrationTests.java)
uses PostgreSQL 16, Flyway, signed sessions and MockMvc contract validation.

| Check | Evidence |
| --- | --- |
| One visible seed | Exact 6.0/6.1 and 7.9/8.0 boundaries, rating priority, time and UUID ties, 1 and 24 completions, hidden episodes and null completion. |
| Caller privacy | Unauthenticated 401, separate viewer and admin, no seed from tracking or admin inspection, hidden signals and candidates excluded, no-store on empty and populated responses. |
| ADR-022 actions | Mark watched, hide, restart, mark unwatched and history deletion via HTTP. Progress on another episode excludes the title until restart. |
| Next part | Greatest published ordinal even without a playable asset, hidden later episode, earlier part, five non-MAIN roles, null and explicit MAIN, hidden franchise and each skip rule. |
| Similar | Shared D12 ranking with RC-1, exclusions before franchise deduplication, text reasons, combined limit 12, suppression below three without a next part. RC-1 exercises the full ordering and shared people. |
| Snapshot and cost | A separate connection archives the selected part before hydration. The read-only REPEATABLE READ request still returns it and the next request omits it. One JdbcClient selection plus three Hibernate statements for a populated batch, only the selection for an empty or suppressed row. Counts exclude bearer authentication. |

Admin Preview is an S5 route. Pre-S5 checks cover READY assets, admin inspection without viewer activity,
and normal viewer visibility for administrators. Repeat with a real Preview session when S5 ships and verify
that it creates neither history nor progress.

## Regression checks

- Run the [Sprint 7 Newman collection](postman/README.md) against a disposable stack through Nginx.
  The RC-2 requests check 401 and the exact empty response and cache header for a fresh viewer.
- The catalog suite checks franchise visibility and ordering. Run the existing player tests from `frontend`
  with `npm run test -- --run src/features/player/HlsPlayer.test.tsx src/features/player/PlayerFrame.test.tsx src/features/player/pages/WatchPage.test.tsx`
  for the episode Auto Next regressions.
- For plan inspection use a disposable PostgreSQL database and synthetic signals. Run
  `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)` on the selection as the backend role. A local 500-title fixture
  with one shared genre, 500 READY episodes, five ordered parts, one completion and 100 low ratings returned
  12 rows with no temporary spill. This checks the selection plan only. It establishes no latency target.
