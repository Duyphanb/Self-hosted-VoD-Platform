#!/bin/sh
# Least-privilege PostgreSQL roles (#106). The bootstrap superuser (POSTGRES_USER)
# runs only this one-shot init and explicit operator maintenance. It creates or
# updates the schema owner that Flyway uses, the backend DML role and the worker
# role; refuses a role that holds a membership in any other role; limits
# database and schema access to them; and moves public relations created before
# #106 by the bootstrap user to the owner. Flyway's afterMigrate
# callback (deploy/flyway) then grants the table privileges as that owner.
# Passwords reach psql only through the environment (\getenv), never argv, and
# the session keeps statement text out of the server log. Tool output is
# discarded because an error can quote a statement; failures name the step only.
set -eu
umask 077
step="configuration validation"
fail() { echo "Database role initialization failed: $step" >&2; exit 1; }
trap 'fail' HUP INT TERM

role_name() {
  case "$1" in ''|pg_*|[!a-z_]*|*[!a-z0-9_]*) fail ;; esac
  [ "${#1}" -le 63 ] || fail
}
not_blank() { case "$1" in *[![:space:]]*) ;; *) fail ;; esac; }
distinct() {
  while [ "$#" -gt 1 ]; do
    first="$1"
    shift
    for other in "$@"; do [ "$first" != "$other" ] || fail; done
  done
}

bootstrap_user="${POSTGRES_USER:-}"
owner_user="${POSTGRES_OWNER_USER:-}"
backend_user="${POSTGRES_BACKEND_USER:-}"
worker_user="${POSTGRES_WORKER_USER:-}"
not_blank "$bootstrap_user"
not_blank "${POSTGRES_DB:-}"
for role in "$owner_user" "$backend_user" "$worker_user"; do role_name "$role"; done
for secret in "${POSTGRES_PASSWORD:-}" "${POSTGRES_OWNER_PASSWORD:-}" "${POSTGRES_BACKEND_PASSWORD:-}" "${POSTGRES_WORKER_PASSWORD:-}"
do
  not_blank "$secret"
done
distinct "$bootstrap_user" "$owner_user" "$backend_user" "$worker_user" vod_frame_writer
distinct "$POSTGRES_PASSWORD" "$POSTGRES_OWNER_PASSWORD" "$POSTGRES_BACKEND_PASSWORD" "$POSTGRES_WORKER_PASSWORD"

export PGHOST="${POSTGRES_HOST:-postgres}" PGPORT="${POSTGRES_PORT:-5432}" PGDATABASE="$POSTGRES_DB"
export PGUSER="$bootstrap_user" PGPASSWORD="$POSTGRES_PASSWORD" PGCONNECT_TIMEOUT=5 PGAPPNAME=vod-postgres-init
step="authentication or endpoint unavailable"
attempts=0
until psql -X -q -c 'SELECT 1' >/dev/null 2>&1; do
  attempts=$((attempts + 1))
  [ "$attempts" -lt 30 ] || fail
  sleep 2
done

step="role provisioning"
# Only the VOD_STEP markers below are read back; they name the failing phase.
if ! output=$(psql -X -q -v ON_ERROR_STOP=1 2>/dev/null <<'SQL'
\getenv database POSTGRES_DB
\getenv owner_user POSTGRES_OWNER_USER
\getenv owner_password POSTGRES_OWNER_PASSWORD
\getenv backend_user POSTGRES_BACKEND_USER
\getenv backend_password POSTGRES_BACKEND_PASSWORD
\getenv worker_user POSTGRES_WORKER_USER
\getenv worker_password POSTGRES_WORKER_PASSWORD
\echo VOD_STEP:session settings
-- Role statements carry passwords: keep their text out of the server log, even on error.
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
SET log_min_duration_statement = -1;
SET log_min_duration_sample = -1;
SET log_transaction_sample_rate = 0;
BEGIN;
SELECT pg_advisory_xact_lock(106) AS serialized \gset
\echo VOD_STEP:role provisioning
SELECT format('CREATE ROLE %I', wanted.name)
  FROM (VALUES (:'owner_user'), (:'backend_user'), (:'worker_user')) AS wanted(name)
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = wanted.name) \gexec
\echo VOD_STEP:role membership check
-- A reused role may have been granted another role (pg_read_all_data, a sibling, ...),
-- whose privileges it inherits or can SET ROLE to; the REVOKEs below do not remove that.
-- Refuse instead of guessing which grant was intended; the operator revokes it.
SELECT 'DO $$BEGIN RAISE EXCEPTION ''configured role holds a role membership''; END$$'
 WHERE EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
                WHERE r.rolname IN (:'owner_user', :'backend_user', :'worker_user')) \gexec
