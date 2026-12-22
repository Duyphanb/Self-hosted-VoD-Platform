# Dependency Security

## Automated Policy

The dependency-security workflow applies two complementary production-dependency gates:

- `npm audit --package-lock-only --omit=dev --audit-level=high` fails on high or critical production npm advisories without installing packages or running lifecycle scripts.
- Trivy scans the packaged backend and worker executable JARs for high or critical library vulnerabilities.
  The staged `common-0.1.0-SNAPSHOT.jar` and `queue-0.1.0-SNAPSHOT.jar` come from equivalent runner builds of the same
  POMs. The backend image extracts its own build-stage archive, and the worker image copies the archive from its own
  build stage. Skeleton checks the backend runtime JARs against the launcher manifest and verifies each library's
  name and SHA-256 against the backend build-stage archive. The workflow scans the staged archives as a root
  filesystem so Maven `target/` exclusions do not hide the packaged libraries.

The gates report findings without applying dependency upgrades. Any suppression requires a dedicated issue with evidence that the advisory is not applicable.

## Reviewed Baseline Advisories

On 2026-12-03 the required npm audit blocked merges because `react-router-dom` 6.30.6 pulled in an affected
`react-router` version. The advisory group included `GHSA-wrjc-x8rr-h8h6`, `GHSA-337j-9hxr-rhxg`,
`GHSA-7m2v-44vx-v55w` and `GHSA-x8j4-g9rr-8j87`.

