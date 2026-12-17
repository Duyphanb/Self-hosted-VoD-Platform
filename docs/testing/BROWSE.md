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