ALTER ROLE :"owner_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  INHERIT CONNECTION LIMIT -1 VALID UNTIL 'infinity' PASSWORD :'owner_password';
ALTER ROLE :"backend_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  INHERIT CONNECTION LIMIT -1 VALID UNTIL 'infinity' PASSWORD :'backend_password';
ALTER ROLE :"worker_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  INHERIT CONNECTION LIMIT -1 VALID UNTIL 'infinity' PASSWORD :'worker_password';
\echo VOD_STEP:database privileges
-- Only these roles may connect, and only to the application database; none may create temporary tables.
REVOKE ALL ON DATABASE :"database" FROM PUBLIC, :"owner_user", :"backend_user", :"worker_user";
GRANT CONNECT ON DATABASE :"database" TO :"owner_user", :"backend_user", :"worker_user";
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC, %I, %I, %I', datname, :'owner_user', :'backend_user', :'worker_user')
  FROM pg_database
 WHERE datname <> :'database' AND datallowconn \gexec
\echo VOD_STEP:schema privileges
REVOKE ALL ON SCHEMA public FROM PUBLIC, :"owner_user", :"backend_user", :"worker_user";
GRANT USAGE, CREATE ON SCHEMA public TO :"owner_user";
GRANT USAGE ON SCHEMA public TO :"backend_user", :"worker_user";
\echo VOD_STEP:pg_trgm extension provision
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_extension extension
        JOIN pg_namespace namespace ON namespace.oid = extension.extnamespace
        WHERE extension.extname = 'pg_trgm' AND extension.extversion = '1.6' AND namespace.nspname = 'public'
    ) THEN
        RAISE EXCEPTION 'pg_trgm 1.6 must be installed in public';
    END IF;
END $$;
\echo VOD_STEP:ownership transfer
-- Relations created before #106 belong to the bootstrap user. Linked sequences and
-- indexes follow their table; extension members are left alone.
SELECT format('ALTER %s %s OWNER TO %I',
              CASE c.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW'
                             WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE'
                             ELSE 'TABLE' END,
              c.oid::regclass, :'owner_user')
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
   AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = :'owner_user')
   AND NOT EXISTS (SELECT FROM pg_depend d
                    WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                      AND d.deptype IN ('a', 'i', 'e'))
 ORDER BY c.oid \gexec