The Vite SPA renders on the client and does not use server-side hydration. Its route matcher is active and
its post-login redirect accepts a validated internal path. [Issue #56](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/56)
upgrades both Router packages to 7.18.7 and verifies the route and redirect behavior, with the existing audit
threshold and no exception.

On 2026-12-08 the frontend lockfile audit after the React Router update reported no React Router finding.
The full tree still had 18 affected package entries, including one critical and four high. The owner approved
Vite 6.4.6, Vitest 4.1.12, ESLint 10.16.0 and typescript-eslint 8.74.0. The targeted refresh changed 38 version
coordinates covering the four direct bumps, the dependencies they pull in and the audit findings. npm resolved
these entries using the declared ranges of the updated packages and `--before=2026-12-01`. All 38 versions were
published before that date. Other eligible entries are deferred to the next routine update.

ESLint 10.16.0 and typescript-eslint 8.74.0 require the transitive major upgrade of `minimatch` from 10.2.6 to
11.0.10. The new transitive package `@isaacs/nonrecursive-glob-match` 1.1.0 comes from `minimatch` 11.0.10,
uses the BlueOak-1.0.0 license and declares no preinstall, install or postinstall hook. The updated lockfile had
zero findings in both the full and production-only audits. [Issue #284](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/284)

CVE-2026-47884 / GHSA-pc63-qcmh-9cmg (`XsltView`, Issue #96) and CVE-2026-47890 / GHSA-j9f9-w8pj-32f8 (SSE view fragments, Issue #108), both critical in `spring-webmvc` 6.2.19, were reported on 2026-10-06 and 2026-10-13 respectively. They were suppressed in `.trivyignore` as not applicable because no open-source Spring Framework 6.2 fix existed. Spring Framework 7.0.9 fixes both. Since the Spring Boot 4.1 migration (Issue #50), both executable JARs resolve `spring-webmvc` 7.0.9, so both suppressions were removed. `.trivyignore` has no active entries, and no Trivy finding is suppressed.

## Managed Version Overrides

`spring-boot-starter-parent` manages Spring and many third-party dependency versions. Spring Boot 4.1.1 manages Tomcat 11.0.24 and Jackson 3.1.5, which Trivy flags with HIGH/CRITICAL findings, so `backend/pom.xml` and `worker/pom.xml` override these third-party versions, plus the vulnerable RabbitMQ Java client, through the parent's version properties, with the same values in both POMs. The SDK-specific Jackson 2/Guava/Snappy overrides and exclusion below are backend-only: the worker does not yet use the SDK. No Spring artifact is overridden.

| Property | Override | Managed by Spring Boot 4.1.1 | Findings in the managed version | Remove when |
|---|---|---|---|---|
| `rabbit-amqp-client.version` | 5.37.0 | 5.30.0 | CVE-2026-63337, CVE-2026-69219, CVE-2026-69220, CVE-2026-75516 (all fixed by 5.34.0); newest 5.x, with no matching GitHub advisory on 2026-10-31 | Boot manages amqp-client 5.37.0 or newer |
| `tomcat.version` | 11.0.30 | 11.0.24 | CVE-2026-65182, CVE-2026-65905, CVE-2026-68525 (fixed in 11.0.25), [CVE-2026-118028](https://tomcat.apache.org/security-11.html#Fixed_in_Apache_Tomcat_11.0.29) (fixed in 11.0.29, #376). Also includes [11.0.30 security fixes](https://tomcat.apache.org/security-11.html#Fixed_in_Apache_Tomcat_11.0.30), including CVE-2026-136767 | Boot manages Tomcat 11.0.30 or newer |
| `jackson-bom.version` | 3.1.7 | 3.1.5 | CVE-2026-89407, CVE-2026-89425, CVE-2026-68497, CVE-2026-91776, CVE-2026-91777 (fixed in 3.1.7) | A Spring Boot 4.1.x patch release manages Jackson 3.1.7 or newer |
| `jackson-2-bom.version` (backend) | 2.21.7 | 2.21.5 | Jackson core: CVE-2026-89425, CVE-2026-89407; databind: CVE-2026-91777, CVE-2026-91776, CVE-2026-68497 | Boot manages Jackson 2.21.7 or newer, or the SDK no longer requires Jackson 2 |
| `guava.version` (backend) | 33.7.2-jre | Not managed; SDK requests 33.6.0-jre | CVE-2026-102554 | The selected SDK resolves Guava 33.7.2-jre or newer without this override, or no longer requires Guava |
| `snappy-java.version` (backend) | 1.1.10.9 | Not managed; SDK requests 1.1.10.8 | CVE-2026-93451, CVE-2026-108106 | The selected SDK resolves Snappy 1.1.10.9 or newer without this override, or client construction and all used paths work without Snappy |

`common/pom.xml` excludes `org.bouncycastle:bcprov-jdk18on` from minio-java: no SDK class references it, and its 1.84 version carries CVE-2026-8763/CVE-2026-13506. Remove this exclusion only if upstream stops declaring the artifact or a newly required path needs it; in the latter case, select a fixed version and repeat runtime/dependency verification first. The exclusion is not a vulnerability suppression: the artifact is absent from the packaged JAR.

`ObjectStorage` uses ordinary known-length PUT, GET and DELETE and never calls Snowball, the only SDK code path referencing `org.xerial.snappy:snappy-java`. However, excluding Snappy reproduced `NoClassDefFoundError: org/xerial/snappy/SnappyFramedOutputStream` in `MinioClient.builder()`: JVM class resolution requires its classes even when Snowball is unused. Retain the fixed managed version above rather than relying on apparent source-level unreachability.

Issue 5.2 applies these SDK-specific protections in the separate worker reactor. The worker uses named connect/read/write stall timeouts, bounded DNS waits and pool, explicit dispatcher and PUT admission bounds, and safe transport exception mapping. The status interceptor permits up to five attempts per dispatched call with full-jitter exponential backoff (100 ms base, delay ceilings of 0.2, 0.4, 0.8 and 1.6 s). `CompleteMultipartUpload` can send up to 25 HTTP requests across the SDK's five completion attempts. The shared application client has no total call deadline, so a steady raw download can exceed the per-read stall timeout. Readiness retains a short total deadline and disables retries. The worker reactor manages its own dependencies and client configuration.

When updating `spring-boot-starter-parent`, compare its managed properties with all applicable overrides above, including Jackson 2. When updating minio-java, recheck its full runtime tree, the exclusions' reachability and each artifact's GitHub advisories. Remove each override whose condition is met in the same pull request, together with its POM comment and table row; the same applies when a later Spring Boot minor release manages an equal or newer version. Add an override only for a HIGH or CRITICAL finding in a third-party library that the current Spring Boot patch release does not fix yet, and document its reason and removal condition here.

## Monitoring Ownership

The repository owner (`Duyphanb`) owns dependency monitoring. Dependabot is intentionally not used: on 2026-10-06 the owner chose owner-authored dependency updates instead of bot pull requests, and Dependabot alerts and security updates stay disabled. The alternative process is:

- **Detection.** The dependency-security workflow runs on every pull request, on every push to `main`, and weekly on schedule. When a scheduled run fails, its `Report scheduled audit failure` job opens an issue titled `Scheduled dependency audit failed on main`, assigned to the owner and labeled `type:security` and `priority:P0`, or comments on that issue if it is already open. This alert does not depend on personal notification settings; GitHub Actions failure notifications are only an optional second channel. The `Production dependency vulnerability audit` job is a required status check, so a new high or critical advisory also blocks merges until it is handled.
- **Response.** The owner triages the alert issue, opens a focused fix pull request before other work merges, and closes the alert issue once the audit passes on `main`. The [ADR-002 support model](../architecture/adr/ADR-002.md#support-model) sets the outer limit: HIGH and CRITICAL findings are fixed in the current sprint. A suppression still needs a dedicated issue with evidence that the advisory does not apply.
- **Routine updates.** The owner reviews outdated dependencies monthly and at the end of each sprint, then applies accepted updates in an owner-authored `chore(deps)` pull request. Use `npm outdated` in `frontend`; `mvn -B -ntp versions:display-parent-updates versions:display-dependency-updates versions:display-property-updates versions:display-plugin-updates` in `backend` and `worker`; and the release pages of each SHA-pinned GitHub Action and the Trivy CLI `version` input. Patch and minor `spring-boot-starter-parent` releases come first, because the parent manages most dependency and plugin versions and is the main security patch channel; under ADR-002 the backend and worker follow each Spring Boot 4.x minor release. Each parent update also rechecks the managed version overrides above. Major upgrades follow the ownership rules below and are never mixed into routine updates. Dependency pull requests are never auto-merged: repository auto-merge stays disabled, and the owner reviews and squash-merges every update, including patch updates.

Dependency Review status: on 2026-10-06 the dependency-review API was unavailable because the GitHub Dependency Graph was not enabled. The owner has since enabled the Dependency Graph (it creates no pull requests or commits), and on 2026-10-15 the dependency-graph compare API responds. The `dependency-review.yml` workflow now runs a SHA-pinned `actions/dependency-review-action` on every pull request (Issue #98). It compares the base and head dependency graphs and fails when the pull request adds a runtime dependency with a high or critical advisory. It uses read-only permissions and posts no pull request comment; the summary is in the job log. It complements, and does not replace, the full production audit above. It sees only dependency changes in the pull request, while `Production dependency vulnerability audit` checks everything on the branch. Coverage also differs by ecosystem: for npm the graph reads `package-lock.json`, so every resolved package is evaluated, but for Maven it lists only the dependencies declared directly in the POMs, without resolved versions. BOM-managed versions, transitive dependencies and version-property overrides such as `tomcat.version` are therefore not evaluated for Java; the Trivy JAR scan remains the gate there. `Dependency review` is not a required status check yet; the owner decides whether to add it to the ruleset after it has run on several pull requests.

## Follow-up ownership

- [Issue #50](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/50) recorded the supported Spring platform decision: open-source Spring Boot 4.x, maintained by the owner ([ADR-002 amendment](../architecture/adr/ADR-002.md#amendment-2026-10-18)). The complete Spring Boot 4.1 migration replaced the parent-only Boot 4 PRs #66/#68, which were closed without merging because they failed compilation and conflicted with ADR-002 as frozen at the time. A dependency-audit job that stops during packaging, before scanning, does not prove a new vulnerability finding. Future major upgrades require another ADR-002 amendment and a complete migration.
- [Issue #54](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/54) owns maintained non-MinIO images, immutable artifacts, runtime users and container OS scan coverage. The existing JAR/npm gates do not certify container OS packages, broker or object-store maintenance.
- [Issue #74](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/74) selected RabbitMQ 4.4 (community support to 2027-07-31; update procedure in [INFRASTRUCTURE Broker runtime image](../architecture/INFRASTRUCTURE.md#broker-runtime-image)); [Issue #14](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/14) records the pinned Silo decision and storage verification below. Resolve these runtime decisions before public production, without treating them as authorization for a platform migration during feature work.

## Object storage runtime (#14)

Reviewed 2026-12-07 (#291): PGSTY Silo `RELEASE.2026-11-12T00-00-00Z`, source `44e848fedf8cec3d8c0da4b1aa8422390a2b7a8b`. The [ADR-004 addendum](../architecture/adr/ADR-004.md#runtime-addendum) records the index/platform/SBOM digests, exact build identity, trust boundary and update/exit policy. Both Compose storage services use this same immutable artifact. `storage-runtime-smoke.py` verifies signed SLSA provenance (source revision, exact workflow/tag, no self-hosted runners) and signed SPDX SBOMs for amd64 and arm64 before pulling/starting it. Wrong-signer, wrong-source, wrong-repository and wrong-subject verifications were rejected locally. This verifies origin, not exploit resistance or a complete OS vulnerability scan (#54).

### November 2026 advisories (#291)

On 2026-12-07 the [GitHub releases](https://github.com/pgsty/silo/releases), the Docker Hub tags and the
[advisory ledger](https://silo.pgsty.com/about/security-advisories/) (last modified 2026-12-04) were re-read.
`RELEASE.2026-11-12T00-00-00Z` was the newest release and the ledger's current baseline; the ledger lists no
advisory after SN-2026-025. Upstream `main` then had 98 commits after that tag, including authorization hardening
and a prepared 20261207 release. `RELEASE.2026-12-07T07-00-00Z` was published later that day (03:15 UTC); the
ledger, modified again on 2026-12-07, still lists nothing after SN-2026-025, and #298 reviews that release as the
next pin. The intermediate `RELEASE.2026-11-09T00-00-00Z` lacks the six fixes below. GitHub's compare API
shows the previous source
`c3ad836a…` 236 commits behind and 0 ahead of `44e848fe…`, and every fix commit below as a descendant of the
previous source and an ancestor of the pinned one. The applicability column is a repository-configuration
reading, not an inventory of a deployed store.

| Advisory | Upstream severity | Fix commits in 20261112 | Scope in this stack |
|---|---|---|---|
| [SN-2026-020](https://silo.pgsty.com/blog/security/20261110-bulk-delete-path-traversal/) bulk-delete path traversal | Critical | `a18293d0c`, `b3e69bca2`, `cf486df66` | Matches: one pool (`server /data`), and both scoped identities hold `s3:DeleteObject`. The applications only call single-object DELETE, but a leaked or misused backend or worker credential could call `DeleteObjects`. The effect on these unversioned buckets was not reproduced. |
| [SN-2026-021](https://silo.pgsty.com/blog/security/20261110-svcacct-inline-policy-preservation/) service-account inline policy loss | High | `c11bfda8f`, `da8d8a54b` | Not used by the configured identities: they are regular users with attached policies, and self service-account creation is denied. Applies only to service accounts an operator creates; upgrading does not restore an already stripped policy. |
| [SN-2026-022](https://silo.pgsty.com/blog/security/20261111-tagging-replication-proxy-auth/) tagging proxy authentication | Critical | `14ecb222e`, `67a90dfef`, `293ab78b4`, `c39605d4f`, `ea37a7e8b` | No replication or object tags are configured. The fix also authenticates `DeleteObjectTagging` before the local lookup, which closes unauthenticated key-existence probing from inside `vod_internal`. |
| [SN-2026-023](https://silo.pgsty.com/blog/security/20261111-streaming-unsigned-trailer-replay/) unsigned-trailer replay window | High | `14ecb222e`, `296c9710b` | Possible in principle: internal S3 traffic is plain HTTP, and replay needs captured authenticated upload headers. Which signing mode the Java SDK uses was not inspected. |
| [SN-2026-024](https://silo.pgsty.com/blog/security/20261111-attributes-and-archive-tag-authz/) tag-conditioned attribute and ZIP reads | High | `f746d0707`, `296c9710b` | Not applicable to the configured policies: none uses `s3:ExistingObjectTag` conditions, and ZIP extraction is not used. |
| [SN-2026-025](https://silo.pgsty.com/blog/security/20261111-iam-import-status-and-console-policy/) IAM import status and Console edits | High | `1d714834c`, `34ba7cc1f` | Not used: the console is off and recovery uses the offline volume backup, not IAM import. The rehearsal below shows a disabled identity stays disabled across that backup and restore. |

The release's upgrade requirements were checked against this stack: no batch jobs, `POST ?restore`, replication,
multi-pool or Helm deployment exists, and the single server stops before the new image starts. The stricter IAM
policy JSON validation accepts both `minio-init.sh` policies. After each of two init runs the stored policy
documents equal the expected statements (compared as sets, because Silo may reorder actions), and the
attachments and identities are unchanged; the runtime smoke now asserts this.

Image scan, 2026-12-06 17:33 UTC (2026-12-07 local): Trivy 0.74.0, the version the dependency audit pins, from
`aquasec/trivy@sha256:62b1e65e8869bc4b4c6aa4fa2b21595256c7c2f6018a9d9ad61caf87187c1969`, whose signature
was verified with the official cosign 3.1.4 image against Trivy's `reusable-release.yaml@refs/tags/v0.74.0`
identity (a v0.73.0 identity was rejected). Vulnerability DB v2 updated 2026-12-06 13:05 UTC. The scanner read
the images from the registry, without a Docker socket or credentials.

| Image | OS | CRITICAL | HIGH | MEDIUM | LOW |
|---|---|---|---|---|---|
| 20261112 `linux/amd64` | Red Hat 9.9 | 0 | 1 | 27 | 16 |
| 20261112 `linux/arm64` | Red Hat 9.9 | 0 | 1 | 27 | 16 |
| 20261026 `linux/amd64` (previous, for comparison) | Red Hat 9.8 | 0 | 3 | 34 | 16 (+2 unknown) |

- **CVE-2026-39414 / GHSA-h749-fxx7-pwpg (HIGH, both architectures)**, S3 Select CSV memory exhaustion, reported
  for `usr/bin/silo` as `github.com/minio/minio v0.0.0-20261112032852-44e848fedf8c` with no fixed version.
  Disposition: fixed in the pinned source, reported because the fork keeps the upstream module path and the
  scanner cannot map its pseudo-version to the archived upstream range. Silo's fix commits `3252d5b7f`
  (2026-04-15) and `fd69c89d0` (2026-06-12) are ancestors of `44e848fe…`. The path stays reachable for
  authenticated callers, because `SelectObjectContent` needs only `s3:GetObject`, which both identities hold on
  their own prefixes. The repository did not rerun the fix's regression. No suppression was added:
  `.trivyignore` stays empty, and no CI gate scans this image yet (#54).
- The previous image's other HIGH finding, CVE-2026-78661 in `golang.org/x/net` 0.61.0 (in `silo` and `mcli`),
  is fixed in 0.62.0 and absent from the new image.
- The 27 MEDIUM and 16 LOW findings are Red Hat OS packages; 13 MEDIUM and 1 LOW have a fixed package published
  that the image does not contain yet. They are below this review's HIGH/CRITICAL bar and stay with the container
  OS scan policy in #54.

The upgrade rehearsal (`storage-upgrade-rehearsal.py`, recorded in the
[ADR-004 compatibility evidence](../architecture/adr/ADR-004.md#compatibility-evidence-and-limits)) covers the
20261026 → 20261112 upgrade, rollback and restore on disposable data. amd64 ran natively on the local engine;
the `arm64 worker` workflow runs the runtime smoke natively on a GitHub-hosted arm64 runner. No Ampere A1 host
was available: native A1 verification of this image remains a pre-deployment step with the #136 deployment work.

### October 2026 review (20261026, #14)

Reviewed 2026-10-28: PGSTY Silo `RELEASE.2026-10-26T00-00-00Z`, source `c3ad836aed0d8a7d23c2e44a5eaa3009d08525e3`. A wrong-signer verification was rejected locally.

The [pinned source security policy](https://github.com/pgsty/silo/blob/c3ad836aed0d8a7d23c2e44a5eaa3009d08525e3/SECURITY.md), [release notes](https://github.com/pgsty/silo/blob/c3ad836aed0d8a7d23c2e44a5eaa3009d08525e3/CHANGELOG.md) and maintainer [advisory ledger](https://silo.pgsty.com/about/security-advisories/) were reviewed against the selected release:

| Advisory | Review result for the selected version |
|---|---|
| CVE-2025-62506 / GHSA-jjjj-jwhf-8rgr | Pinned policy records the inherited `c1a49490` session-policy fix, present since Silo's first community release. |
| CVE-2026-33322, CVE-2026-33419 | Ledger records OIDC/LDAP STS fixes retained in this release. These identity integrations are not enabled by this stack. |
| CVE-2026-34204, CVE-2026-39414 | Ledger records replication-metadata and S3 Select bounds fixes, including subsequent hardening. |
| CVE-2026-41145, CVE-2026-40344, CVE-2026-42600 | Ledger records unsigned-trailer/Snowball authentication and internode traversal fixes retained in this release. |
| SN-2026-011 through SN-2026-019 | Review includes signed-header coverage, IAM/STS revocation, retention/overwrite authorization, proxy-address trust and notification-secret redaction. Ledger places the October authorization fixes in the 20261018 baseline retained by 20261026. |
| CVE-2026-32285 | Maintainer reports misattribution to jsonparser; do not infer a fresh fix or suppress a scanner solely from that statement. |

These are source/release/maintainer-evidence assessments; the repository did not rerun each exploit regression or certify the ledger's abbreviated commit links. The local spike/runtime smoke covers the actual storage contract, not every S3/IAM API. No claim that Silo is vulnerability-free is made. Review fresh advisories and scanner findings on every bump, including reachability and fork fix evidence before granting exceptions. Root runtime (#54), registry availability and concentrated maintenance remain risks. #169 replaces shared application root credentials with scoped identities; policy and SDK integration checks are described in INFRASTRUCTURE.

## Media processing prerequisites (#103 / #54)

[ADR-010 D25](../architecture/adr/ADR-010.md#sprint-5-worker-media-decisions-d25-d28) selects the worker FFmpeg source (owner decision, 2026-11-03). Evidence checked on 2026-11-03:

- The current worker image installs Ubuntu jammy `ffmpeg` `7:4.4.2-0ubuntu0.22.04.1`, from the `universe` component. Its last Security/Updates publication was 2022-06-08 (Launchpad `getPublishedSources` API); later fixes ship only through Ubuntu Pro.
- Debian publishes `ffmpeg` `7:7.1.5-0+deb13u1` in trixie-security and `7:5.1.9-0+deb12u1` in bookworm-security, both for amd64 and arm64 (qa.debian.org madison).

Issue 5.4 switches the worker image to the selected base, and Issue 5.8 hardens it. The image PRs record `dpkg-query -W` versions, `ffmpeg -version`, FFprobe command compatibility and the runtime uid, and enforces the recorded minimum ffmpeg version in CI. The built image is not scanned yet: the container OS-package scan stays in #54, which first needs a policy for unfixed and postponed CVEs, because `dependency-security.yml` sets `ignore-unfixed: false`. ADR-010 D25 defines the CVE assessment (reachability, monthly review, 90-day expiry). Signature checks, protocol restrictions and capped probing do not replace decoder security fixes. The owner fixed the product caps in ADR-010 D26, and #124 sets the measured deadlines; #74 selected RabbitMQ 4.4 classic queues with no consumer timeout; #54 still owns the container OS scan.

## Local Checks

```bash
cd frontend
npm audit --package-lock-only --omit=dev --audit-level=high
```

The Trivy gate is defined in `.github/workflows/dependency-security.yml` and scans the executable Maven artifacts produced by the same Java 21 build used in CI. It runs on every pull request and push to `main`, on a weekly schedule, and on manual dispatch. There are no path filters: the check must be available on every pull request before it can safely be required by branch protection.
