# Deployment Docs

Use this folder for Phase 5 deployment and operations artifacts.

## Planned Contents

- `DEPLOYMENT.md`
- `ROLLBACK.md`
- `BACKUP-RESTORE.md`
- `RUNBOOK.md`
- VPS setup notes
- production environment checklist

## Purpose

- document Oracle Cloud Free Tier VPS deployment
- document HTTPS and Nginx setup
- document backup, restore, and rollback
- document operational checks for the public demo

## Boundary

Do not put business requirements or implementation code here. Deployment docs should describe how to operate the implemented system.

## Worker HLS filesystem

The worker verifies the byte ceiling's filesystem assumptions before it starts the encoding listener.
The volume containing `WORKER_TEMP_DIR` must use ext4 with 4 KiB blocks and have no `stripe` mount option.
The container must be able to read the mount's device and ext4 preallocation values in `/proc/self/mountinfo`
and `/sys`, and the host's online CPU list. The worker flushes and removes a one-byte probe on that volume.
Startup fails if it cannot verify these conditions. See [ADR-016 D2](../architecture/adr/ADR-016.md#d2-the-accounting-rule).

## Browser session upgrades

For Issue 6.10, set `JWT_ACCESS_TOKEN_TTL_MINUTES=5` in existing environment files before starting the new backend.
The old value `60` fails startup. The allowed ranges are 1–15 minutes for access tokens and 1–30 days for
`JWT_REFRESH_TOKEN_TTL_DAYS`, which now sets the absolute session lifetime. The default session lifetime is 7 days.

Apply Flyway V6 before serving traffic. It leaves existing users and refresh rows in place. Existing refresh rows lack
a session ID and return 401 on use. Existing access tokens lack `sid` and `ver` and also return 401. Each browser must
sign in once after the upgrade. The daily cleanup subsequently removes legacy refresh rows.

### Upgrade from before Issue 6.9

Deploy the backend and SPA together: refresh/logout no longer accept a JSON token, and login/refresh no longer
return one. Old SPA bundles sign out once after this upgrade; reload to get the new bundle and sign in again.
The Issue 6.9 cookie change requires no database migration. A direct upgrade to Issue 6.10 also requires Flyway
V6 before serving traffic.

For a local `.env` created before Issue 6.9, update the existing value explicitly; new Compose defaults do not replace it:

```dotenv
CORS_ALLOWED_ORIGINS=http://localhost,http://localhost:5173
```

Add any non-default edge origin, for example `http://localhost:8088`. Keeping only the old Vite origin makes login from the Compose edge return 403 `ORIGIN_NOT_ALLOWED`. Production must instead list its public HTTPS origin.

Set `CORS_ALLOWED_ORIGINS` to the browser-visible public origin (include a non-default port). Refresh/logout require an exact allowed `Origin`, independently of Nginx's forwarded origin and CORS. An empty allowlist fails production preflight. Leave `AUTH_COOKIE_SECURE=true`; production preflight rejects false. Local false is restricted at application startup to a nonempty loopback-only allowlist. Loopback HTTP works with Secure cookies in Chromium and Firefox; LAN HTTP sign-in does not. Use HTTPS (#136) for other devices.

Auth-state read failures return 503 `AUTH_STATE_UNAVAILABLE` and preserve the cookie. An unconfirmed logout stays
pending in the SPA and must be retried. A rejected refresh returns 401 and clears the cookie.

## Catalog Rename Upgrade (Flyway V7)

Issue 7.1 (#259) renames `movies`, `movie_genres` and `movie_credits` to `titles`, `title_genres` and `title_credits`.
The backend maps those tables, so a backend built before V7 fails against V7, and the reverse. The worker only uses
`encoding_jobs` and `video_assets`, which V7 does not change, but it is drained and stopped too. That way PostgreSQL,
RabbitMQ and object storage cross the cutover together. The release follows the fenced sequence of
[ADR-013](../architecture/adr/ADR-013.md) D13 ("Deployment of every migration slice"). It was rehearsed on a disposable
stack for #259. Set `C` to the Compose command of the deployment, as in
[Production Credential Preflight](#production-credential-preflight), and `PROJECT` to its project name.

**Before the window**

- These steps assume one deployment directory whose checkout is switched between releases with Git. The deployed
  `nginx.conf` and the environment file stay in place, so every Compose command resolves the same bind sources. The
  application database is not named `postgres` (the Compose default is `vod_platform`). A production layout with its
  own files, such as an HTTPS listener or an overlay, is defined by #136 and adapts these steps.
- Check that PostgreSQL, RabbitMQ and MinIO are healthy and that their init services have completed. The commands
  below use `--no-deps`, so nothing is started implicitly.
- Record the commit of the running release (V6). A rollback switches the checkout back to it, so that its Compose file
  and migration bundle are used.
- Tag the image each running service uses, for example
  `docker image tag "$(docker inspect --format '{{.Image}}' "$($C ps -q backend)")" "$PROJECT-backend:pre-v7"`, and the
  same for `worker` and `frontend`.
- Switch the checkout to the V7 release and build the new images with `$C build backend worker frontend`.

**The window**

1. **Stop new uploads.**
   - Keep a copy of the deployed Nginx configuration file. Compose bind-mounts it from the host, so the change below
     outlives a restart until it is undone.
   - Close the upload location in that file so that it answers 503. Compose mounts it as a single file, so change it by
     overwriting its content in place (for example `cp` a prepared copy over it), never by moving or renaming a file
     into its place: the running container keeps seeing the old file. The same applies whenever the saved copy is put
     back below.
   - Check the configuration the container sees with `$C exec nginx nginx -T`, then reload gracefully with
     `$C exec nginx nginx -s reload`.
   - A new upload `POST` must now get 503, while `/api/v1/health` still returns 200.
   - Uploads already accepted finish on the previous Nginx worker generation. Wait until those worker processes have
     exited. Do not cut an accepted upload. If the drain takes longer than the window allows, abort the cutover:
     copy the saved content back in place, reload, and check that an unauthenticated upload `POST` gets the backend's
     401 again, not 503.
2. **Stop the edge and the backend:** `$C stop nginx backend`. No job is published any more; the worker keeps
   consuming what the broker already holds.
3. **Drain the worker.**
   - Watch the encoding queue (named by `RABBITMQ_ENCODING_QUEUE`, default `video-encoding-queue`, not its dead-letter
     queue) with `$C exec rabbitmq rabbitmqctl --quiet list_queues -p / name messages_ready messages_unacknowledged consumers`.
   - Watch the database with `SELECT count(*) FROM encoding_jobs WHERE status = 'PROCESSING'`.
   - Wait until `messages_ready` and `messages_unacknowledged` are both 0 and no job is `PROCESSING`, then run
     `$C stop worker`.
   - Record the jobs that are `QUEUED` with `published_at IS NULL`. These are the outbox: the new release's relay
     publishes them after the decision.
   - If you cannot wait, stopping the worker interrupts one encode. It fails as `WORKER_INTERRUPTED` at the next
     start and needs a retry or a new upload ([Encoding Recovery](#encoding-recovery)).
4. **Record, dump and prove the restore.**
   - Record the row counts of `movies`, `movie_genres`, `movie_credits`, `ratings` and `watchlist_items`, and the
     database-level privileges of the runtime roles (`has_database_privilege(<role>, current_database(), 'CONNECT')`
     and `'TEMP'`).
   - Take `pg_dump --format=custom` of the application database. With `pg_restore --create`, the dump also carries the
     database's own ACL and settings. Roles are cluster-wide and are not in it.
   - Prove that it restores:
     - use a disposable PostgreSQL of the same image and ICU settings, started without the application database: leave
       its `POSTGRES_DB` at the default `postgres`;
     - create the owner and the runtime login roles first, as `deploy/postgres-init.sh` does;
     - as the bootstrap superuser (`POSTGRES_USER`), run `pg_restore --create --exit-on-error -d postgres <dump>`.
       This connects to the maintenance database and creates the archived database with its owner, ACL and settings;
     - require exit code 0, a Flyway history ending at 6, the recorded row counts and the recorded database-level
       privileges.
5. **Apply the migration alone:** `$C run --rm --no-deps flyway`.
   - V7 runs in one transaction, so a failed V7 leaves V6 unchanged.
   - The `afterMigrate` grants callback runs in its own transaction after V7. If it fails, V7 can stay committed with
     incomplete grants. Run the same command again (the callback is idempotent) and continue only after it succeeds.

   Then check before starting anything:
   - `flyway_schema_history` shows version 7 as successful;
   - the schema matches the snapshot from the V7 checkout:
     `python3 deploy/tests/schema-snapshot.py --container <postgres container> --user <owner> --database <db>`;
   - the row counts of the renamed tables equal those recorded in step 4;
   - the runtime roles keep exactly their table grants (the privilege query in
     `deploy/tests/title-rename-migration-smoke.sh`).
6. **Decide here,** before any new backend or worker runs.
   - On either path, copy the saved Nginx configuration back in place (as in step 1) before the edge starts.
   - **Roll forward** if step 5 passed:
     - `$C up -d --no-build --no-deps --wait backend worker frontend`;
     - then `$C up -d --no-build --no-deps --wait nginx`.

     `--no-deps` keeps Compose from running `postgres-init` and Flyway again after this point.
   - **Roll back** if anything in step 5 failed:
     - as the bootstrap superuser, connected to the maintenance database `postgres`, drop the application database,
       then run
       `pg_restore --create --exit-on-error -d postgres <dump>`, the same command step 4 proved. It recreates the
       database with its V6 owner, ACL and settings in the same cluster, where the roles already exist. Stop on any
       error;
     - on that database, verify that the Flyway history ends at 6, that the schema matches the V6 snapshot
       (`schema-snapshot.py` from the V6 checkout), that the table grants are exact, and that the database-level
       privileges equal those recorded in step 4;
     - switch the checkout back to the recorded V6 commit, point the image tags back with `docker image tag "$PROJECT-backend:pre-v7" "$PROJECT-backend"`
       and the same for `worker` and `frontend`;
     - start with the same two `--no-deps` commands.
   - After the edge is up on either path, check that uploads are open again: an unauthenticated upload `POST` gets 401
     from the backend, not the 503 of step 1.

   Once the new backend or worker has started, the only way back is forward.

## Episode Cutover Upgrade (Flyway V8)

Issue 7.2 (#260) adds `episodes` and re-keys `video_assets`, `playback_progress` and `watch_history` from the title to
its episode. The V8 backend cannot run against V7 and the reverse, the worker is drained for the same reason as in V7,
and the Nginx upload location in `deploy/nginx/nginx.conf` moves from `/api/v1/admin/movies/{id}/video` to
`/api/v1/admin/episodes/{id}/video`. The backend, worker, Nginx configuration and SPA of V8 therefore ship as one
release. Follow the [V7 procedure](#catalog-rename-upgrade-flyway-v7) with the differences below. This sequence was
rehearsed on a disposable stack for #260.

**Before the window**

- Record the commit of the running release (V7) and tag the image of each running service `pre-v8`, as for V7.
- Build the V8 images without switching the deployment checkout. Check out the V8 release in a separate directory and
  run `docker compose --env-file <the deployment's env file> -p "$PROJECT" -f <V8 directory>/deploy/docker-compose.yml
  build backend worker frontend`. The new images take the project's tags, while the running containers keep the V7
  images. The deployment checkout stays on V7 until Nginx is stopped: Compose bind-mounts `nginx.conf` as a single
  file, and a Git checkout replaces that file with a new one, which a running container does not see. A fence written
  into the V8 file would then never reach the V7 edge.

**The window**

1. **Stop new uploads** as for V7, in the V7 file, whose upload location is
   `location ~ ^/api/v1/admin/movies/[^/]+/video$`.
2. **Stop the edge and the backend**, and 3. **drain the worker**, as for V7. Record the outbox jobs (`QUEUED` with
   `published_at IS NULL`); the V8 relay publishes them after the decision.
4. **Record, dump and prove the restore** as for V7. Record the row counts of `titles`, `title_genres`,
   `title_credits`, `ratings`, `watchlist_items`, `video_assets`, `encoding_jobs`, `playback_progress` and
   `watch_history`. The restored dump must show a Flyway history ending at 7.
5. **Switch the checkout and apply the migration alone.**
   - Copy the saved V7 Nginx configuration back in place, so the working tree is clean, and switch the deployment
     checkout to the V8 release. Nginx is stopped, so nothing reads the file until step 6.
   - Run `$C run --rm --no-deps flyway`. V8 runs in one transaction, so a failed V8 leaves V7 unchanged. If only the
     `afterMigrate` callback fails, run the same command again while every writer is still stopped.

   Then check before starting anything:
   - `flyway_schema_history` shows version 8 as successful;
   - the schema matches the snapshot of the V8 checkout (`schema-snapshot.py`, as for V7);
   - the row counts equal those recorded in step 4;
   - every title has exactly one episode, at ordinal 1, `PUBLISHED`, with its own UUID, and `content_type` is
     `MOVIE`: `SELECT count(*) FROM titles t LEFT JOIN episodes e ON e.title_id = t.id WHERE e.id IS NULL OR e.id =
     t.id OR e.ordinal <> 1 OR e.status <> 'PUBLISHED' OR t.content_type <> 'MOVIE'` returns 0;
   - the runtime roles keep exactly their table grants (the privilege query in
     `deploy/tests/episode-cutover-migration-smoke.py`, with the deployment's role names), and the backend role, not
     the worker role, can read the view `current_episode_assets`.
6. **Decide here,** before any V8 backend or worker runs.
   - **Roll forward** if step 5 passed: start with the same two `--no-deps` commands as for V7. Nginx now reads the
     V8 configuration of the checkout. Then check:
     - the outbox jobs of step 3 get `published_at` and finish;
     - an unauthenticated upload `POST` to `/api/v1/admin/episodes/{id}/video` gets 401 from the backend;
     - the removed path `/api/v1/admin/movies/{id}/video` stores nothing: a multipart body within the 1 MiB edge
       limit gets 400 `MALFORMED_REQUEST` and a larger one 413.
   - **Roll back** if anything in step 5 failed: restore the dump as for V7, switch the checkout back to the recorded
     V7 commit, which also brings back the V7 Nginx configuration, point the image tags back to `pre-v8`, and start
     with the same two commands.

   Once a V8 backend or worker has started, the only way back is forward: PostgreSQL, the broker and object storage
   then move together. Never collapse episodes back into movies and never delete media.

An admin tab of the V7 SPA left open across the window sends no upload body to the removed path: its upload first
reads `GET /api/v1/movies/{id}`, which V8 answers with 404, so it reports that the movie was not found. Reloading the
tab loads the V8 SPA. Old `/movies/...` bookmarks redirect to the new routes.

## Search Foundation (Flyway V9)

Follow the [fenced procedure](#episode-cutover-upgrade-flyway-v8) with V8 as the restore version and V9 as the new release.
Fence the existing episode upload path, stop the edge and writers, drain the worker and verify the V8 backup.
Run `$C run --rm --no-deps flyway` as the existing Compose Flyway owner. Verify V9 history, schema and runtime
grants at the restore checkpoint. The migration creates title aliases and two projection tables with no extension or
bootstrap privilege changes. After the roll-forward decision, start the V9 backend with the edge still stopped.
Startup reconciles missing or differently versioned rows in transactions of at most 100 titles under the catalog write
lock. Reopen the edge after the backend passes startup and readiness.

After the V9 backend starts, keep catalog writes on backends that have the indexer. If an earlier backend wrote to the
catalog after that point, stop catalog writers. In a transaction, delete the derived `title_search_documents` rows as the
schema owner, then start the indexing backend. The startup reconciler rebuilds both search tables from catalog sources.
Title aliases remain in `title_aliases` throughout. [ADR-015 D16](../architecture/adr/ADR-015.md#d16-extensions-and-deployment)

## Search API Upgrade (Flyway V10)

For an existing V9 database, use the [fenced cutover](#episode-cutover-upgrade-flyway-v8) with V9 as the restore point.
Its step 1 names the V7 upload location; on V9, close `location ~ ^/api/v1/admin/episodes/[^/]+/video$` instead, and
stop the edge only after a new upload `POST` to `/api/v1/admin/episodes/{id}/video` gets 503.
Before running Flyway, run `$C run --rm postgres-init` on the application database. It installs and verifies
`pg_trgm` 1.6 in schema `public` with the bootstrap superuser, including on existing volumes. If the check fails, stop before
starting Flyway and inspect the installed schema and version. V10 verifies the same extension as the restricted
Flyway owner. The owner retains `CONNECT` as its only database-level grant.

In step 5 of that procedure, run these checks instead of the V8 ones: `flyway_schema_history` shows version 10 as
successful, the schema matches the snapshot of the V10 checkout (`schema-snapshot.py`), the row counts recorded in
step 4 are unchanged (V10 only verifies the extension and changes no rows), and the runtime roles keep their grants.
The V8 check that every title is a `MOVIE` with one episode does not apply: a V9 catalog may hold other content types.
Check that both Nginx services use the D15 log configuration before reopening the edge. The edge access log keeps the
request ID and upstream fields for diagnosing failed proxies.
Use the [D15 smoke](../../deploy/tests/search-log-privacy-smoke.py) on a separate disposable stack.

## Franchise and Series Administration Upgrade (Flyway V11)

Use V10 as the restore point and V11 as the release. Follow the
[fenced cutover](#episode-cutover-upgrade-flyway-v8) with both images prepared and tagged before the maintenance window.

1. Fence `POST /api/v1/admin/episodes/{episodeId}/video` at the running edge and wait for accepted uploads to finish.
2. Stop the edge and backend, including the outbox relay. Leave the worker connected while it drains.
3. Verify zero ready and unacknowledged encoding messages and zero `PROCESSING` jobs, then stop the worker. Preserve
   queued database jobs that the relay has yet to publish.
4. Dump PostgreSQL. Restore that dump once into a disposable PostgreSQL container with matching roles and extensions.
   Verify migration history through V10 and compare title, episode, media, job, progress, history and projection rows.
5. With every runtime writer still stopped, run the V11 Flyway service under the schema owner role. Check that V11
   succeeded, the [schema snapshot](../../deploy/tests/schema-snapshot.sql) matches, carried row counts are unchanged,
   and existing titles have null franchise membership. Confirm the backend's DML grants on `franchises` and that
   the worker still has only its existing grants. Check both ordinal constraints are deferrable and initially immediate.
6. Decide while still fenced. On a failed migration or check, restore the verified V10 backup and restart the previous
   images. On success, start the new backend and worker, check their health, then start the edge. Once either new
   writer starts, fix forward to keep PostgreSQL, the broker and object storage consistent.

`python deploy/tests/episode-cutover-migration-smoke.py` rehearses the populated V10 dump, restore and restricted-owner
V11 migration in an isolated PostgreSQL fixture. The maintenance window still requires the live drain and decision.

An admin page loaded before V11 sends no `contentType` when it saves a title. V11 requires it on that `PUT`, so the
save gets 400 `VALIDATION_ERROR` and changes nothing; reload open admin pages after the edge reopens.

## Redis Removal Upgrade (#234)

No platform component ever read or wrote Redis: playback progress is committed to PostgreSQL and search reads only
PostgreSQL ([ADR-011 D9](../architecture/adr/ADR-011.md#playback-progress-d9-d14)). From #234 on, the Compose files
define no `redis` service, so the upgrade retires the old container and leaves its volume in place. Set `C` to the
Compose command of the deployment, as in [Production Credential Preflight](#production-credential-preflight).

1. Before switching the checkout, use the **old** Compose files. Record the volumes of the Redis container with
   `docker inspect --format '{{json .Mounts}}' "$($C ps -aq redis)"`. The production overlay mounts the named volume
   `<project>_redis_data`; the local stack keeps `/data` in an anonymous volume that the Redis image declares.
2. Stop and remove only that container: `$C stop redis`, then `$C rm -f redis`. Never add `-v` or `--volumes`.
3. If the checkout is already switched, the old container is an orphan of the project. Find it with
   `docker ps -a --filter label=com.docker.compose.project=<project> --filter label=com.docker.compose.service=redis`,
   use the returned ID in `docker inspect --format '{{json .Mounts}}' <container-id>` to record its volumes, and remove
   only that container with `docker rm -f <container-id>`. Do not use
   `--remove-orphans`, which removes every orphan of the project.
4. Delete `REDIS_HOST`, `REDIS_PORT` and `REDIS_PASSWORD` from the private environment file. Nothing reads them any
   more, and the production preflight no longer requires `REDIS_PASSWORD`.
5. Start the new release with its normal preflight and startup, then check the aggregate health through the edge.

The recorded volumes stay. No script in this repository deletes them, and Compose keeps them without `-v`. They hold
no platform data. To reclaim the space, first get the owner's explicit decision, then check that no container uses the
volume (`docker ps -a --filter volume=<volume-name>` lists nothing) and run `docker volume rm <volume-name>` with the
exact recorded name. Never use `docker compose down -v` or `docker volume prune` for this. A rollback switches back
to the previous checkout and restores the Redis settings in the environment file; nothing depends on the Redis data.

## First Administrator

Registration always assigns `ROLE_USER`, and no administrator account or
password is seeded. To create the first administrator, register the account
through the application, then grant `ROLE_ADMIN` by email with SQL. The email
match uses `lower(email)`, the same identity rule as login
([ADR-008](../architecture/adr/ADR-008.md)).

Local stack shown; for production, replace `--env-file .env` with
`--env-file .env.production` and add `-f deploy/docker-compose.prod.yml`:

```bash
ADMIN_EMAIL='admin@example.com'
docker compose --env-file .env -f deploy/docker-compose.yml exec -T postgres \
  sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v email="$1"' sh "$ADMIN_EMAIL" <<'SQL'
BEGIN;
SELECT id FROM users WHERE lower(email) = lower(:'email') FOR UPDATE;
WITH granted AS (
    INSERT INTO user_roles (user_id, role_id)
    SELECT u.id, r.id
    FROM users u
    JOIN roles r ON r.name = 'ROLE_ADMIN'
    WHERE lower(u.email) = lower(:'email')
    ON CONFLICT DO NOTHING
    RETURNING user_id
), updated AS (
    UPDATE users SET auth_epoch = auth_epoch + 1, updated_at = now()
    WHERE id IN (SELECT user_id FROM granted)
    RETURNING id
)
UPDATE auth_sessions SET revoked_at = now()
WHERE user_id IN (SELECT id FROM updated) AND revoked_at IS NULL;
SELECT count(*) AS admin_role_granted
FROM users u
JOIN user_roles ur ON ur.user_id = u.id
JOIN roles r ON r.id = ur.role_id
WHERE lower(u.email) = lower(:'email') AND r.name = 'ROLE_ADMIN';
COMMIT;
SQL
```

`admin_role_granted` must be `1`; `0` means no account uses that email. The
transaction is idempotent. A new grant revokes existing sessions and requires a new sign-in with the role.

The catalog runtime smoke in CI (`deploy/tests/catalog-runtime-smoke.py`)
promotes its administrator by running the `sh -c` command and the SQL of this
block as written here, so keep the block's form when editing it.

## Disable an account, remove an admin role, or sign out everywhere

Run the following with the same `psql -X -v ON_ERROR_STOP=1` connection as above. Set `user_id` to the verified account
UUID and choose exactly one operation: `disable_account`, `remove_admin_role`, or `sign_out_everywhere`.

```sql
\set user_id '00000000-0000-0000-0000-000000000000'
\set disable_account false
\set remove_admin_role false
\set sign_out_everywhere true

BEGIN;
SELECT id FROM users WHERE id = :'user_id'::uuid FOR UPDATE;
\if :disable_account
    UPDATE users SET status = 'DISABLED' WHERE id = :'user_id'::uuid;
\elif :remove_admin_role
    DELETE FROM user_roles WHERE user_id = :'user_id'::uuid
      AND role_id = (SELECT id FROM roles WHERE name = 'ROLE_ADMIN');
\elif :sign_out_everywhere
    -- The epoch and revocation below are the sign-out operation.
\else
    ROLLBACK;
    \quit
\endif
UPDATE users SET auth_epoch = auth_epoch + 1, updated_at = now() WHERE id = :'user_id'::uuid;
UPDATE auth_sessions SET revoked_at = now() WHERE user_id = :'user_id'::uuid AND revoked_at IS NULL;
COMMIT;
```

Refresh and admin operations enforce the change when the transaction commits. Ordinary bearer and HLS requests enforce
it within 30 seconds. A user who retains an active account can sign in again. Session rows and their refresh tokens
are pruned in batches once they have been expired or revoked for more than 30 days.

## Database Collation

PostgreSQL clusters are created with Vietnamese ICU collation (`POSTGRES_INITDB_ARGS` in `deploy/docker-compose.yml`, ADR-009), so titles and names sort in Vietnamese alphabetical order. The setting only applies when a cluster is first initialised:

- An existing `postgres_data` volume keeps the collation it was created with. To adopt the new one, dump the database, recreate the volume and restore the dump; recreating without a dump deletes the data. Check the active setting with `SELECT datlocprovider, daticulocale FROM pg_database WHERE datname = current_database();` (expect `i` and `vi`).
- After an image change that upgrades ICU (including switching image variants, #54), run `REINDEX DATABASE` before serving traffic, because index order may change.

## Static delivery and compression

The frontend serves Vite's fingerprinted `/assets/` output with a one-year immutable policy.
Keep unversioned files outside that directory. Missing chunks return 404. The shell (including
deep links) and favicon require revalidation. Static text compression starts at 1024 bytes.

The edge supplies `no-store` on 413/502/503/504 responses without an upstream cache policy.
It requests identity encoding from the API and HLS proxy. Only HLS playlists and a narrow subset
of shared Browse JSON opt into gzip. The edge matches the entire raw GET target for the title list,
plain paging or an allowlisted nonpersonal sort with optional paging. Unknown, encoded, repeated
or personal arguments stay uncompressed, including rating sorts without a filter. Manifest access and
`no-store` remain mandatory. Segments, auth, uploads, search (echoes the query), admin and
personal data stay outside the compression allowlist. Recheck those assumptions before HTTPS
(#250) and before adding routes or personalized fields to either compressed representation.

## Edge Port Binding

`NGINX_HTTP_PORT` sets the host address and port that publish the Nginx edge.
The base Compose file and `.env.example` default to `127.0.0.1:80`, so a local
stack is reachable only from the same machine at `http://localhost/`. The local
`JWT_SECRET` in `.env.example` is a public placeholder, and anyone who can
reach an edge that uses it can sign access tokens for any account, including
`ROLE_ADMIN`.

To show a local stack to other devices on a trusted network, first replace
`JWT_SECRET` in `.env` with a random value of at least 32 bytes that is not the
placeholder. Then set `NGINX_HTTP_PORT=80` (every interface) or
`NGINX_HTTP_PORT=<LAN address>:80` and recreate the stack. The README section
[LAN access for a demo](../../README.md#lan-access-for-a-demo) lists the steps.
Return to `127.0.0.1:80` when the demo ends.

On a non-default port, include it in the browser URL, for example `http://localhost:8088`.
Same-origin requests need no CORS allowlist entry: Nginx overwrites the forwarded host, port,
scheme and client IP, and clears RFC `Forwarded`. The port comes from the browser's Host authority
(including bracketed IPv6), otherwise 80 for HTTP or 443 for HTTPS, never the container port.
Tomcat's native valve accepts these values only from Nginx's fixed `/32` on `vod_proxy`;
outside Compose it trusts only loopback. A private address alone confers no trust.
Keep the backend port unpublished; only Nginx may publish service ports. Cross-origin clients
still need the CORS allowlist. ADR-012's separate auth Origin check is implemented by Issue 6.9.
Spring's HSTS writer is disabled; HTTPS/HSTS rollout remains an edge decision (#72, #136).
A load balancer or CDN in front of Nginx requires explicit `real_ip` configuration and a review
of `X-Forwarded-For` and client-IP trust before deployment (#51, #136).

### Proxy Network Configuration

Only Nginx/backend join `vod_proxy`; frontend stays on `vod_edge` with Nginx, and backend also
joins `vod_internal`. The link is IPv4-only and preserves backend egress. Defaults work with plain
`docker compose up`: `VOD_PROXY_SUBNET=10.94.250.0/29`, `VOD_PROXY_NGINX_IP=10.94.250.2`,
`VOD_PROXY_BACKEND_IP=10.94.250.3`. Both addresses are static so backend startup cannot take the
trusted proxy IP and backend recreation preserves Nginx's upstream address.

The edge uses Docker DNS (127.0.0.11, IPv4) for both service names. The shared upstream zones
and native `resolve` require Nginx 1.27.3 or later (tested on 1.27.5). A five-second validity
trades a small ongoing DNS load for address refresh without restarting the edge. A lookup times
out after two seconds. Neither setting bounds the outage: DNS failures, stale peers, connection
timeouts and application startup can still produce transient 502/504 responses. Check aggregate
health and the SPA after recreation. Never replay an interrupted upload automatically.

CI exercises a real backend address change on its disposable proxy link before the application
smokes. `deploy/tests/nginx-routing-smoke.sh` replaces the frontend on an isolated bridge.
Both check the edge container identity and start time across recovery.

If Docker reports `Pool overlaps` or `address already in use`, inspect existing host/Docker routes
and choose an unused IPv4 subnet. Change **all three** variables together in the protected env
file. Addresses must be distinct usable members, excluding network, gateway (normally `.1`) and
broadcast. Compose derives backend trust from the Nginx address automatically. Recreate backend
and Nginx after changing these values; changing the subnet also requires recreating the network.
Confirm the Compose project and recoverable backups first: as in the #106 upgrade, use
`$C down --remove-orphans` **without `--volumes` or `-v`**, then `$C up -d --wait`; named volumes
are preserved. Never remove another project's network to resolve a collision.

Upgrade from the pre-#94 topology: after preflight, `$C up -d --wait --force-recreate backend frontend nginx`
creates `vod_proxy`, removes backend from `vod_edge` and recreates the three services. Volumes
are untouched. Verify aggregate health, same-origin login and the frontend/internal-peer negative
probes. Disposable smoke stacks use their own /29, excluding this deployment default; CI's main
full stack deliberately uses the defaults.

Production publishes the edge on the public interface, so `.env.production`
must set `NGINX_HTTP_PORT=80` explicitly. The production overlay fails during
configuration when the value is missing or empty, and the
`production-config-check` service accepts only a port or `IPv4:port` and
rejects a loopback binding (`127.*`), hostnames such as `localhost`, and IPv6
in any notation before Nginx or the infrastructure services start. HTTPS keeps
the `NGINX_HTTPS_PORT` default of `443`.

## Production Credential Preflight

The production overlay must be supplied together with the local baseline:

```bash
docker compose \
  --env-file .env.production \
  -f deploy/docker-compose.yml \
  -f deploy/docker-compose.prod.yml \
  config --quiet
```

Keep `.env.production` outside version control and restrict it to its owner
(for example, mode `0600` on Linux). Generate independent values rather than
copying the local template. If a value contains `$`, follow Docker Compose's
env-file quoting rules so it is not interpolated unexpectedly. The file must
provide non-empty, non-default values for:

- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_OWNER_USER`
- `POSTGRES_OWNER_PASSWORD`
- `POSTGRES_BACKEND_USER`
- `POSTGRES_BACKEND_PASSWORD`
- `POSTGRES_WORKER_USER`
- `POSTGRES_WORKER_PASSWORD`
- `RABBITMQ_USERNAME`
- `RABBITMQ_PASSWORD`
- `RABBITMQ_BACKEND_USERNAME`
- `RABBITMQ_BACKEND_PASSWORD`
- `RABBITMQ_WORKER_USERNAME`
- `RABBITMQ_WORKER_PASSWORD`
- `MINIO_ACCESS_KEY`
- `MINIO_SECRET_KEY`
- `MINIO_BACKEND_ACCESS_KEY`
- `MINIO_BACKEND_SECRET_KEY`
- `MINIO_WORKER_ACCESS_KEY`
- `MINIO_WORKER_SECRET_KEY`
- `JWT_SECRET`

`POSTGRES_USER`/`POSTGRES_PASSWORD` (the cluster's bootstrap superuser) and
`RABBITMQ_USERNAME`/`RABBITMQ_PASSWORD` (the broker administrator) are reserved
for the servers, the one-shot `postgres-init` job, broker definitions and
explicit operator maintenance (#106). Flyway migrates as the schema owner
(`POSTGRES_OWNER_*`); the backend and worker receive only their own
`POSTGRES_BACKEND_*`/`POSTGRES_WORKER_*` and `RABBITMQ_BACKEND_*`/`RABBITMQ_WORKER_*`
identities. The roles, grants
and permission patterns are in
[Service identities and network](../architecture/INFRASTRUCTURE.md#service-identities-and-network).
User names must differ from the other identities of the same service, and no
secret may be reused by any other identity, including the storage secrets and
`JWT_SECRET`. PostgreSQL role names use lowercase letters, digits and `_`, do
not start with `pg_` and have at most 63 characters. Leave `SPRING_DATASOURCE_URL` unset: the
backend and worker derive it from `POSTGRES_HOST`, `POSTGRES_PORT` and
`POSTGRES_DB` exactly as Flyway does, and preflight rejects an explicit URL
that differs.

Root storage keys are reserved for bootstrap and explicit operator maintenance, inside a one-off internal `minio-init` container; applications receive only scoped identities. Supply distinct backend/worker identities and secrets, also distinct from root, before rerunning `minio-init` and starting the applications on an existing volume. Do not reuse an operator account or attach extra policies/groups to these dedicated users. See [the IAM policy and SDK contract](../architecture/INFRASTRUCTURE.md#storage-identities-and-policies); account provisioning does not require deleting storage data. All three storage access keys require at least three characters, no `=` or `,`, and no leading/trailing whitespace; all three secrets require at least eight characters. Preflight reports the variable name only.

It must also set `NGINX_HTTP_PORT=80`, as described in
[Edge Port Binding](#edge-port-binding).

The overlay passes JVM options to the backend and worker through `JAVA_TOOL_OPTIONS` (#124):
`-XX:MaxRAMPercentage=65 -XX:+ExitOnOutOfMemoryError` for the backend and
`-XX:MaxRAMPercentage=30 -XX:+ExitOnOutOfMemoryError` for the worker. Each heap then follows its container
memory limit, and an `OutOfMemoryError` ends the JVM, so `restart: unless-stopped` replaces it. Without the
exit, a JVM that ran out of memory could keep passing the TCP health check. The worker's share is smaller
because FFmpeg runs inside the same memory limit. `.env.production` may override the defaults with
`BACKEND_JAVA_TOOL_OPTIONS` and `WORKER_JAVA_TOOL_OPTIONS`. The preflight then requires
`-XX:+ExitOnOutOfMemoryError` as the last `ExitOnOutOfMemoryError` setting, and a last `-XX:MaxRAMPercentage`
that is a whole number from 1 to 100. It rejects `-Xmx`, `-Xms`, `-Xmn`, `-XX:MaxHeapSize`, `-XX:InitialHeapSize`,
`-XX:MinHeapSize`, `-XX:NewSize`, `-XX:OldSize`, `-XX:MaxRAM` and `-XX:-UseContainerSupport`, which would let a
heap ignore its memory limit, and quotes and
backslashes, which the JVM would parse differently. The [worker encode measurement](../testing/WORKER-ENCODE-MEASUREMENT.md)
records the resulting heaps and memory peaks, from which the owner confirms or changes these defaults.

The production-only `production-config-check` service rejects the published
development placeholders and a loopback-bound edge before PostgreSQL,
RabbitMQ, MinIO, or Nginx can start. It reports only the rejected variable name
and never its value. Each application, Flyway and each initialization job
receives only the identity listed above for it; no two services share a
credential. Starting production applications or
provisioning with `--no-deps` is unsupported because that option bypasses the
dependency gates. The one intended production exception is the explicit root
maintenance shell below, after preflight and the target storage server have
been verified; it must not start applications or replace the normal init path.

The preflight validates the configuration being supplied; it does not itself rotate persisted credentials. A subsequent `minio-init` run updates the configured scoped storage secrets and re-enables those users. Use [Service Identity Rotation](#service-identity-rotation) for PostgreSQL and RabbitMQ, and the storage procedure below for Silo.

Run the repository regression check before a deployment:

```bash
sh deploy/tests/production-config-smoke.sh
```

The script uses synthetic test-only values. It verifies that local Compose
still accepts its development defaults and publishes the edge on loopback only,
missing production values fail during configuration, published defaults and a
loopback-bound edge fail the runtime preflight, invalid storage key/secret formats fail with variable names only, and non-default values pass.
It also checks that every PostgreSQL, RabbitMQ and storage identity is
independent, that unsafe role names fail, that a datasource
URL differing from Flyway's fails, and that each service receives only its own
identity. `python3 deploy/tests/service-identity-smoke.py --project <name>`
proves on a fresh disposable stack that each PostgreSQL role
can do only its own operations; see [Testing Docs](../testing/README.md#service-identity-checks-106).

The smoke also checks that the JVM options reach both the preflight and the JVMs, and that the preflight rejects an
override without the `OutOfMemoryError` exit.

## Service Identity Rotation

This is an operator procedure for an explicitly authorized environment, with the
same precautions as the storage procedure below: confirm the Compose project and
environment file, keep a recoverable backup and the previous configuration,
never print secrets, enable shell tracing or pass secrets as arguments. The
examples use production; for a local stack use `--env-file .env` and the base
file only. `C` stands for the full command prefix:

```bash
C="docker compose -p $PROJECT --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml"
```

**PostgreSQL application roles.** Generate a new independent secret for the
affected `POSTGRES_OWNER_PASSWORD`, `POSTGRES_BACKEND_PASSWORD` or
`POSTGRES_WORKER_PASSWORD`. `postgres-init` sets the configured passwords on
every run, so run `$C run --rm production-config-check`, then
`$C run --rm postgres-init`, and stop if either fails. Then recreate only the
consumer: `$C run --rm flyway` for the owner, `$C up -d backend` or
`$C up -d worker` for an application role. Verify aggregate `/actuator/health`
for the backend; it does not check the worker. After a worker rotation, require
HTTP 200 from the worker's internal health endpoint, as in step 3 of
[Storage Identity Rotation and Revocation](#storage-identity-rotation-and-revocation).

**PostgreSQL bootstrap superuser.** `POSTGRES_PASSWORD` is applied only when the
volume is first initialized, and the user name cannot change afterwards. Set the
new password inside the container over the local socket, where psql prompts for
it, then store the same value in the environment file and confirm it by rerunning
`production-config-check` and `postgres-init`:

```bash
$C exec postgres sh -c 'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password"'
```

**RabbitMQ.** The broker imports its definitions at every boot, which overwrites
the configured users' passwords and permissions, so a changed broker secret needs
a broker restart. After preflight, run `$C up -d rabbitmq` and then `$C up -d`
for the affected application. Restarting the broker interrupts both applications
briefly; the durable queue keeps its persistent jobs, and the relay retries jobs
whose publication was not confirmed ([Encoding Recovery](#encoding-recovery)).
Verify the backend through aggregate `/actuator/health` and the worker through
its internal health endpoint (step 3 of the storage rotation).

**Retired identities.** Changing a user name leaves the old identity in place.
For RabbitMQ, run `$C exec rabbitmq rabbitmqctl delete_user "$OLD_USER"` after
the new user works. For PostgreSQL, rerun `postgres-init` and Flyway with the new
name first: init moves the relations to a new owner, and Flyway grants the
application roles. Then remove the reviewed old role; the guard refuses the
bootstrap user and any configured role:

```bash
OLD_ROLE='reviewed_retired_role'   # never the bootstrap user or a configured role
$C exec -T postgres sh -c '
  for active in "$POSTGRES_USER" "$2" "$3" "$4"; do [ "$1" != "$active" ] || exit 1; done
  psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v old="$1" -v owner="$2"' \
  sh "$OLD_ROLE" "$POSTGRES_OWNER_USER" "$POSTGRES_BACKEND_USER" "$POSTGRES_WORKER_USER" <<'SQL'
REASSIGN OWNED BY :"old" TO :"owner";
DROP OWNED BY :"old";
DROP ROLE :"old";
SQL
```

Export the three configured role names from the environment file first. A
non-zero exit means nothing was dropped or the role still holds privileges
elsewhere; investigate before retrying.

**Adopting #106 on an existing deployment.** Plan a maintenance window and take
a recoverable PostgreSQL backup first. If the deployment still uses RabbitMQ 3.13,
follow [RabbitMQ Upgrade (#74)](#rabbitmq-upgrade-74) before starting the stack
with the new broker image. With the #106 revision checked out and the new
variables in the protected environment file:

1. Run `$C run --rm production-config-check` and stop if it fails. The check
   has no network, so it does not touch the running stack.
2. Run `$C down --remove-orphans`, never with `--volumes` or `-v`. #106 makes
   `vod_internal` an `internal: true` network and moves `nginx` and `frontend`
   to `vod_edge`. Compose recreates a network whose definition changed, but it
   disconnects only the services the new configuration attaches to it, so a
   plain `up` fails while the old `nginx` and `frontend` containers still hold
   endpoints, after it has already stopped the data services. `down` removes
   the project's containers and networks and keeps the named volumes.
3. Run `$C up -d --wait` and verify aggregate `/actuator/health`.

The first `postgres-init` run transfers the existing tables to the schema owner
and removes `PUBLIC` access. It fails at `role membership check` if a configured
role already exists and holds a membership in another role, such as
`pg_read_all_data`: review the grant, `REVOKE` it as the bootstrap superuser,
and rerun `postgres-init`. Because the applications held the bootstrap
PostgreSQL and RabbitMQ identities before #106, rotate both bootstrap passwords
afterwards as above, just as the storage root pair is rotated after #169.

## Storage Identity Rotation and Revocation

This is an operator procedure for an explicitly authorized environment. Confirm the Compose project, environment file and storage volume before changing identities. Take a recoverable backup and preserve the previous configuration securely. Never print secrets, enable shell tracing, pass secrets as CLI arguments, or paste IAM inventories into logs/issues. Keep storage ports unpublished.

Init creates or overwrites the configured backend/worker users, re-enables them and attaches the corresponding policy. It does not remove an old user when an access key changes, detach other policies or reconcile unconfigured identities. A manual disable is undone if that key is still configured on the next init. Keep these dedicated users free of other policies, groups and child credentials.

### Routine Secret Rotation

1. Generate a fresh independent random secret in the protected environment file for the affected `MINIO_BACKEND_SECRET_KEY` or `MINIO_WORKER_SECRET_KEY`, retaining its access key. Follow the preflight format rules; do not put the value in command history.
2. During an approved interruption of affected reads/writes, require preflight and `minio-init` to exit 0, then apply the updated environment to only the affected app through the normal production dependency path. Select `backend` for `MINIO_BACKEND_*` or `worker` for `MINIO_WORKER_*`; do not restart both for a single-role rotation. For production, run:

   ```bash
   STORAGE_APP=backend  # use worker only when rotating MINIO_WORKER_*
   case "$STORAGE_APP" in backend|worker) ;; *) exit 1;; esac
   previous_id=$(docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml ps -q "$STORAGE_APP") || exit 1
   docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml run --rm production-config-check || exit 1
   docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml run --rm minio-init || exit 1
   docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml up -d "$STORAGE_APP" || exit 1
   current_id=$(docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml ps -q "$STORAGE_APP") || exit 1
   test -n "$current_id" && test "$current_id" != "$previous_id" || exit 1
   ```

   Stop if any command fails. Compose recreates the affected app because its configured credentials changed; unchanged dependencies follow their normal health/completion gates.
3. Verify the affected application's readiness, its scoped read/write operations and rejection of the previous secret. The aggregate `/actuator/health` through Nginx checks only the backend identity. For a worker rotation, wait for the new container to start and require HTTP 200 from the worker's internal health endpoint. The worker response includes its own authenticated raw storage check and JDBC check. Keep the worker port unpublished.

   ```bash
   docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml exec -T worker timeout 15 bash -c '
     exec 3<>"/dev/tcp/127.0.0.1/${SERVER_PORT}" || exit 1
     printf "GET /actuator/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n" >&3
     IFS= read -r status <&3 && [[ $status == "HTTP/1.1 200 "* ]]
   ' || exit 1
   ```

   A secret update alone is not incident revocation. Silo STS sessions issued from the old credentials can remain valid.

### Incident Response and Retired Users

1. Generate a **new access key and secret** for the affected role and replace that pair in the protected environment file. Keep the compromised/retired access key available only to the operator performing revocation.
2. Run preflight, init and the normal `up` path for only the affected app as above. Confirm the container ID changed, verify the affected application's readiness and check the replacement identity before deleting the old parent user. Do not fall back to a compromised key.
3. Authenticate as root in a one-off internal container and run `mc admin user remove` on the old key. Root is required here because the scoped users cannot administer other users. This maintenance shell is the intended production `--no-deps` exception: use it only after the normal preflight/init path and target storage health have succeeded, without starting apps or rerunning provisioning. Open it with the verified project/environment (the service receives root credentials through its existing environment):

   ```bash
   docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml run --rm --no-deps --entrypoint /bin/sh minio-init
   # Inside the ephemeral container; do not enable set -x:
   umask 077
   printf '%s\n%s\n' "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" | mc alias set vod-store http://minio:9000 >/dev/null 2>&1 || exit 1
   # Set OLD_ACCESS_KEY to the reviewed retired access key, never the active/root key.
   if ! { test -n "$OLD_ACCESS_KEY" && test "$OLD_ACCESS_KEY" != "$MINIO_ACCESS_KEY" && test "$OLD_ACCESS_KEY" != "$MINIO_BACKEND_ACCESS_KEY" && test "$OLD_ACCESS_KEY" != "$MINIO_WORKER_ACCESS_KEY"; }; then
     echo 'Retired user selection failed' >&2
     exit 1
   fi
   mc admin user remove vod-store "$OLD_ACCESS_KEY" >/dev/null 2>&1 || exit 1
   ```

   Check every command succeeds before proceeding; stop on any failed guard. Removing the old parent user revokes its service accounts and STS sessions. A regular Silo user can call STS AssumeRole despite the scoped policy: policy cannot deny this path. The explicit Deny on self service-account creation/password change prevents those two operations, but neither changing a secret nor disabling a user is the incident closeout mechanism.
4. In the same root container, run `mc admin policy entities vod-store --policy vod-backend` and `mc admin policy entities vod-store --policy vod-worker`. Inspect the inventory privately: only the currently configured corresponding users may hold these policies, with no unexpected groups/accounts. Remove each reviewed stale identity, verify old credentials and any known child sessions are rejected, then exit so the alias credentials disappear with the container. Record safe verification outcomes without credentials.

After adopting scoped app identities, rotate the root pair as well: applications held root before #169. Update the protected root configuration and recreate the storage server/init in a planned maintenance window, preserving the volume; verify root authentication, init, private buckets and app readiness. Keep a secure rollback configuration until verification, but do not restore a compromised parent identity to recover service.

## Object Storage Backup and Restore

Object storage is PGSTY Silo under the existing `minio` service/volume names ([ADR-004 addendum](../architecture/adr/ADR-004.md#runtime-addendum)). Both server and init are pinned to the same verified index digest. The console is off and S3/console ports are unpublished in local and production Compose. Curl `/minio/health/live` remains the server health probe; backend storage readiness separately authenticates with its scoped identity. Use the following offline procedure before a version change; never test upgrades on the only copy of data.

These Bash examples use production configuration. Set `PROJECT`, the **actual** volume name from your deployment, a new absolute backup directory and the exact currently deployed image from Compose/source control. Do not print the composed configuration or credentials. The directory/volume names below are examples, not discovery of existing resources.

```bash
set -eu
PROJECT=vod-platform
VOLUME="${PROJECT}_minio_data"
BACKUP=/srv/vod/backups/storage-2026-10-28
IMAGE='docker.io/pgsty/silo:RELEASE.2026-11-12T00-00-00Z@sha256:c20d112390b9a9ce8c11b8af95ad35bcaa62f4759663c09c936cd8d2b511f329'
# First verify the source volume exists; a typo must not create an empty source.
docker volume inspect "$VOLUME" >/dev/null
# Stop all readers/writers, then the store, using the same project as the deployment.
docker compose -p "$PROJECT" --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.prod.yml stop nginx backend worker minio
mkdir -m 700 "$BACKUP"  # must be a new directory, not an existing backup
# The Silo image has cp -a, but no tar. Include dotfiles and metadata, not just objects.
docker run --rm --entrypoint cp -v "$VOLUME:/data:ro" -v "$BACKUP:/backup" "$IMAGE" -a /data/. /backup/
```

Record the index digest, source revision, creation time and volume identity alongside the backup; retain the matching credentials securely outside Git. Protect IAM metadata as sensitive data. Check the backup contains `.minio.sys` and object data. Restore to a **new** empty volume, preserving the old volume for recovery:

```bash
set -eu
RESTORE_VOLUME="${PROJECT}_minio_restore_20261028"
# Require a new name; do not overwrite an existing restore target.
if docker volume inspect "$RESTORE_VOLUME" >/dev/null 2>&1; then exit 1; fi
docker volume create "$RESTORE_VOLUME" >/dev/null
docker run --rm --entrypoint cp -v "$BACKUP:/backup:ro" -v "$RESTORE_VOLUME:/data" "$IMAGE" -a /backup/. /data/
```

Use a temporary Compose overlay to point `minio.volumes` to that restored external volume, and pin the server/init to the digest recorded with the backup. Validate health, object checksums, metadata and all bucket policies on an isolated copy before reconnecting readers/writers. The backup restores IAM metadata too: a user removed after the backup can become valid again. With readers/writers still disconnected, rerun init using the current protected configuration, then authenticate as root in a one-off internal `minio-init` container and remove identities no longer configured. Audit both policy memberships and verify retired/compromised credentials and child sessions are rejected, following [revocation](#incident-response-and-retired-users). Only then reconnect apps with their current scoped credentials and verify readiness. Do not start an older binary against metadata written by a newer version: rollback restores **both** the backup and its matching digest. Do not run `down -v` during a deployment/rollback. Establish retention, permissions and an independently tested restore before public production use. The #14 spike proved restart/recreation on a Silo-created volume, not restoration of real production data or migration from an upstream-created volume.

Example restore overlay (set/export `RESTORE_VOLUME` and `STORAGE_RESTORE_IMAGE` to the verified backup values). Compose merges volume mounts by target, so this replaces `/data` without deleting the original volume:

```yaml
services:
  minio:
    image: ${STORAGE_RESTORE_IMAGE:?Set the backup image digest}
    volumes:
      - restored_storage:/data
  minio-init:
    image: ${STORAGE_RESTORE_IMAGE:?Set the backup image digest}
volumes:
  restored_storage:
    external: true
    name: ${RESTORE_VOLUME:?Set the new restored volume name}
```

`deploy/tests/storage-upgrade-rehearsal.py` exercises this overlay, unchanged, for both a previous-image and a
new-image backup ([ADR-004 compatibility evidence](../architecture/adr/ADR-004.md#compatibility-evidence-and-limits)).

### Silo 20261112 Upgrade (#291)

From #291 on, both storage services pin `RELEASE.2026-11-12T00-00-00Z`; the previous pin
`RELEASE.2026-10-26T00-00-00Z` is affected by the November advisories recorded in
[Dependency Security](../testing/DEPENDENCY-SECURITY.md#november-2026-advisories-291). Set `C` to the Compose command
of the deployment, as in [Production Credential Preflight](#production-credential-preflight).

1. On the **old** checkout, confirm the store has only what this repository configures: one server (`server /data`)
   and no batch jobs, replication, Object Lock or added pools. If it has any of these, stop and first apply the
   upstream [20261109 upgrade checklist](https://silo.pgsty.com/blog/release/silo-20261109/#upgrade) and the
   [20261112 release notes](https://github.com/pgsty/silo/releases/tag/RELEASE.2026-11-12T00-00-00Z).
2. Stop every writer before taking a baseline. Fence the edge and stop `nginx`, `backend` and `worker`, leaving
   `minio` running. Stopping the worker interrupts an encode in progress, which fails as `WORKER_INTERRUPTED` at its
   next start ([Encoding Recovery](#encoding-recovery)). With the writers stopped:
   - take a PostgreSQL dump (`pg_dump --format=custom`, as in the
     [Flyway V7 upgrade](#catalog-rename-upgrade-flyway-v7));
   - record the queue counts, stop `rabbitmq`, back up its `rabbitmq_data` volume as in
     [RabbitMQ Upgrade](#rabbitmq-upgrade-74), then start it again;
   - in a root maintenance container ([revocation](#incident-response-and-retired-users) shows how to open one),
     record the storage baseline:
     - every object's key, size, ETag and modification time (`mc ls --recursive --json`);
     - the SHA-256 of every object's content. Download each object to a file and hash the file, as the rehearsal
       script does: the download must succeed and its byte count must match the listing. A plain
       `mc cat | sha256sum` pipe hides a failed read. This reads the whole store, so plan the maintenance window
       for it;
     - each bucket's anonymous access (`mc anonymous get`);
     - the user list with each user's status (`mc admin user list`);
     - the `vod-backend` and `vod-worker` policy documents and memberships (`mc admin policy info`,
       `mc admin policy entities`).
3. Take the offline backup above with `IMAGE` set to the image that wrote the data,
   `docker.io/pgsty/silo:RELEASE.2026-10-26T00-00-00Z@sha256:7bb2aff6b89efe1cb1303c10fc21d579447434ed06649ac9ec05a5e2dbf30ad7`,
   and record that digest with the backup, the dump and the broker backup.
4. Switch to the reviewed release. With `nginx`, `backend` and `worker` still stopped, start only the store:
   `$C up -d --wait --no-build minio`. `$C exec -T minio silo --version` must report
   `RELEASE.2026-11-12T00-00-00Z (commit-id=44e848fedf8cec3d8c0da4b1aa8422390a2b7a8b)`.
   - Before init runs, record the same storage baseline and compare it with step 2. Init recreates the configured
     users, policies and private buckets, so this is the only point where a change made by the upgrade itself is
     visible. The revocation procedure opens its root shell only after init; here, open it before init:
     - the [production credential preflight](#production-credential-preflight) must pass, and the `up --wait`
       above must have reported the store healthy;
     - run `$C run --rm --no-deps --entrypoint /bin/sh minio-init`. Inside the shell, set `umask 077` and the
       `vod-store` alias exactly as in [revocation](#incident-response-and-retired-users) step 3, and never enable
       `set -x`;
     - run only read commands: `mc ls`, `mc cat`, `mc stat`, `mc anonymous get`, `mc admin user list`,
       `mc admin policy info` and `mc admin policy entities`. Then exit, so the alias credentials disappear with
       the container.
   - Then run the one-shot init, `$C run --rm minio-init`, which must print
     `Private storage and scoped identities initialized`, and compare the baseline with step 2 once more.
5. Decide on rollback while the writers are still stopped. Every comparison in step 4 must match step 2: the
   buckets stay private, the users, their status and the policy documents and memberships are unchanged, and every
   object keeps its key, size, ETag, modification time and content hash. Counts and total sizes alone are not
   enough: an object can change without changing either. If one differs, stop the store, restore the step 3
   backup into a new volume and start it with the restore overlay pinned to the **old** image. Never start
   20261026 on the upgraded volume. The old image is still affected by the advisories, so a rollback keeps the
   edge fenced until a fixed image passes.
6. Only after step 5 passes, start the remaining services with the normal startup and check aggregate health and a
   playback through the edge. From then on the backend and worker can write objects and commit `READY` rows that
   the step 3 backup lacks, so restoring that backup alone would leave PostgreSQL pointing to missing objects. A
   later rollback is an approved data repair that returns all three stores to the step 2 point: fence the edge,
   stop the writers and the broker, then restore the step 3 storage backup, the step 2 dump and the step 2 broker
   backup together. Changes made after step 2 are lost. Do not restore only some of them: a restored `QUEUED` job
   whose `published_at` is set, but whose delivery the broker has since acknowledged, is never published again.

The rehearsal script exercised the backup, upgrade, init and both restores on disposable data. It does not cover
the edge, playback, PostgreSQL or the broker, and it does not replace a backup of the real store.

### Temporary Local Console

For a local demonstration only, create an untracked temporary overlay, load the same ignored local environment, and stop external readers/writers as appropriate:

```yaml
services:
  minio:
    environment:
      MINIO_BROWSER: "on"
    command: ["server", "/data", "--console-address", ":9001"]
    ports:
      - "127.0.0.1:19001:9001"
```

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f /absolute/path/demo-console.yml up -d --no-deps minio
# Open http://localhost:19001 locally; never share storage root credentials.
# Remove the temporary configuration by recreating from the base file only:
docker compose --env-file .env -f deploy/docker-compose.yml up -d --no-deps --force-recreate minio
```

Keep that file outside Git and do not combine it with the production overlay. Production explicitly keeps `MINIO_BROWSER: "off"`; the production configuration regression check rejects console/port/image drift. Omitting `--console-address` alone is insufficient to disable the console.

## RabbitMQ Upgrade (#74)

The frozen broker baseline is RabbitMQ 4.4 classic queues, pinned to a multi-arch index digest with a fixed `hostname: rabbitmq`. No consumer acknowledgement timeout is configured. The existing local 3.13 broker volume cannot be treated as an automatic supported in-place upgrade: a new hostname selects a new node directory, and the 4.4 classic queue store format cannot be downgraded.

**Before changing any broker with data:** quiesce uploads, backend relay and the one worker; record `rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers` and alarms; enable all stable feature flags on the current version; stop the broker; then make an independently restorable backup of the `rabbitmq_data` volume. That backup contains password hashes and message bodies: keep it private and outside the repository. An in-place multi-series upgrade requires a supported hop sequence and a separate owner-approved rehearsal (https://www.rabbitmq.com/docs/upgrade). Do not attempt a direct 3.13 -> 4.4 jump on an existing data directory.

For **disposable local 3.13 data**, the approved default is a fresh 4.4 node. Record any QUEUED jobs and reconcile them by re-uploading test media or, with a separately approved, quiesced exact-job review, following the guarded `published_at` recovery procedure below. The old node directory can remain inert; removing a volume or its contents is destructive and requires explicit owner authorization. Never run `down -v` as an upgrade shortcut.

For **future 4.4 patch and series upgrades**, verify official support, digests, SBOM/provenance and feature flags, back up the volume with the old broker stopped, then start the supported target image on the same `hostname: rabbitmq`; wait for `rabbitmqctl await_startup`, enable stable feature flags and check queue counts, message persistence, health and the broker/Erlang versions before restoring the relay and worker. Roll back only by restoring the previous volume backup together with its previous image digest: RabbitMQ does not support in-place downgrades, and 4.4 `.sqs` store data is not compatible with 4.3 or earlier. Follow the [broker image update procedure](../architecture/INFRASTRUCTURE.md#broker-runtime-image).

## Encoding queue cutover (V31–V33, ADR-010 D29–D36)

Allow a maintenance window. Use the same database and storage recovery point. Identify and authorize the
environment and operators before changes. Test these steps in an isolated project first.

1. Block new upload, retry, catalog publication, QA, sandbox and storage writers at ingress. Leave the old
   relay and one worker online until admissions, QUEUED, PROCESSING, unpublished jobs and unconfirmed
   deliveries settle. Inspect the source queue, ready and unacknowledged counts, dead letters and returns.
   Resolve discrepancies by job, asset and attempt. Never purge or bulk-reset a queue.
2. Stop both old binaries after drain. Verify processes and descendants exited and check outstanding
   multipart operations, reservation owners and ledger holds. Allow at least the 15-second Silo tail after
   the last possible write. Stop if any side effect is uncertain. Queue pause only suppresses claims.
   It is independent of disk mode. The future backup gate is closed only by its own operator procedure.
3. Back up the quiescent database and private storage. Restore separately. Compare table counts and
   sorted row digests including job and attempt history, approval and frame revisions. Compare object
   manifests with bucket, object, size and checksum for RAW, HLS and frames. Protect the manifests.
4. Migrate as the schema owner. V31 refuses outstanding media admissions, upload or encoding reservations
   and queued or processing pairs. This guard cannot see RabbitMQ or Silo. Apply V32 and V33 in the same
   maintenance window for paired failures and up-to-date ranking after lock waits. Verify successful Flyway
   history, schema snapshot, service grants and a single control row. Start the matching backend and
   worker together. Never mix eager and selected publishers. Before reopening, check health, queue,
   history, private playback and all gate states.
5. For an interrupted migration keep ingress closed. Check Flyway history and manifests before resuming.
   Before any new writes, rollback may restore the verified old snapshot, matching private storage and
   both old binaries after confirming an empty broker. After new writes, close ingress, reconcile and
   drain again. Resolve holds explicitly, preserve new attempts and take another verified backup.
   A CANCELLED row or an unrepresentable ownership or gate state blocks downgrade. Keep dispatch closed
   on compatible binaries and fix forward. Never overwrite post-cutover writes with the old snapshot.

Default aging is one tier per 1,800 eligible seconds (`ENCODING_AGING_SECONDS`). The worker sends a
heartbeat every 10 seconds (`ENCODING_HEARTBEAT_SECONDS`). After 45 seconds (`ENCODING_STALE_SECONDS`)
the admin view requests reconciliation. No elapsed time transfers ownership. Studio pause admits uploads
and retries. Only an unclaimed job can be held, reprioritized or cancelled immediately.

## Encoding Recovery

Follow [ADR-010](../architecture/adr/ADR-010.md). Verify the environment, obtain authorization and preserve
database and storage recovery points before mutating shared resources.

1. Inspect safe job IDs/status/queued/started/finished/publication timestamps, worker logs and queue counts. A long QUEUED wait is valid with concurrency 1; do not fail it by age. QUEUED with `published_at NULL` belongs to the backend relay. Check confirms/returns, broker route and relay health first.
2. For a wedged or unresponsive worker, keep dispatch paused and inspect the exact attempt, reservation and
   storage effects. Stop the old worker and prove its process tree and all writes have ceased before
   starting a replacement. Wait out the storage tail. If proof is missing, keep the slot blocked.
   On a verified non-overlapping restart, the listener waits for workspace sweep, token-checked resolution
   to CANCELLED for a requested stop or FAILED with WORKER_INTERRUPTED otherwise, and orphan cleanup.
   Verify the paired result and retained RAW before resuming dispatch.
3. Retry only the episode's newest FAILED asset under the DRAFT rule; double retry produces one accepted attempt and one 409. A malformed/unsupported-version/ID-mismatch message, or an unexpected pre-claim exception, may dead-letter into `<RABBITMQ_ENCODING_QUEUE>.dlq` while its committed job/asset pair remains QUEUED with `published_at` set. Inspect counts with `rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers`. No public management UI or automatic DLQ replay. Fix and verify the producer/schema/consumer cause, then identify an existing QUEUED job/asset pair from trusted DB records, not from unvalidated DLQ IDs. Recover that exact job using step 4's guarded `published_at` reset with the same quiesce and approval; the relay rebuilds the canonical message from DB. Do not blindly replay the bad DLQ payload or reset terminal/missing/mismatched DB rows; never bulk dump sensitive payloads.
4. An exceptional confirmed-delivery repair covers either broker data loss or a corrected DLQ cause for an existing QUEUED job/asset pair from step 3. Stop new uploads/retries and the relay (quiesce edge/backend), stop worker, ensure no other publisher/consumer, inspect an empty source queue with zero unacknowledged deliveries, and verify no PROCESSING jobs/assets. Snapshot the exact QUEUED job IDs selected for repair. This is not the normal unpublished-job case. In one approved transaction, lock the selected rows and reset only their `published_at`; do not rewrite lifecycle status or attempts. An example for **one reviewed job ID**, using a psql variable `job_id`, is:

```sql
BEGIN;
SELECT j.id, j.video_asset_id, j.status, j.published_at
FROM encoding_jobs j JOIN video_assets a ON a.id = j.video_asset_id
WHERE j.id = :'job_id'::uuid
FOR UPDATE OF j, a;
-- Expect exactly the reviewed QUEUED job and QUEUED asset; otherwise ROLLBACK.
UPDATE encoding_jobs j SET published_at = NULL
FROM video_assets a
WHERE j.id = :'job_id'::uuid AND j.video_asset_id = a.id
  AND j.status = 'QUEUED' AND a.status = 'QUEUED'
  AND j.published_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM encoding_jobs WHERE status = 'PROCESSING')
  AND NOT EXISTS (SELECT 1 FROM video_assets WHERE status = 'PROCESSING');
-- Expect UPDATE 1; otherwise ROLLBACK and investigate before COMMIT.
COMMIT;
```

Restore backend/relay and the one worker, then edge only after health/status/queue checks. Relay republishes the same job ID; conditional claim makes duplicates safe. Recovery from an incorrect repair is a reviewed DB backup restore, never a blanket status update. On the #74 baseline (RabbitMQ 4.4 classic queues) no consumer timeout is evaluated; a DB outage at claim/finish retries in-process with capped backoff and must not become FAILED or DLQ.

## Marker and chapter cutover (V38)

Treat the schema, Compose callback and matching API, worker and frontend as one release.
Use [ADR-019 D6](../architecture/adr/ADR-019.md#d6-sprint-9-markers-and-chapters)
and the [9D checks](../testing/SPRINT-9D.md). Rehearse on isolated copies before maintenance.

1. Block ingress and writes, including activation, review and dispatch. Drain deliveries and wait for
   the worker and sandbox to stop writing. Check claims, reservations and the exchange. Resolve
   ambiguous completions and dispatch fences using the existing recovery procedure first.
2. Capture matching V37 binaries, migration history, role assignments and a consistent database backup.
   Record the active and retained asset, timeline, generation and attempt inventory. Cover referenced HLS,
   RAW and PGS keys in the protected object manifest. Verify byte lengths and hashes on the restore copy.
3. Apply Flyway through V38 as the schema owner and run the callback. Verify marker and chapter triggers
   and runtime roles. Unedited assets have no marker row and historical assets have null chapter output.
   Compare active pointers, generations and VOD keys before starting matching services behind the closed edge.
4. On the isolated restore, check an active A and retained B with fresh admin authorization. Compare exact
   attempts and confirmed revisions, including an explicit empty set. Verify private Preview, viewer denial
   for B, no draft disclosure and unchanged QA. Keep writes closed on any mismatch.
5. Before accepting writes, restore the synchronized V37 snapshot and matching binaries if validation
   fails. After accepting writes, stop affected writers, preserve V38 and roll forward through a reviewed
   repair. Never drop drafts, confirmations or generation changes to return to V37.

Include both marker sets and chapter candidates in protected database backups. Retire media before purge.
Carry snapshots survive retirement of their source. Never resolve provenance using the newest encode.

## Media Purge and Orphan Audit

Use [ADR-013 D7](../architecture/adr/ADR-013.md) and the [cutover rehearsal](../testing/SPRINT-9C.md).
No automatic purge, expiry or version cap. A READY candidate may be newer than the activated
version. Neither age nor the previous superseded flag authorizes removal. Retired means permanently
ineligible for activation and Preview. Retirement alone says nothing about object existence.

1. Require explicit operator authorization, an independently restorable DB and object backup, and
   a maintenance window. Fence all traffic including Preview and playback, drain jobs, uploads,
   retry, queue delivery and relay, stop writers and reconcile reservations and unknown outcomes.
   Use the isolated operator access from [incident response](#incident-response-and-retired-users).
   Never publish a storage port or give inventory rights to an application.
2. Review **one** title, episode and asset at a time. This read-only shortlist uses bound UUIDs.
   No row means stop. Never touch RAW, frames, archives, the active asset, candidates, unfinished,
   retryable, failed or cancelled attempts. An absent active pointer also excludes the row.

```sql
SELECT a.id, a.hls_bucket, a.hls_master_object_key, j.id AS job_id, j.attempt
FROM titles t JOIN episodes e ON e.title_id = t.id
JOIN video_assets a ON a.episode_id = e.id
JOIN encoding_jobs j ON j.video_asset_id = a.id AND j.status = 'READY'
WHERE t.id = :title_id AND e.id = :episode_id AND a.id = :asset_id
  AND t.status <> 'ARCHIVED' AND e.status <> 'ARCHIVED'
  AND a.status = 'READY' AND a.id <> e.active_video_asset_id
  AND a.retired_at IS NULL AND a.timeline_id IS NOT NULL
  AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || j.attempt || '/master.m3u8'
  AND NOT EXISTS (SELECT FROM encoding_jobs x WHERE x.video_asset_id = a.id
                  AND (x.status IN ('QUEUED','PROCESSING') OR x.attempt > j.attempt));
```

3. Check all references, including retained history, rights, drafts, markers, object aliases, jobs
   and the approved retention policy. Reject any dependency on live bytes, shared prefix, unexpected
   reference or uncertain classification. Verify the actual private HLS bucket. Inventory exact objects
   under the generated `video-assets/{uuid}/attempt-{positive integer}/` including the trailing slash.
   Reject empty, malformed, parent or unexpected keys. Record the manifest with lengths and digests,
   actor, approval, reason, time, IDs and recovery point outside Git. Review that dry run before writing.
4. In a short DB transaction lock the title, episode and affected assets in UUID order. Repeat the
   checks under lock. Set only the selected row's `retired_at`, require exactly one update and commit.
   Re-read and audit the committed retirement **before** deleting any objects. Uncertain commit or
   drift stops removal. Keep the DB rows, QA, rights and history intact.
5. With the fence still up, recheck references and delete only the exact authorized HLS objects.
   Record each result. After interruption reconcile the original manifest against storage and the
   committed retirement before resuming. Never expand the scope or clear retirement to retry.
   Verify protected hashes, active playback and eligible Preview before reopening. Recover from
   the matching backup on any mistaken removal. Historical rows retired at cutover may have missing
   media already. They do not enter this workflow.

Orphan audit covers crash-before-DB raw objects and abandoned multipart uploads, not a scheduled janitor. Compare a private object/incomplete-upload inventory against **all** DB raw/HLS references while writers are quiesced. Missing DB references alone are insufficient: require proof of an interrupted upload, no active request/job, and explicit approval of the exact orphan key. Use `mc rm --dry-run` first; for a proven abandoned multipart upload use `mc rm --incomplete --dry-run` then `mc rm --incomplete` on that exact object target, never recursively at bucket root. Keep raw for newest FAILED/current/in-flight assets and preserve everything on archive. The single known-limitation statement lives in ADR-010; no retention scheduler or ILM is introduced here.

## Disk admission and maintenance

Apply V15 before starting the new services. Stop the previous backend and worker completely before replacement.
Keep one replica per role. Never start a successor alongside a live process. Only startup recovery may reclaim a
previous incarnation. Both services use `DISK_HEADROOM_MB=5120` instead of `WORKER_DISK_RESERVE_MB`.
Both roles reject headroom below 480 MiB. Keep at least 480 MiB of this allowance for Silo's storage tail in addition to operational growth. Verify the
Docker root and volumes share a device and measure the margin on A1 (#137) before public deployment.

Uploads can return 503 `UPLOAD_CAPACITY_UNAVAILABLE` during registration (at least 15 seconds), during a worker's
provisional reservation, on a layout mismatch or when the available capacity is insufficient. Check the response
before retrying manually. A missing response can mean an unknown outcome. Check the asset first. Never automatically
resubmit an upload. A waiting worker checks every 30 seconds for up to `WORKER_DISK_WAIT_SECONDS=1800` seconds
of unpaused capacity wait.

Use the database owner in psql with autocommit. Pause and commit before polling so active work can finish.

```sql
UPDATE disk_domains SET mode='PAUSED', updated_at=now() WHERE name='media' RETURNING mode;
```

Repeat the following query until no process rows remain. Inspect free space with `df -B1` on the host Docker data
root and compare the registered filesystem sizes and headroom. After a volume resize restart both roles without
overlap and verify their new registrations agree before resuming.

```sql
SELECT role, incarnation, filesystem_bytes, headroom_bytes, admission_hold, registered_at
FROM disk_ledger_holders WHERE domain='media';

SELECT id, kind, holder_role, subject_id, reserved_bytes, materialized_bytes,
       reserved_bytes - materialized_bytes AS remaining_growth, updated_at
FROM disk_reservations WHERE domain='media' AND holder_role <> 'SESSION' ORDER BY created_at;
```

If PostgreSQL goes down after spooling, the upload thread waits for the ledger reduction before Tomcat can
remove its file. A client timeout during this wait can hide a successful commit. Restore PostgreSQL and check
the asset before retrying. The ledger retries only its accounting update.
Investigate stuck writers and database availability. Never delete rows by age. Audit possible raw orphans from
the backend's asset ID warnings before any cleanup. A drained ledger allows disk inspection only. It does not
settle sessions, Silo writes or database activity for backup. The queue and backup switches are independent.
Resume with the owner role after maintenance.

```sql
UPDATE disk_domains SET mode='OPEN', updated_at=now() WHERE name='media' RETURNING mode;
```

## Protected viewer images (8.19)

Apply V20 and the matching afterMigrate callback before enabling the new backend. Reconcile both Silo identities
with the matching minio-init script and confirm the [policy inventory](../architecture/INFRASTRUCTURE.md#image-storage).
Check an authenticated fixture through the edge and a revoked session. Require no-store for both. No data backfill
is required. Production without a manifest continues to render placeholders. Do not import legacy keys or grant
upload, list, source or worker access on an 8.19-only deployment. For rollback restore the previous application and edge together, reconcile
the preceding IAM policies, and retain the additive schema and private objects. See [tests](../testing/IMAGES.md).

### Worker frames (8.20 and 8.32)

Drain the worker and fence all writers before the upgrade. Reconcile the V20 DB and object inventory, including
previously deleted UUIDs from any operator records. V21 can backfill live versions only. Do not resume with
unresolved historical ownership. Run the matching postgres-init, Flyway and minio-init before starting the worker.
The fixed NOLOGIN role vod_frame_writer owns the frame_api entry points. Neither runtime login is a member.
Only the worker can call them. Check the [IAM inventory](../architecture/INFRASTRUCTURE.md#image-storage)
and run the [image tests](../testing/IMAGES.md) on isolated resources. Set WORKER_POST_ENCODE_TIMEOUT_SECONDS
to a positive number of seconds (local trial 20). Check separate private buckets and the existing single media slot.
After a crash, fence the old worker and settle outstanding Silo requests before starting its replacement.
Startup requests exact D2 key deletion only for unpublished versions of the interrupted pair after confirmed
FAILED. A late write, cleanup failure or second crash can still leave private orphans. Reconcile unpublished
history against job status, manifests and the cold inventory during the manual orphan audit. Keep ambiguous
objects and all version tombstones. Never sweep thumbnail prefixes.
A missing winner does not fail READY. Investigate persistent TIMEOUT, PROCESS_FAILED, OUTPUT_LIMIT, WATCHDOG
or UPLOAD_FAILED warnings separately from required ENCODE_FAILED or ENCODE_TIMEOUT.

For a backup, follow [ADR-020 D6](../architecture/adr/ADR-020.md#d6-retention-restore-and-qualification).
Fence API, relay, consumers, cleanup and all other writers. Settle PROCESSING, uncertain commits, multipart
uploads and storage tails. Keep one cut across pg_dump and the cold Silo copy with clients and Silo stopped.
Back up the entire private thumbnails bucket and image_version_history alongside raw, HLS and sidecars.
Inventory every asset_frame_sets selection against asset_frame_variants by version, asset and attempt, including
hidden rows. Record each key, byte_length and SHA-256 under separate operator control. Keep independent copies.
Restore to fresh isolated storage with writers fenced. Reconcile IAM, previous credentials, ledger and dispatch
state. Check every object against the inventory and verify active selections, prior-attempt exclusion, archive
hiding and queue bindings before allowing access. Block on missing, extra unexplained or corrupted data.
Never replay terminal jobs. Review reserved, unpublished versions separately with the exact-key dry run and
operator approval. Do not purge automatically. To roll back, drain and stop the new writer, retain additive
schema and objects, then restore the preceding worker and scoped IAM. Existing viewers keep their fallbacks.

### Admin poster and backdrop operations (#303 PR3)

Build the worker first and include `deploy/docker-compose.sandbox.yml` with the local base file for artwork
processing. This overlay also supplies `ARTWORK_PROCESSING_CONFIGURED=true` to the backend. Without it
new uploads fail with 503 before parser admission. Bound replays and status remain available.
Keep ingress closed during provisioning. Apply the role
bootstrap (including `frame-identity.sql`), Flyway through V25 with the grant callback, then the scoped Silo
policies. Check the supervisor generation, worker registration, exchange mount and an isolated DRAFT canary
before allowing uploads. Stop the previous supervisor and worker before replacement. A missing terminal
fences image dispatch until supervisor restart. Inspect queued age and counts by state, cleanup_pending,
staging bytes, source bytes, retained derivative bytes and remaining disk headroom. Investigate continued
growth or failed compensation. Do not reset fences, remove quota rows or replay a POST automatically.

Keep `WORKER_IMAGE_LANE_ENABLED=false`. The runtime rejects an enabled extra slot with the sandbox overlay
until #232 instrumentation and #233 A1 qualification. The local two-slot fixture only checks arbitration.
Keep #350 capture and interactive crop outside this deployment.

For the cold cut above, also fence the artwork servlet, backend recovery and worker poller. Settle STAGING
and PROCESSING, uncertain writes, exchanges, pending cleanup and both reservation tails. Keep every accepted
QUEUED row and staged source, including a lost 202. Inventory `image_jobs` by job, actor, title, kind, request
key and state. For QUEUED verify staged_key, byte_length and sha256. Include image_promotions, version history,
all title_image_sets and the corresponding title_image_sources and title_image_variants, including superseded
and archived versions. Record exact keys and hashes under independent operator authority. Never expose
originals or EXIF to the API or the browser. Exclude the transient exchange and caches.

Restore into isolated storage with consumers stopped. Block opening on a missing or unexplained key,
mismatched length or SHA-256, ambiguous outcome, incomplete set or inconsistent binding. Verify current
selection, DRAFT and archive hiding, admin scope and negative IAM. Reconcile old ledger and dispatch state.
Release one registered worker and check each accepted job gets one conditional claim. Never requeue terminal
jobs. Roll back by fencing ingress and polling, settling writers and preserving additive schema, tombstones
and private objects. No automatic purge. The migration smoke uses synthetic bytes for inventory and a real
PostgreSQL dump. It does not certify an operator cold-volume backup or A1 capacity.

## Catalog versions and private drafts (V34–V35)

[ADR-013 D13](../architecture/adr/ADR-013.md#d13-migration-cutover-and-rollback) and
[ADR-009](../architecture/adr/ADR-009.md#stable-genre-assignments-288) apply together. Rehearse first on
an isolated PostgreSQL 16 copy. Keep matching builds for V33 and the V34–V35 release, schema snapshots, migration history, effective
grants and protected recovery manifests available. Do not put user data or credentials in the evidence.

1. Stop new catalog, media and review writes. Follow the
   [V33 drain procedure](#encoding-queue-cutover-v31v33-adr-010-d29d36) for admissions, pending work,
   the broker and storage. Stop every writer, including scripts, and fence reconnections. Verify sessions
   and locks on the database. A paused queue cannot fence catalog writers.
2. Back up the quiescent V33 database and matching private storage. Restore into a separate empty project.
   Compare row counts and sorted identifiers, genre links, ordered credits, part positions and roles, episode
   ordinals, statuses, first-availability groups, search indexes, QA history, job attempts and object manifests.
   Keep all original UUIDs. Never reconstruct identity from labels or slugs.
3. Apply V34 as schema owner while the fence remains in place. The migration has a five-second lock timeout.
   Check the seven nonnegative bigint columns, defaults and initial zeroes against the
   [ERD](../architecture/ERD.md#catalog-edit-versions-v34). Verify FKs, deferred order constraints, the V27
   withdrawal function replacement, schema snapshot, Flyway history and runtime grants.
4. Apply V35 with the same owner. Inspect [private draft privileges](../architecture/SECURITY.md#private-editor-drafts)
   after migration, a second Flyway run and bootstrap. The backend has SELECT, INSERT and UPDATE only.
   The worker and PUBLIC have none. Verify a fresh install and a restored-data upgrade. Interrupt the
   migration on a disposable copy to check rollback. On that copy save and discard synthetic drafts,
   restore another backup in isolation and compare owner, slot, version, timestamp and payload, including
   empty version markers. Protect the backup like other account data. Report only the check results.
5. Before a new writer can run, keep the fence on failure. Verify rollback of DDL and Flyway version or
   restore the verified V33 snapshot and matching binaries. Recheck data, permissions and service versions.
   If checks succeed, start only the compatible application, Studio, seed and smoke clients. Old tabs must
   reload. Requests missing a required condition or sending legacy genre names must fail without writing.
6. Once a new writer can run, stop writes again on failure, reconcile the current data and take a new
   snapshot. Fix forward with compatible code and a new migration if necessary. An old writer can bypass
   the conditions. Restoring the earlier snapshot would discard accepted edits.
