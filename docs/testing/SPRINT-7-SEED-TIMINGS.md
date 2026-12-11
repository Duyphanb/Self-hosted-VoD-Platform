# Sprint 7 catalogue seed and HTTP timings

Issue [#129](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/129) covers ADR-015 SR-4. The [development catalogue fixture](README.md#development-catalogue-fixture) documents how to run the seed and benchmark.

## Fixture verification

The fresh local stack started with zero titles, episodes, aliases and search documents. Two registered synthetic accounts supplied an administrator for seeding and a viewer for measuring. Running the first-administrator wrapper twice verified the same grant. All catalogue writes went through the admin API. Flyway applied the existing migrations to the empty database.

| Run | Titles created | Alias sets written | Titles / episodes / aliases / search documents after run |
|---|---:|---:|---|
| Curated from empty | 4 | 4 | 4 / 4 / 12 / 4 |
| Curated rerun | 0 | 0 | 4 / 4 / 12 / 4 |
| Extend to 500 | 496 | 496 | 500 / 500 / 1,500 / 500 |
| Rerun at 500 | 0 | 0 | 500 / 500 / 1,500 / 500 |

Viewer HTTP probes returned strict matches for `dem tren song`, `夏の図書館` and `Kawa no Yoru`. Each of the 500 published movie titles has its automatically created episode and three aliases. The benchmark dataset holds metadata only.

## Measurement method

- Runtime built from `b20ff390fb2f0b80c68cbd78f186e3b9cf94af5f` on 2026-12-12, the merge of the suggestions and search-page PR. Host was Windows with an Intel Core i5-10400F (6 cores, 12 logical processors). Docker Desktop Engine 29.9.2 ran x86-64 Linux containers with 12 logical CPUs and 7.72 GiB allocated to the Docker VM. The stack used PostgreSQL 16.15, Spring Boot 4.1.1 and Nginx 1.27.5. Compose started Nginx and its dependencies. The dedicated worker was outside this metadata workload.
- Python 3.14.10 sent sequential HTTP requests through the loopback Nginx edge using a `ROLE_USER` bearer. The monotonic timer spans TCP connection establishment, the request and the complete response body. Login, response parsing, backend startup and readiness polling are outside the timed span.
- List requests read the first 20 of 500 visible titles. Search requests use `mocphieudemo`, a description-only token indexed by PostgreSQL FTS in every fixture title. They return the first 20 of 500 strict matches. Suggestions use accentless `ben may tu lieu`, which matches the shared alias prefix and returns five visible suggestions.
- Each cold measurement is the first catalogue request after restarting the backend and waiting for aggregate health. PostgreSQL stays up and the data and OS caches are left as they were. Each endpoint has 10 independently restarted backend samples. Warm measurements use five untimed requests per endpoint followed by 100 requests per endpoint without a restart. Both modes open a new HTTP connection per request.
- Percentiles use nearest rank. With 10 cold samples, p95 and p99 are both the sample maximum. These measurements describe single-client local demo latency. They do not characterize VPS performance or mixed-load capacity.

## Results

All values are milliseconds. Headroom is the [1,000 ms local demo target](../requirements/NFR.md#mvp-performance-targets) minus the observed percentile. A negative value is a miss. Suggestions have no latency target.

| Endpoint | Mode | n | p50 | p95 | p99 | Max | p95 headroom | p99 headroom |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| List | Cold | 10 | 457.57 | 1,100.94 | 1,100.94 | 1,100.94 | −100.94 | −100.94 |
| Search | Cold | 10 | 563.23 | 1,513.84 | 1,513.84 | 1,513.84 | −513.84 | −513.84 |
| Suggestions | Cold | 10 | 317.29 | 413.90 | 413.90 | 413.90 | — | — |
| List | Warm | 100 | 17.14 | 28.86 | 35.27 | 39.95 | 971.14 | 964.73 |
| Search | Warm | 100 | 23.94 | 38.03 | 47.08 | 54.17 | 961.97 | 952.92 |
| Suggestions | Warm | 100 | 14.71 | 28.18 | 36.33 | 37.29 | — | — |

All sampled warm requests for list and search met the target. Both endpoints missed it at cold p95 and p99 in this run.

## Cold-tail investigation and cache decision

After the HTTP run, a read-only `EXPLAIN (ANALYZE, BUFFERS)` on the same fixture compared the default planner with an index-biased plan (`enable_seqscan=off` for that transaction, JIT off in both cases). The list shapes select the first 20 published titles by latest creation time and count all published titles. The search shape uses the strict ranking and count SQL from `TitleSearchReader` with the workload values substituted. These plans measure SQL planning and execution only and exclude the application's batch summary read, request handling and serialization.

| Query | Default plan / execution (ms) | Index-biased plan / execution (ms) |
|---|---:|---:|
| List page | 1.707 / 0.523 | 1.734 / 0.608 |
| List count | 1.226 / 0.221 | 1.477 / 0.277 |
| Strict search ranking and count | 9.588 / 3.431 | 9.318 / 6.149 |

The index-biased plans did not improve execution on the fixture. The measured SQL shapes were much shorter than the HTTP cold tail.

| Endpoint | First / immediate repeat after restart, trial 1 (ms) | First / immediate repeat after restart, trial 2 (ms) |
|---|---:|---:|
| List | 461.72 / 42.87 | 491.93 / 41.62 |
| Search | 478.08 / 49.56 | 498.82 / 48.75 |

The paired probes show a repeatable first-request penalty. They did not reproduce the two original maxima or attribute the penalty to a particular stage. The evidence supports profiling the cold request path before changing a query, index or cache. SR-4 keeps the existing ADR-015 cache policy. [Issue #233](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233) remains the mixed-load comparison.
