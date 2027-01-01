# Postman Collections

**P17 release gate.** Run the Sprint 3, 6 and 7 suites through `deploy/tests/newman-safe.py`.
Export `COMPOSE_PROJECT_NAME` for the disposable stack and pass its published loopback URL
(`http://127.0.0.1:PORT`). The wrapper needs Docker and the running stack images. A direct import
cannot supply the generated uploads or the separate pre-upgrade database.

For Sprint 3 and 7 the wrapper generates a four-second FFmpeg test pattern and tone in a temporary
directory. Each new movie starts in DRAFT. The real worker encodes the upload. The fixture script
checks Preview, its playlist and a Vietnamese test cue on the bound attempt, submits an explicit
SIDECAR review through the admin API, and only then publishes. The review describes synthetic
test content only. Never apply it to library media. See [ADR-019](../../architecture/adr/ADR-019.md).

For Sprint 6 and 7 the wrapper also runs the checks requiring a visible but unplayable title
on a separate, randomly named Compose project. It creates two movies sharing a genre on V25,
migrates forward with Flyway, registers an independent viewer and runs the original assertions
through that project's Nginx. Both runs must succeed. The wrapper removes only the temporary
upgrade project and volumes. It never disables the gate or copies a session between stacks.

## Prerequisites

Start the local Compose stack through the Nginx edge by following the repository [local development instructions](../../../README.md#run-the-local-stack). With the default environment, the collection uses:

```text
http://localhost
```

If `NGINX_HTTP_PORT` uses a host port other than `80`, change `baseUrl` in the imported environment; for example, `NGINX_HTTP_PORT=127.0.0.1:8088` needs `http://localhost:8088`.

## Run in Postman

1. Import the collection you want to run and the environment file.
2. Select **VoD Platform - Local** as the active environment.
3. Run the complete **VoD Platform - Sprint 2 Auth** collection in its numbered order.
4. Confirm that every request and test passes.

The first request generates a unique synthetic `testEmail` for the run. The ordered flow then:

1. Registers the user.
2. Confirms that duplicate registration is rejected.
3. Confirms that invalid credentials are rejected.
4. Signs in and captures the access token and refresh cookie.
5. Rotates the refresh token and captures the successor.
6. Reads the protected current-profile endpoint.
7. Replays the previous refresh token and receives 401, revoking the session.
8. Confirms that the access token from the revoked session receives 401.
9. Signs in again to start a fresh session for the logout checks.
10. Logs out of the fresh session.
11. Confirms that its refresh cookie receives 401.
12. Confirms that repeated logout is idempotent.
13. Confirms that logout without a cookie is idempotent.

Run the whole collection rather than starting in the middle because later requests depend on variables captured by earlier requests.

## Run with Newman

From the repository root:

```bash
npx --yes newman@6.2.2 run docs/testing/postman/vod-platform-sprint-2-auth.postman_collection.json \
  --environment docs/testing/postman/vod-platform-local.postman_environment.json --silent
```

Newman exits nonzero when a request, assertion, or script fails. `--silent` prevents failed assertions from printing token-bearing response values. The command does not write runtime tokens back to the committed environment file unless an explicit export option is added.

CI runs this collection after the PostgreSQL auth regression script against a unique, disposable Compose project
and removes its volumes on exit. The auth collection exercises the auth endpoints through Nginx. Separate CI
steps exercise object storage and the media pipeline. The object-store image availability and maintenance
decision remains tracked in Issue #14.

## Sprint 3 Catalog Collection

`vod-platform-sprint-3-catalog.postman_collection.json` (**VoD Platform - Sprint 3 Catalog**) checks the catalog through Nginx in 31 numbered requests plus upload, publication and stale archive checks:

- administrator genre creation and selection by UUID (including a duplicate `409 GENRE_CONFLICT`), people (create and search) and movies,
- conditional publication and archive, a repeated stale archive returning `409 CATALOG_VERSION_CONFLICT`, and restore with the archived version,
- visibility: a draft, an archived and a restored draft movie return `404 TITLE_NOT_FOUND` on viewer routes for every role, while the administrator reads them on admin routes;
- `403` for a regular user on admin genres, people, movies and movie creation, and `401` without a token;
- the public list: Vietnamese title order (Ánh Sáng < Avatar < Đất Rừng Phương Nam < Zootopia, which needs the ICU collation of ADR-009), page metadata, `size=1` paging and an empty page beyond the end, and the archived movie dropping out.

It needs an administrator. Register an account and grant `ROLE_ADMIN` with the SQL in [docs/deployment/README.md](../../deployment/README.md#first-administrator), or run `deploy/tests/newman-catalog-admin.py`, which does both against a disposable Compose project, using `NEWMAN_ADMIN_EMAIL` and `NEWMAN_ADMIN_PASSWORD`. Then pass the credentials at run time instead of saving them in the environment file:

```bash
export COMPOSE_PROJECT_NAME
python3 deploy/tests/newman-safe.py docs/testing/postman/vod-platform-sprint-3-catalog.postman_collection.json \
  -e docs/testing/postman/vod-platform-local.postman_environment.json --env-var "baseUrl=$base_url" \
  --env-var "adminEmail=$NEWMAN_ADMIN_EMAIL" --env-var "adminPassword=$NEWMAN_ADMIN_PASSWORD"
```

Every run creates its own genre, person and movies with a unique suffix, so it tolerates existing catalog data. Use a fresh admin email per run: the helper accepts an existing account but cannot change its password.

## Sprint 4 Upload Collection

`vod-platform-sprint-4-upload.postman_collection.json` (**VoD Platform - Sprint 4 Upload**) checks the admin upload endpoint `POST /api/v1/admin/episodes/{episodeId}/video` through Nginx in 10 numbered requests:

1. signs in as the administrator;
2. registers a regular user;
3. signs in as that user;
4. rejects an anonymous upload with `401 UNAUTHORIZED` (authorization runs before the multipart body is parsed);
5. rejects the regular user's upload with `403 FORBIDDEN`, also before parsing;
6. rejects a text file with `400 UNSUPPORTED_VIDEO_TYPE`;
7. rejects an upload for a missing episode with `404 EPISODE_NOT_FOUND`;
8. rejects an upload for a movie with a seeded in-flight asset with `409 VIDEO_UPLOAD_IN_PROGRESS`;
9. rejects an oversized file with the backend `413 PAYLOAD_TOO_LARGE` ApiError, passed through the edge;
10. accepts a valid upload with `202` and status `QUEUED`.

Every error body must carry a safe `requestId` (`[A-Za-z0-9._-]{1,64}`) and no storage internals; the `202` body carries no `requestId` and no internal keys.

Prerequisites:

- An administrator promoted with the documented first-administrator SQL, as for the Sprint 3 collection (`deploy/tests/newman-catalog-admin.py` does both steps).
- `deploy/tests/newman-upload-fixtures.py --project <disposable project> --base-url <loopback URL> --fixtures-dir <directory>` generates `valid.mp4`, `note.txt` and a 1.5 MiB `oversize.mp4` in that directory, seeds two DRAFT titles with one episode each in the project's PostgreSQL container and prints `uploadEpisodeId=...` and `inFlightEpisodeId=...`. The in-flight episode gets a QUEUED asset/job pair already marked published, so the 409 does not depend on worker timing. The helper refuses the default `vod-platform` project and non-loopback URLs. Run it before every collection run: after request 10 the upload episode has an in-flight asset, so a rerun with the same `uploadEpisodeId` gets `409`.
- The backend must run with `MAX_UPLOAD_SIZE_MB=1`, as the CI full-stack step does; otherwise the 1.5 MiB file is accepted and request 9 fails.

Run Newman with `--working-dir` pointing at the generated files, because the collection's form-data files are relative names:

```bash
npx --yes newman@6.2.2 run docs/testing/postman/vod-platform-sprint-4-upload.postman_collection.json \
  -e docs/testing/postman/vod-platform-local.postman_environment.json \
  --working-dir "$UPLOAD_FIXTURES_DIR" --env-var baseUrl=http://127.0.0.1:18087 \
  --env-var "adminEmail=$NEWMAN_ADMIN_EMAIL" --env-var "adminPassword=$NEWMAN_ADMIN_PASSWORD" \
  --env-var "uploadEpisodeId=$UPLOAD_EPISODE_ID" --env-var "inFlightEpisodeId=$IN_FLIGHT_EPISODE_ID" --silent
```

The Postman app needs absolute file paths for form-data files: reselect the generated files in requests 04-10 before running the collection there.

CI runs this collection in the full-stack step, after the Sprint 3 catalog collection, against the same disposable Compose project and administrator. `MAX_UPLOAD_SIZE_MB=1` is set for that step only, the fixtures are generated under `$RUNNER_TEMP`, the two movie IDs are passed with `--env-var`, and `--silent` keeps only the exit status. The accepted upload streams to the project's private raw bucket, which is removed with the project's volumes on exit.

## Sprint 6 Streaming Collection

[VoD Platform - Sprint 6 Streaming](vod-platform-sprint-6-streaming.postman_collection.json) exercises the episode
playback and progress endpoints and Continue Watching through Nginx. It checks anonymous access, a hidden title,
a visible episode without READY video, playback of the encoded asset, invalid progress, an outdated asset ID,
server-normalized progress, isolation between two viewers, and the unfinished-to-finished list transition.
The collection reads back persisted progress on the same asset. The P04 requests save a personal rating, check the rated page and statistics, then delete the rating.
The P-CL1 requests create and rename a list, add and look up a title, read the page and remove the item and list.
The P03 requests cover tracking status, library and
history pages, all deletion scopes, watched and unwatched, restart and hide. They check private response caching,
viewer isolation and rejection of a delayed progress save. The backend PostgreSQL test
[`unknownDurationsAndShorterReplacementNormalizeEveryResponse`](../../../backend/common/src/test/java/com/vodplatform/common/ProgressApiIntegrationTests.java)
checks how reads normalize existing progress after a replacement.

The CI [full-stack step](../../../.github/workflows/ci.yml) runs the collection on its disposable Compose project
immediately after the worker smoke. The smoke waits up to 300 seconds for its encoding job and verifies the READY
asset through the edge before writing four fixture UUIDs. The collection uses the same asset and needs no upload,
admin session, or additional polling.

To reproduce locally, start a disposable Compose project with a loopback edge in `CORS_ALLOWED_ORIGINS`.
Set `NEWMAN_ADMIN_EMAIL` and `NEWMAN_ADMIN_PASSWORD` to synthetic credentials and run
`deploy/tests/newman-catalog-admin.py` for that project's administrator. In Bash, set `COMPOSE_PROJECT_NAME` to that
project and `base_url` to its loopback origin, then run from the repository root.

```bash
fixture_file=$(mktemp)
trap 'rm -f "$fixture_file"' EXIT
python3 deploy/tests/worker-stack-smoke.py --project "$COMPOSE_PROJECT_NAME" --base-url "$base_url" \
  --streaming-fixtures "$fixture_file" &&
mapfile -t streaming_ids < "$fixture_file" &&
python3 deploy/tests/newman-safe.py docs/testing/postman/vod-platform-sprint-6-streaming.postman_collection.json \
  -e docs/testing/postman/vod-platform-local.postman_environment.json --env-var "baseUrl=$base_url" \
  --env-var "readyEpisodeId=${streaming_ids[0]}" --env-var "readyAssetId=${streaming_ids[1]}" \
  --env-var "hiddenEpisodeId=${streaming_ids[2]}" --env-var "emptyEpisodeId=${streaming_ids[3]}"
```

The fourth ID is reserved for the V25 fixture. Only the upgraded stack creates that episode. The two viewers register and sign in with the shared synthetic password. Each auth request sends
`Origin`. The cookie jar is disabled and each logout sends its own refresh cookie explicitly. The CI wrapper
allows only static item and assertion names in failure diagnostics. Dispose of the test project and its volumes
to remove the two users, their progress, and the media and catalog fixtures.

## Sprint 7 Catalog and Search Collection

[VoD Platform - Sprint 7 Catalog and Search](vod-platform-sprint-7-catalog-search.postman_collection.json)
covers search and suggestions, alias replacement and reads, franchise CRUD and member order, admin episode CRUD
and order, and the viewer episode list and detail. P-B1 also checks effective part roles, admin-only bulk creation,
film and archived-label conflicts, ordered drafts and replay rejection. A published movie, a draft movie, and an archived series share
an alias. The collection checks that search and suggestions return only the published match for both roles, and
that search counts exclude the hidden matches. It covers the ADR-015 D6 query rules, missing bodies, and viewer
403 responses on the admin endpoints.

The V34 cases use the created genre UUID, read order versions from the parent lists, and check that metadata
changes leave order versions alone. Replaying a committed append must still report retained label conflicts.
All catalog version values travel as decimal strings.

The [P20a Browse checks](../BROWSE.md) resolve the unique fixture genre, match both published films
in UUID order for the unrated viewer, exclude the two V25 movies from playable progress, check no-store on both pages
and verify both field names on a conflicting rating request.

The [M3 Search checks](../BROWSE.md#m3-search-backend) combine type, genre, year, tracking and unrated
filters with personal ordering on the shared alias, check no-store and verify that a scalar and array type
conflict names both fields. The original Search and Suggestions requests still run.

The RC-1 requests exercise [similar titles](../../architecture/adr/ADR-015.md#d12-similar-titles-rc-1-backlog-issue-813)
through the same edge. They check authentication, the size ceiling, a hidden subject for an administrator and an empty
list on the upgraded stack. The second legacy movie shares the genre but has no playable
asset, so visible-franchise exclusion cannot mask a playability regression. PostgreSQL tests in
[SimilarTitlesApiIntegrationTests](../../../backend/common/src/test/java/com/vodplatform/search/SimilarTitlesApiIntegrationTests.java)
cover populated responses, ranking, franchise visibility, the statement count and concurrent changes.

The [RC-2 checks](../RECOMMENDATIONS.md) require authentication for the personal row and verify that a fresh
viewer receives a null seed, empty items and `Cache-Control: no-store` through Nginx.

Run the entire collection against a disposable Compose project with a loopback edge listed in
`CORS_ALLOWED_ORIGINS`. The collection creates its own catalog fixtures through the admin API, and registers a
fresh viewer on every run. The admin franchise check reads the first 100 entries sorted by name. If a reused
project puts the new franchise on a later page, rerun against a fresh disposable project.

Provision a synthetic admin with the existing helper, then use the same command as the
[Skeleton full-stack step](../../../.github/workflows/ci.yml). Set `COMPOSE_PROJECT_NAME`,
`NEWMAN_ADMIN_EMAIL`, `NEWMAN_ADMIN_PASSWORD`, and `base_url` for that test project.

```bash
export NEWMAN_ADMIN_EMAIL NEWMAN_ADMIN_PASSWORD
python3 deploy/tests/newman-catalog-admin.py --project "$COMPOSE_PROJECT_NAME" --base-url "$base_url"
python3 deploy/tests/newman-safe.py docs/testing/postman/vod-platform-sprint-7-catalog-search.postman_collection.json \
  -e docs/testing/postman/vod-platform-local.postman_environment.json --env-var "baseUrl=$base_url" \
  --env-var "adminEmail=$NEWMAN_ADMIN_EMAIL" --env-var "adminPassword=$NEWMAN_ADMIN_PASSWORD"
```

Export `COMPOSE_PROJECT_NAME` before running the wrapper. Auth requests send the
configured Origin. The cookie jar is disabled and each logout sends its own refresh cookie. Keep credentials
and tokens out of exports. The wrapper emits allowlisted item and assertion names on failure. Remove the
disposable project's volumes to clear the synthetic accounts and catalog fixtures.

## Test Data and Secret Safety

- `testPassword` is a synthetic local-only value, not a real credential.
- The collection generates a new synthetic email on every ordered run.
- Synthetic users remain in the local PostgreSQL volume after a run. The Sprint 3 collection leaves its catalog fixtures, and the Sprint 4 upload collection leaves two seeded movies, an in-flight QUEUED asset/job pair and a raw object; run them only against a disposable project.
- Access-token and refresh-cookie variables start empty and are marked as secrets.
- Do not export or commit an environment after it has captured live tokens.
- Do not point this collection at a shared or production deployment without an explicit test-data and cleanup plan.

## Contract Notes

The notes below concern the Sprint 2 auth collection.

The collection follows ADR-012 Issue 6.9: auth requests send `Origin: {{baseUrl}}`; refresh/logout send no body. Explicit `Cookie` headers and a disabled jar make Secure cookies work under Newman 6.2.2 on loopback HTTP and prevent duplicate cookies. Login/refresh assert no refresh token in JSON and validate HttpOnly, Secure, SameSite, host-only scope, path and lifetime. Replay/401 and logout assert the clearing cookie. Runtime cookie variables are secret and never exported or printed; keep `--silent` when running Newman.

`baseUrl` must be an origin listed in `CORS_ALLOWED_ORIGINS`. A non-default edge port needs its own entry for the auth Origin check. Logout is public/idempotent 204, always clears the cookie and ignores any request body. Refresh state failures return 503 and do not clear the cookie. Backend full-context tests validate every auth response against `API-CONTRACT.yaml` and exercise the Origin/Fetch-Site matrix.

The Sprint 2 collection includes no test-only RBAC probe; the admin catalog and upload authorization checks live in the Sprint 3 and Sprint 4 collections. Frontend route guards are not a backend authorization boundary.
