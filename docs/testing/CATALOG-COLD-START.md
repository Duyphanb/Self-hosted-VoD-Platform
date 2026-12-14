# Catalogue first-request latency after a backend restart

[Issue #321](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/321) follows up on the cold tail in the
[SR-4 record](SPRINT-7-SEED-TIMINGS.md). The [1,000 ms target](../requirements/NFR.md#mvp-performance-targets)
applies to the list and search APIs with up to 500 seeded movies.

## Environment and measurement

The runtime was built from `5a0b3ceb35a61e5ef1cbe189b3e3515982009d2c` and run on 2026-12-13 local time. The Windows
host used an Intel Core i5-10400F. The x86-64 Docker VM reported 12 logical CPUs and 7.72 GiB of RAM. The
disposable development Compose project ran Nginx, PostgreSQL, RabbitMQ, Silo, the frontend and the backend. The
worker was outside this metadata workload. One unrelated idle MongoDB container was present. Docker container
checks bracketed each cold trial. One development trial overlapped a worker starting in a different project and was
repeated. The monitored Docker start events did not identify another overlapping container start in the retained
cold data.

The development backend had no CPU or memory cap. The second run applied the production **backend** CPU and memory
limits to the same development container. Docker reported 1 CPU and 805,306,368 bytes of memory. The memory-plus-swap
limit was also 805,306,368 bytes, so the benchmark disabled container swap. The constrained baseline and final
verification used the default JVM heap ceiling of about 192 MiB. Production sets
`JAVA_TOOL_OPTIONS=-XX:MaxRAMPercentage=65 -XX:+ExitOnOutOfMemoryError`, which gives a ceiling of about 499 MiB at
the same memory cap. The latency effect was unmeasured. Follow-up measurements should use the production JVM
options. The other services kept their development settings. These are local x86 measurements. [The A1 mixed-load run](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233)
covers the separate ARM deployment.

The same 500 titles were published through the admin API, using the
[development catalogue fixture](README.md#development-catalogue-fixture). Each authenticated viewer request read
the first 20 items. List counted 500 visible titles. Search counted 500 strict text matches and returned
`approximate: false`. Python's monotonic timer starts before opening the HTTP connection and ends after reading the
entire response through loopback Nginx. Response validation is outside that timer.

Each of the 30 cold trials per endpoint in each configuration minted the bearer before restarting the backend,
polled `/actuator/health` without the bearer, then sent the first catalogue request in that JVM. PostgreSQL and the
OS cache stayed up across trial restarts. The constrained run paused after one sample while PR #326 was handled.
After Docker restarted, the same volumes and image were reused, both fixture probes ran before measurement resumed,
and the viewer still used `ROLE_USER`. Each warm run had five untimed requests per endpoint followed by 100 timed
requests per endpoint without a backend restart. Percentiles use nearest rank. The
[accepted baseline samples](CATALOG-COLD-START-SAMPLES.csv) retain the UTC timestamp, endpoint, trial order and
elapsed time. Each cold row also has the restart-to-health duration, Windows host CPU load over that interval plus
the request, and the corresponding Nginx log timings.

## Uninstrumented baseline

All values are milliseconds. Cold headroom is 1,000 ms minus cold p95.

| Backend configuration | Endpoint | Cold n | Cold p50 | Cold p95 | Cold max | Cold p95 headroom | Warm p50 | Warm p95 | Warm p99 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Development | List | 30 | 453.27 | 556.90 | 578.67 | +443.10 | 19.01 | 27.37 | 30.59 |
| Development | Search | 30 | 528.27 | 793.40 | 802.84 | +206.60 | 26.46 | 37.97 | 40.71 |
| 1 CPU, 768 MiB | List | 30 | 943.18 | 1,404.89 | 1,427.87 | −404.89 | 21.04 | 75.01 | 79.71 |
| 1 CPU, 768 MiB | Search | 30 | 1,167.14 | 1,791.37 | 1,924.53 | −791.37 | 34.71 | 85.66 | 95.15 |

Windows host CPU load before the development run was 49.70%. Before the two sections of the constrained run it was
23.04% and 15.18%. The median host load over each restart and cold request was 54.65% for list and 53.39% for
search in development, and 40.83% for list and 41.79% for search with the cap. The startup-and-readiness medians
moved from 15.31 s to 34.19 s for list trials and from 15.23 s to 34.41 s for search trials.

Over 120 cold requests, the client minus the Nginx upstream time ranged from 1.21 to 17.12 ms. The constrained
Nginx upstream p95 was 1,402 ms for list and 1,779 ms for search. The measured first-request delay is predominantly
inside the upstream interval. With the cap, 11 of 30 cold list requests and 26 of 30 cold search requests exceeded
1,000 ms.

## First-request breakdown

A separate diagnostic pass captured three cold requests per endpoint and one paired repeat after each on the capped
backend. JDK 21 Flight Recorder started with the JVM. Serial GC was active. Nginx upstream timestamps delimited the
request windows. The pass collected class-load events, 2 ms execution samples, compilation and GC pause events,
PostgreSQL socket waits, and cgroup throttle counters. JVM class logs counted class loads across all threads.
Hibernate 7.4 session metrics timed connection acquisition, statement preparation and execution. SQL and bind
logging stayed disabled. The [profile measurements](CATALOG-COLD-START-PROFILE.tsv) record class, timing and CPU
counters. Instrumentation can change latency, so these captures are separate from the baseline p95.

| Observation during cold requests (three per endpoint) | List | Search |
|---|---:|---:|
| Upstream duration (ms) | 1,008–1,109 | 1,167–1,399 |
| All-thread class loads | 841 | 978–979 |
| Request-thread class loads | 569–570 | 709–711 |
| Union of request-thread class-load intervals (ms) | 390.79–396.42 | 502.08–634.60 |
| Request-thread park in JWT/session-state stack (ms) | 220.71–266.34 | 233.51–404.21 |
| PostgreSQL socket reads, session-state thread (ms) | 4.18–5.76 | 4.05–54.22 |
| PostgreSQL socket reads, catalogue/ORM thread (ms) | 10.85–13.67 | 22.15–37.41 |
| Hibernate connection acquisition, sum of sessions (ms) | 0.07–0.14 | 0.07–0.82 |
| Hibernate statement execution, sum of sessions (ms) | 22.42–35.95 | 18.60–72.67 |
| GC pauses (ms) | 6.85–20.61 | 17.72–31.37 |

The 41–54 ms upstream repeats each loaded one class across all threads and had no observed throttled periods.
During the cold windows, the cgroup counters advanced by 11 throttled periods out of 11–12 for list and by 13–15
out of 13–15 for search. The windows include the 100 ms on either side used to bracket the periodic JFR counter.
The compilation intervals overlapped 707–768 ms of the list window and 712–1,004 ms of the search window. Class
loading, auth wait, compilation and GC may overlap. The intervals cannot be summed or interpreted as the isolated
effect of any one change.

On the request thread, JWT and session-state stacks accounted for 35 of 60 list execution samples and 31 of 59
search samples. The other samples include Hibernate/JDBC, MVC validation, Jackson and catalogue service code. The
request thread parked waiting for the async session-state read much longer than the underlying PostgreSQL socket
read took. The wait records both scheduling and first-use work, including the underlying database read. The search
rank query uses Spring JDBC directly and contributes to the socket measurements outside the Hibernate statement
totals. The socket measurements include scheduling and driver I/O. The SQL-only plans are in the SR-4 record.

The first JVM request contends for CPU. It loads classes while JIT runs, and authentication waits for its initial
async session-state read. Pool acquisition and GC pauses account for comparatively little wall time. The observed
pool timing gives no reason to change the pool size or the Hibernate query cache.

## Mitigation pilots

Each pilot used six cold restarts per endpoint, the 1 CPU and 768 MiB caps, and the same disposable fixture. The
AppCDS control extracted the Spring Boot archive into a launcher JAR plus sibling library JARs. For the AppCDS
variant, a training JVM exercised list, search and suggestions against the fixture, wrote its archive at exit and
the measured JVM required that archive with `-Xshare:on`. Both modes used the same extracted paths. The
internal-read pilot kept the original executable JAR. It called the existing list, search and suggestion services
after index reconciliation and before the web server started, and discarded their results.

| Pilot | Endpoint | Cold n | Request p50 (ms) | Slowest request (ms) | Restart to health p50 (s) |
|---|---|---:|---:|---:|---:|
| Extracted JAR layout | List | 6 | 815.41 | 896.85 | 25.40 |
| Extracted JAR layout | Search | 6 | 790.76 | 908.44 | 25.28 |
| Extracted layout with AppCDS | List | 6 | 421.58 | 473.33 | 19.77 |
| Extracted layout with AppCDS | Search | 6 | 430.22 | 823.83 | 18.87 |
| Internal reads before startup | List | 6 | 471.00 | 516.37 | 32.20 |
| Internal reads before startup | Search | 6 | 570.69 | 794.92 | 32.37 |

These sequential pilots used small samples and host load varied. The table reports the observed maximum for each
six-start sample. AppCDS improved the pilot medians and would require per-image, per-architecture archive training
and verification. Internal reads also reduced the request times in the pilot and perform catalogue queries before
the service comes up. The Dockerfile implements the extracted layout as a build-time packaging change. The runtime
still runs `java -jar /opt/app/backend.jar`. The change uses
[Spring Boot's efficient JAR layout](https://docs.spring.io/spring-boot/4.1/reference/packaging/efficient.html).

## Verification of the Dockerfile

The final image was built from the Dockerfile with the extracted layout after the host restarted. The project
reused its existing volumes and the same 500-title fixture. The runtime image ID was
`sha256:dd7be519d1dc8e58644653fe7312de2e231ebd24a218585e381fd8a1ab73f708`, with the same backend caps as the
baseline. Windows host CPU load before the run was 23.72%.

The final image had 30 independently restarted samples and 100 warm samples per endpoint. All request times below
are milliseconds. The cold p95 headroom is relative to the 1,000 ms target.

| Endpoint | Cold n | Cold p50 | Cold p95 | Cold max | Cold p95 headroom | Warm p50 | Warm p95 | Warm p99 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| List | 30 | 824.26 | 1,144.04 | 1,203.61 | -144.04 | 19.10 | 69.12 | 81.09 |
| Search | 30 | 900.25 | 1,200.79 | 1,381.05 | -200.79 | 29.21 | 78.59 | 89.95 |

Cold requests above 1,000 ms numbered 6 for list and 7 for search. Median restart-to-health was 27.48 s for list
trials and 27.87 s for search trials. Median Windows host load over each restart and request was 24.63% and 24.74%.
Baseline, pilot and verification runs took place in separate time windows with different host load.

Every one of the 136 runtime library JARs matched its SHA-256 in the original executable archive produced by the
same build. The 14 application classes in the launcher JAR also matched byte for byte. The Trivy gate continues to
scan the executable archive.

The verification window had a lower median host load than the constrained baseline. Its observed cold p95 was
260.85 ms lower for list and 590.58 ms lower for search. Both exceeded the target on the local x86 fixture under
the production container caps with the default JVM heap settings. The A1 repeat belongs to the
pre-production gate or the separate #233 run.

A follow-up can train and validate AppCDS for each target image, or warm the services before health reports UP.
AppCDS needs a repeatable training environment and a policy for an unavailable archive. Service warm-up needs a
representative production read and a decision on how failed warm-up affects readiness. The pilot measurements give
a starting point for that decision. The 1,000 ms target remains the acceptance threshold for the follow-up.

Owner decision (2026-12-14, #321): the first request after a backend start now has its own bound of 1.5 seconds
at p95 in [`NFR.md`](../requirements/NFR.md#mvp-performance-targets). The capped p95 above passes it. AppCDS and
the warm-up return only if the A1 re-measurement with #124 misses that bound.