-- Keep the V18–V32 definer and trigger functions with the table owner during identity rotation.
-- Resolve only the exact application signatures. Earlier versions have none of these objects.
SET LOCAL search_path = pg_catalog, pg_temp;
SELECT format('ALTER FUNCTION %s OWNER TO %I', p.oid::regprocedure, :'owner_user')
  FROM pg_proc p
 WHERE p.oid IN (
        to_regprocedure('public.finish_ready(uuid,uuid,integer,text,text,integer,integer,integer,text,integer,jsonb)'),
        to_regprocedure('public.guard_encoding_transition()'),
        to_regprocedure('public.encoding_gate_changed()'),
        to_regprocedure('public.encoding_disk_gate()'),
        to_regprocedure('public.encoding_age()'),
        to_regprocedure('public.encoding_dispatch(bigint,integer)'),
        to_regprocedure('public.encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean)'),
        to_regprocedure('public.encoding_heartbeat(uuid,uuid,integer,uuid,uuid)'),
        to_regprocedure('public.encoding_finish_guard()'),
        to_regprocedure('public.encoding_failed_pair()'),
        to_regprocedure('public.encoding_ready_pair()'),
        to_regprocedure('public.guard_activation()'),
        to_regprocedure('public.guard_asset_assignment()'),
        to_regprocedure('public.check_assigned_timeline()'),
        to_regprocedure('public.check_subtitle_root()'),
        to_regprocedure('public.check_vietsub_release()'),
        to_regprocedure('public.reconcile_subtitle_loss()'),
        to_regprocedure('public.encoding_cancel_stopped(uuid,uuid,integer,uuid,uuid)'),
        CASE WHEN to_regtype('public.encoding_queue_control') IS NOT NULL
            THEN to_regprocedure('public.encoding_elapsed(public.encoding_queue_control,timestamptz)') END,
        to_regprocedure('public.record_first_playable()'),
        to_regprocedure('public.check_image_selection()'),
        to_regprocedure('public.remember_image_version()'),
        to_regprocedure('public.reserve_frame(uuid,uuid,integer,uuid)'),
        to_regprocedure('public.publish_frame(uuid,uuid,integer,uuid,jsonb)'),
        to_regprocedure('public.artwork_step(text,uuid,uuid,bigint,uuid,jsonb)'),
        to_regprocedure('public.disk_reserve_sandbox(uuid,uuid,uuid,bigint,bigint)'),
        to_regprocedure('public.disk_release_sandbox(uuid,uuid)'),
        to_regprocedure('public.frame_discardable(uuid,uuid)'))
   AND p.proowner <> (SELECT oid FROM pg_roles WHERE rolname = :'owner_user')
 ORDER BY p.oid \gexec
-- At an S5 role rotation remove the previous worker's column grants and its queue functions
-- before the owner callback grants the configured worker access again. No role membership.
WITH old_workers AS (
    SELECT DISTINCT a.grantee
    FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
    WHERE p.oid = to_regprocedure('public.encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean)')
      AND a.privilege_type = 'EXECUTE' AND a.grantee NOT IN (0,p.proowner)
      AND to_regclass('public.subtitle_rights_roots') IS NOT NULL
)
SELECT format('REVOKE ALL ON public.video_assets, public.encoding_jobs, public.encoding_queue_control, '
              'public.disk_domains, public.disk_ledger_holders, public.disk_reservations FROM %I; '
              'REVOKE ALL ON FUNCTION public.encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean), '
              'public.encoding_heartbeat(uuid,uuid,integer,uuid,uuid), '
              'public.encoding_cancel_stopped(uuid,uuid,integer,uuid,uuid), '
              'public.disk_reserve_sandbox(uuid,uuid,uuid,bigint,bigint), '
              'public.disk_release_sandbox(uuid,uuid) FROM %I;', r.rolname, r.rolname)
FROM old_workers JOIN pg_roles r ON r.oid = old_workers.grantee
WHERE r.rolname NOT IN (:'owner_user', current_user, :'backend_user', :'worker_user', 'vod_frame_writer')
  AND NOT r.rolsuper AND NOT has_table_privilege(r.oid, to_regclass('public.video_assets'), 'INSERT') \gexec
-- After a role rotation keep the draft clock inaccessible to workers and undeletable by the API.
-- The owner callback regrants SELECT, INSERT and UPDATE after migration, including on a fresh install.
SELECT format('REVOKE ALL ON public.studio_editor_drafts FROM PUBLIC, %I', :'worker_user')
 WHERE to_regclass('public.studio_editor_drafts') IS NOT NULL \gexec
SELECT format('REVOKE DELETE ON public.studio_editor_drafts FROM %I', :'backend_user')
 WHERE to_regclass('public.studio_editor_drafts') IS NOT NULL \gexec
\i /init/frame-identity.sql
COMMIT;
\echo VOD_STEP:complete
SQL
)
then
  step=$(printf '%s\n' "${output:-}" | sed -n 's/^VOD_STEP://p' | tail -n 1)
  step="${step:-role provisioning}"
  fail
fi
echo "Database roles and schema ownership initialized"
