# P20a Browse backend verification

[ADR-013 D14 and D15](../architecture/adr/ADR-013.md#d15-browse-filters) govern this part of
[#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304). The Search backend and P20b UI are separate.

## PostgreSQL

Run from the repository root with Java 21 and Docker available.

```sh
mvn -f backend/pom.xml -pl common -am -Dsurefire.failIfNoSpecifiedTests=false \
  -Dtest=BrowseIntegrationTests,MovieApiIntegrationTests,ApiContractTests verify
```

[BrowseIntegrationTests](../../backend/common/src/test/java/com/vodplatform/catalog/service/BrowseIntegrationTests.java)
uses the PostgreSQL 16.15 Testcontainers fixture, Vietnamese ICU collation and Flyway through V18.
It exercises the published-only genre options and required genre, independent personal dimensions, progress
actions and playability changes, decimal precision, ordering, pagination, validation and two callers. A peer
archives a selected title before batch hydration. The initial read still returns the title and count, while
the next sees neither. The test checks read-only and repeatable-read settings on the connection.
[MovieApiIntegrationTests](../../backend/common/src/test/java/com/vodplatform/common/MovieApiIntegrationTests.java)
covers legacy binding, page defaults and Admin restrictions. The OpenAPI tests check the declared parameters
and validate the HTTP responses.

### SQL observations on 2026-12-17

Service boundary only, excluding authentication and test setup. The test counts JdbcClient SQL calls and
Hibernate prepared statements. The same fixture at 1 and 120 titles was read with sizes 1, 24 and 100.

| Path | JDBC | Hibernate | Total |
|---|---:|---:|---:|
| Nonempty added or combined personal page | 2 | 3 | 5 |
| No matches or past end | 2 | 0 | 2 |
| Genre options | 1 | 0 | 1 |

The two statements count and select IDs with the same predicates. The batch loads titles with franchises,
genres and availability. No database calls are made per returned item.

For a separate local plan sample, keep the two published Newman movies and add 500 published TV seasons
with a common genre and year, one published READY episode each and matching caller progress, tracking
and rating. Run ANALYZE on the participating relations. Use EXPLAIN (ANALYZE, BUFFERS) on the count and
ID selection from [BrowseQuery](../../backend/catalog/src/main/java/com/vodplatform/catalog/service/BrowseQuery.java)
for page 0, size 24. The combined case uses type, one genre in AND mode, a lower year bound, in-progress
viewing, a tracking status, a rating lower bound and descending rating order.

| Path | Count | ID page | Observed plan |
|---|---:|---:|---|
| Added, 502 visible | 0.150 ms | 0.292 ms | Sequential title scan, sort and limit on the ID page |
| Combined, 500 eligible | 5.291 ms | 8.704 ms | Hash joins and aggregate over playable episodes, indexed title and rating lookups, index-only genre probes, sort and limit on the ID page |

These are single PostgreSQL execution times on synthetic local data. They exclude planning, batch hydration,
authentication and network time. The combined plan estimated one eligible row and returned 500 before limit.
Recheck the estimate and nested loop costs on representative production data before tuning indexes.

## HTTP and edge

The [Sprint 7 Newman collection](postman/README.md#sprint-7-catalog-and-search-collection) adds four Browse
requests. All 88 requests passed locally against a loopback Spring Boot server with its own PostgreSQL container. The independent
edge check uses a disposable Nginx and a stub returning over 1 KiB. It compares identity and gzip bodies,
including positive controls and ambiguous or personal queries, with upstream compression disabled.

A separate local probe routed a disposable Nginx to Spring Boot and PostgreSQL with 30 published films.
It used the production compression rules with test upstream addresses. A shared 24-item added page used gzip
(1,041 bytes). Six other requests covered a rating sort, unrated and tracking filters, an encoded key, an
unknown key and repeated type keys. All returned uncompressed 10,233-byte JSON. Every page returned
`no-store` and the correct total. The local probe used a temporary harness outside the repository.

```sh
python -B deploy/tests/test_nginx_upload_edge.py
python -B deploy/tests/nginx-edge-smoke.py
```

## M3 Search backend

[ADR-015 D9](../architecture/adr/ADR-015.md#d9-results-filters-and-paging) extends full Search for #304 in [#363](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/363).
Only page and size are query parameters. The POST body accepts the old scalar filters, the new arrays
and bounds, and relevance (default) or the five viewer orders. Suggestions still take only q.
Explicit null for legacy type, genre or year behaves like omission alongside types, genreId and yearFrom.
The regression compares the complete responses and verifies the new filters still exclude nonmatches.
P20b owns the viewer integration.

Run the [HTTP and PostgreSQL tests](../../backend/common/src/test/java/com/vodplatform/search/SearchApiIntegrationTests.java)
with the same dependencies as Browse.

~~~sh
mvn -f backend/pom.xml -pl common -am -Dsurefire.failIfNoSpecifiedTests=false \
  -Dtest=SearchApiIntegrationTests,SearchTextTest,TitleSearchServiceTest,ApiContractTests,BrowseIntegrationTests,MovieApiIntegrationTests,SimilarTitlesApiIntegrationTests verify
~~~

The fixture excludes a strict hit by caller rating. Of 22 eligible aliases, the highest-rated title ranks
21st by whole-name similarity. All six orders return the same 20 IDs over pages of seven, retaining the
winning alias and the approximate flag past the end. Raising the lower bound removes the first candidate,
so number 21 enters the set and sorts first by descending rating. Strict pages cover UUID ties, missing
years and ratings, required genres and caller isolation. A peer archives a rated title between selection
and hydration. The reader keeps the original snapshot in a read-only REPEATABLE READ transaction. Browse tests above cover progress transitions
and asset loss and recovery through the same eligibility SQL.

### Search SQL measurements

PostgreSQL 16.15, Vietnamese ICU, V18. The service reads 1 and 120 matching published seasons at sizes
1, 24 and 100. Each season has a playable episode with progress, a library status and a rating.
The test counts NamedParameterJdbcTemplate queries and Hibernate prepared statements separately.
Authentication and fixture setup are outside the measurement.

| Path | JDBC | Hibernate | Total |
|---|---:|---:|---:|
| Strict page with hits | 1 | 3 | 4 |
| Strict page past end | 1 | 0 | 1 |
| Fallback page with hits | 2 | 3 | 5 |
| Empty fallback set or past end | 2 | 0 | 2 |

Each ranking statement returns an aggregate and the page together. With caller predicates, PostgreSQL
materializes eligibility once per statement to avoid repeating the playable aggregate across tiers.
Bound EXPLAIN (ANALYZE, BUFFERS) on the 120-title fixture at size 24 gave these single observations
on 2026-12-17.

| Statement | Planning | Execution |
|---|---:|---:|
| Strict selection | 3.203 ms | 13.733 ms |
| Fallback selection alone | 1.511 ms | 9.605 ms |

Both plans used quicksort and a top-N heapsort. These figures exclude hydration, HTTP and authentication. A fallback request
also pays for a strict miss. These local samples do not establish production latency.

### Search through Nginx

All 90 [Newman requests](postman/README.md#sprint-7-catalog-and-search-collection) passed through
a disposable loopback Nginx, Spring Boot and PostgreSQL. A temporary local harness used production routing
and compression with test upstream addresses. With 30 additional published seasons and gzip requested,
a shared Browse page used gzip. Seven strict Search pages returned 8,735 bytes each and one fallback
page returned 7,297 bytes. All eight were uncompressed and no-store. Cases included rating order alone,
unrated, no library entry, an unknown body field, encoded and repeated query keys and a legacy body.
The committed edge smoke above independently checks POST compression with a large stub response.
