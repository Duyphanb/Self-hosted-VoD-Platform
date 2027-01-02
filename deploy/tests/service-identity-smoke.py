#!/usr/bin/env python3
"""#106 least-privilege smoke on a fresh, disposable vod-auth-audit-* Compose project.

Without --running-stack it owns the project and removes it, including on failure. It upgrades a
database migrated the pre-#106 way (bootstrap superuser), then proves each PostgreSQL role can do
only its own operations and rotates a role password. With
--running-stack it probes a healthy full stack the caller started and owns: the applications hold
only their scoped database and broker sessions, and the edge
reaches the backend but no internal service.

Credentials are generated in memory and reach containers only through the environment; command
output is captured and never printed. Failures name a fixed check label only.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
from proxy_network import validate_proxy_topology

ROOT = Path(__file__).resolve().parents[2]
PROJECT = re.compile(r"vod-auth-audit-[a-z0-9][a-z0-9_-]*\Z")

# Runs inside a postgres-init container, which holds psql and every role credential. Each check
# prints only its label on failure; a denial must be an authorization error, not any failure.
ROLE_CHECKS = r'''
export PGHOST="$POSTGRES_HOST" PGPORT="$POSTGRES_PORT" PGDATABASE="$POSTGRES_DB" PGCONNECT_TIMEOUT=5
failed() { printf 'SMOKE_CHECK:%s\n' "$1" >&2; exit 1; }
as_role() {
  identity="$1"; shift
  case "$identity" in
    owner) user="$POSTGRES_OWNER_USER"; password="$POSTGRES_OWNER_PASSWORD" ;;
    backend) user="$POSTGRES_BACKEND_USER"; password="$POSTGRES_BACKEND_PASSWORD" ;;
    worker) user="$POSTGRES_WORKER_USER"; password="$POSTGRES_WORKER_PASSWORD" ;;
    stale-backend) user="$POSTGRES_BACKEND_USER"; password="$AUDIT_PREVIOUS_BACKEND_PASSWORD" ;;
  esac
  PGUSER="$user" PGPASSWORD="$password" psql -X -q -At -v ON_ERROR_STOP=1 "$@"
}
allow() { as_role "$2" -c "$3" >/dev/null 2>&1 || failed "$1"; }
expect() { [ "$(as_role "$2" -c "$3" 2>/dev/null)" = "$4" ] || failed "$1"; }
deny() {
  label="$1"; shift
  if as_role "$@" >/dev/null 2>/tmp/denied; then failed "$label"; fi
  case "$(cat /tmp/denied)" in
    *"permission denied"*|*"must be owner of"*) ;;
    *) failed "$label" ;;
  esac
}
refuse_login() {
  label="$1"; shift
  if as_role "$@" >/dev/null 2>/tmp/refused; then failed "$label"; fi
  case "$(cat /tmp/refused)" in *"password authentication failed"*) ;; *) failed "$label" ;; esac
}
self_attributes="SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
  OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid) FROM pg_roles r WHERE rolname = current_user"
for role in owner backend worker; do
  expect "$role-has-no-elevated-attributes-or-memberships" "$role" "$self_attributes" f
done
allow owner-creates-and-drops-tables owner "CREATE TABLE audit_probe (id int); DROP TABLE audit_probe;"
deny owner-cannot-create-roles owner -c "CREATE ROLE audit_escalation"
deny owner-cannot-create-databases owner -c "CREATE DATABASE audit_extra"
allow backend-dml backend "BEGIN;
  INSERT INTO genres (id, name, slug) VALUES (gen_random_uuid(), 'Audit', 'audit-106');
  UPDATE genres SET name = 'Audit 106' WHERE slug = 'audit-106';
  DELETE FROM genres WHERE slug = 'audit-106';
  SELECT count(*) FROM users; SELECT count(*) FROM video_assets; ROLLBACK;"
allow backend-row-locks backend "BEGIN; SELECT id FROM titles FOR UPDATE; SELECT id FROM refresh_tokens FOR UPDATE; ROLLBACK;"
allow backend-draft-writes backend "BEGIN;
  INSERT INTO studio_editor_drafts (user_id, slot, version) SELECT id, 'title/new', 0 FROM users WHERE false;
  UPDATE studio_editor_drafts SET version = version + 1 WHERE false;
  SELECT version FROM studio_editor_drafts WHERE false FOR UPDATE; ROLLBACK;"
deny backend-cannot-delete-draft-versions backend -c "DELETE FROM studio_editor_drafts WHERE false"
deny worker-cannot-read-drafts worker -c "SELECT payload FROM studio_editor_drafts WHERE false"
allow backend-sequences backend "SELECT last_value FROM roles_id_seq"
deny backend-cannot-create-tables backend -c "CREATE TABLE audit_probe (id int)"
deny backend-cannot-alter-tables backend -c "ALTER TABLE titles ADD COLUMN audit_probe int"
deny backend-cannot-drop-tables backend -c "DROP TABLE ratings"
deny backend-cannot-truncate backend -c "TRUNCATE genres"
deny backend-cannot-read-migration-history backend -c "SELECT count(*) FROM flyway_schema_history"
deny backend-cannot-create-temporary-tables backend -c "CREATE TEMP TABLE audit_temp (id int)"
deny backend-cannot-connect-to-maintenance-database backend -d postgres -c "SELECT 1"
allow worker-claims-and-finishes-encoding-rows worker "BEGIN;
  SELECT id FROM encoding_jobs FOR UPDATE; SELECT id FROM video_assets FOR UPDATE;
  UPDATE encoding_jobs SET started_at = now() WHERE false;
  UPDATE video_assets SET status = 'PROCESSING' WHERE false; ROLLBACK;"
expect worker-exact-columns worker "
  SELECT string_agg(table_name || '.' || column_name, ',' ORDER BY table_name, column_name)
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name IN ('encoding_jobs','video_assets')
     AND has_column_privilege(current_user, table_name, column_name, 'UPDATE')" \
  "encoding_jobs.error_message,encoding_jobs.finished_at,encoding_jobs.started_at,encoding_jobs.status,video_assets.bitrate,video_assets.chapter_candidates,video_assets.codec,video_assets.duration_seconds,video_assets.failure_reason,video_assets.height,video_assets.hls_bucket,video_assets.hls_master_object_key,video_assets.source_streams,video_assets.status,video_assets.updated_at,video_assets.width"
deny worker-cannot-change-job-asset worker -c "UPDATE encoding_jobs SET video_asset_id = video_asset_id"
deny worker-cannot-change-attempt worker -c "UPDATE encoding_jobs SET attempt = attempt"
deny worker-cannot-change-episode worker -c "UPDATE video_assets SET episode_id = episode_id"
deny worker-cannot-change-timeline worker -c "UPDATE video_assets SET timeline_id = NULL"
deny worker-cannot-read-view worker -c "SELECT * FROM current_episode_assets"
deny worker-cannot-read-episodes worker -c "SELECT * FROM episodes"
expect backend-no-legacy-finish backend "SELECT NOT EXISTS (SELECT FROM pg_proc WHERE proname='finish_ready')" t
expect worker-no-legacy-finish worker "SELECT NOT EXISTS (SELECT FROM pg_proc WHERE proname='finish_ready')" t
deny worker-cannot-read-users worker -c "SELECT count(*) FROM users"
deny worker-cannot-read-refresh-tokens worker -c "SELECT count(*) FROM refresh_tokens"
deny worker-cannot-read-titles worker -c "SELECT count(*) FROM titles"
deny worker-cannot-insert-jobs worker -c "INSERT INTO encoding_jobs (id, video_asset_id, status, attempt, queued_at)
  VALUES (gen_random_uuid(), gen_random_uuid(), 'QUEUED', 1, now())"
deny worker-cannot-delete-assets worker -c "DELETE FROM video_assets"
deny worker-cannot-read-migration-history worker -c "SELECT count(*) FROM flyway_schema_history"
deny worker-cannot-create-tables worker -c "CREATE TABLE audit_probe (id int)"
if [ -n "${AUDIT_PREVIOUS_BACKEND_PASSWORD:-}" ]; then
  refuse_login rotated-backend-password-is-rejected stale-backend -c "SELECT 1"
fi
printf 'role checks passed\n'
'''

# Superuser view of the migrated schema: every public relation belongs to the owner role, and
# only the documented application privileges exist. Runs through the server's local socket.
OWNERSHIP_QUERY = r'''
SELECT c.relname || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(
         (SELECT string_agg(a.grantee_name || '=' || a.privileges, ',' ORDER BY a.grantee_name)
            FROM (SELECT pg_get_userbyid(acl.grantee) AS grantee_name,
                         string_agg(acl.privilege_type, '+' ORDER BY acl.privilege_type) AS privileges
                    FROM aclexplode(c.relacl) acl
                   WHERE acl.grantee <> c.relowner
                   GROUP BY acl.grantee) a), '')
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
 ORDER BY c.relname;
'''

# Runs a network probe inside a container and prints the probe's own exit status, so the smoke can tell a refused
# or unresolvable target from a probe that never started or did not complete (#285).
PROBE_SCRIPT = '"$@"; printf "\\nprobe-exit:%s\\n" "$?"'


class SmokeError(RuntimeError):
    """A fixed, non-sensitive diagnostic."""


def require_project(project):
    if not PROJECT.fullmatch(project):
        raise SmokeError("Use a disposable vod-auth-audit-* project")


def generated_environment():
    """Fresh credentials for this run only. Role names are valid lowercase identifiers."""
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("POSTGRES_", "RABBITMQ_", "MINIO_", "SPRING_", "FLYWAY_", "AUDIT_"))}
    token = secrets.token_hex(6)
    env.update({"POSTGRES_DB": "audit_platform_" + token, "POSTGRES_USER": "audit_bootstrap_" + token,
                "POSTGRES_OWNER_USER": "audit_owner_" + token, "POSTGRES_BACKEND_USER": "audit_backend_" + token,
                "POSTGRES_WORKER_USER": "audit_worker_" + token})
    for name in ("POSTGRES_PASSWORD", "POSTGRES_OWNER_PASSWORD", "POSTGRES_BACKEND_PASSWORD",
                 "POSTGRES_WORKER_PASSWORD"):
        env[name] = secrets.token_urlsafe(32)
    return env


def secret_values(env):
    return [value for key, value in env.items() if key.endswith("PASSWORD") and value]


def any_probe_succeeds(probe, commands):
    """Run independent negative probes at once (#285). Each keeps its own command and full timeout, an
    unresolvable name still waits for the resolver, and every result is collected before deciding, so a
    probe error is never skipped."""
    with ThreadPoolExecutor(max_workers=len(commands)) as pool:
        results = list(pool.map(lambda command: probe(*command), commands))
    return any(results)


class Smoke:
    def __init__(self, project, env, env_file):
        self.project, self.env = project, env
        self.compose = ["docker", "compose", "-p", project, "--env-file", env_file, "-f", "deploy/docker-compose.yml"]
        self.outputs = []

    def run(self, args, *, check=True, timeout=240, label="command", record=True):
        try:
            result = subprocess.run(args, cwd=ROOT, env=self.env, capture_output=True, text=True,
                                    encoding="utf-8", errors="replace", timeout=timeout)
        except subprocess.TimeoutExpired:
            raise SmokeError("Timed out: " + label) from None
        if record:  # Only the composed configuration is exempt: it holds the credentials by design.
            self.outputs.append(result.stdout + result.stderr)
        if check and result.returncode:
            labels = re.findall(r"SMOKE_CHECK:([a-z0-9-]+)", result.stderr)
            raise SmokeError("Check failed: " + labels[-1] if labels else "Command failed (output withheld): " + label)
        return result

    def compose_run(self, *args, **options):
        return self.run(self.compose + list(args), **options)

    def probe(self, service, command, label):
        """True when command succeeds inside the service container. A probe that did not complete fails the smoke
        instead of counting as an unreachable target: no exit status (the exec never started), or a shell status
        of 126 or more (the command could not run, or a signal ended it)."""
        result = self.compose_run("exec", "-T", service, "sh", "-c", PROBE_SCRIPT, "probe", *command,
                                  check=False, label=label)
        statuses = re.findall(r"^probe-exit:(\d+)$", result.stdout, re.MULTILINE)
        if not statuses or int(statuses[-1]) >= 126:
            raise SmokeError("Check failed: probe-command-ran")
        return statuses[-1] == "0"

    def require_fresh(self):
        for resource in (["ps", "-aq"], ["volume", "ls", "-q"], ["network", "ls", "-q"]):
            found = self.run(["docker", *resource, "--filter", "label=com.docker.compose.project=" + self.project]).stdout
            if found.strip():
                raise SmokeError("Project already exists; refusing reuse")

    def _psql(self, sql, label):
        result = subprocess.run(self.compose + ["exec", "-T", "postgres", "sh", "-c",
                                                'psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                                cwd=ROOT, env=self.env, input=sql, capture_output=True, text=True, encoding="utf-8",
                                errors="replace", timeout=60)
        self.outputs.append(result.stdout + result.stderr)
        if result.returncode:
            raise SmokeError("Command failed (output withheld): " + label)
        return result.stdout

    def assert_ownership_and_grants(self):
        owner, backend, worker = (self.env["POSTGRES_OWNER_USER"], self.env["POSTGRES_BACKEND_USER"],
                                  self.env["POSTGRES_WORKER_USER"])
        rows = dict(line.split(":", 1) for line in self._psql(OWNERSHIP_QUERY, "ownership query").splitlines())
        image_tables = {"title_image_sets", "title_image_variants", "asset_frame_sets", "asset_frame_variants",
                        "image_version_history", "image_promotions", "title_image_sources"}
        required = {"flyway_schema_history", "video_marker_sets", "encoding_jobs", "studio_editor_drafts", "viewer_image_variants",
                    "admin_image_variants", "image_jobs", "encoding_queue_control", "encoding_waiting"} | image_tables
        if not required.issubset(rows):
            raise SmokeError("Check failed: migrated-schema-present")
        dml = backend + "=DELETE+INSERT+SELECT+UPDATE"
        for relation, entry in rows.items():
            relation_owner, grants = entry.split(":", 1)
            if relation_owner != owner:
                raise SmokeError("Check failed: owner-owns-every-public-relation")
            if relation == "flyway_schema_history" or relation in image_tables:
                expected = ""
            elif relation in ("viewer_image_variants", "admin_image_variants", "image_jobs",
                              "encoding_queue_control", "encoding_waiting", "effective_playback_progress"):
                expected = backend + "=SELECT"
            elif relation in ("subtitle_rights_roots", "video_marker_sets"):
                expected = backend + "=INSERT+SELECT"
            elif relation == "studio_editor_drafts":
                expected = backend + "=INSERT+SELECT+UPDATE"
            elif relation == "roles_id_seq":
                expected = backend + "=SELECT+USAGE"
            elif relation == "disk_domains":
                expected = ",".join(sorted([backend + "=SELECT", worker + "=SELECT"]))
            elif relation == "disk_ledger_holders":
                expected = ",".join(sorted([dml, worker + "=INSERT+SELECT+UPDATE"]))
            elif relation == "disk_reservations":
                expected = ",".join(sorted([dml, worker + "=DELETE+INSERT+SELECT+UPDATE"]))
            elif relation in ("encoding_jobs", "video_assets"):
                expected = ",".join(sorted([dml, worker + "=SELECT"]))
            else:
                expected = dml
            if relation in image_tables:
                expected = "vod_frame_writer=INSERT+SELECT"
            if relation in ("video_assets", "encoding_jobs", "disk_reservations", "disk_ledger_holders", "image_jobs"):
                expected = ",".join(sorted([*expected.split(","), "vod_frame_writer=SELECT"]))
            if grants != expected:
                raise SmokeError("Check failed: exact-application-grants")

        # Relation ACLs alone miss column grants such as SELECT (payload) to the worker or PUBLIC.
        draft_columns = """
            SELECT NOT EXISTS (
                SELECT FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
                WHERE c.attrelid = 'public.studio_editor_drafts'::regclass AND NOT c.attisdropped
                  AND a.grantee <> (SELECT relowner FROM pg_class WHERE oid = c.attrelid));
        """
        if self._psql(draft_columns, "draft columns").strip() != "t":
            raise SmokeError("Check failed: unexpected-draft-column-grants")

        marker_columns = f"""
            SELECT string_agg(c.attname, ',' ORDER BY c.attname)
            FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
            WHERE c.attrelid = 'public.video_marker_sets'::regclass AND NOT c.attisdropped
              AND a.grantee <> (SELECT relowner FROM pg_class WHERE oid = c.attrelid)
            HAVING bool_and(a.grantee = '{backend}'::regrole AND a.privilege_type = 'UPDATE' AND NOT a.is_grantable);
        """
        allowed = "carried,confirmed_revision,draft,own,revision,source_asset_id,source_attempt,source_revision"
        if self._psql(marker_columns, "marker columns").strip() != allowed:
            raise SmokeError("Check failed: marker-column-grants")

        trigger = f"""
            SELECT proowner = '{owner}'::regrole AND NOT prosecdef
               AND NOT EXISTS (
                   SELECT FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) a
                   WHERE a.grantee <> proowner)
              FROM pg_proc WHERE oid = 'public.check_image_selection()'::regprocedure;
        """
        if self._psql(trigger, "image trigger").strip() != "t":
            raise SmokeError("Check failed: image-trigger-owner-and-acl")

    def lifecycle_checks(self):
        worker = self.env["POSTGRES_WORKER_USER"]
        owner = self.env["POSTGRES_OWNER_USER"]
        sql = f"""
            SELECT proowner = '{owner}'::regrole AND NOT prosecdef AND provolatile = 'v'
              AND proconfig = ARRAY['search_path=pg_catalog, pg_temp']
              AND NOT EXISTS (SELECT FROM aclexplode(proacl) a WHERE a.grantee <> proowner)
              AND to_regprocedure('public.finish_ready(uuid,uuid,integer,text,text,integer,integer,integer,text,integer,jsonb)') IS NULL
              FROM pg_proc WHERE oid = 'public.encoding_ready_pair()'::regprocedure;
            BEGIN;
            INSERT INTO titles (id,title,slug,description,status,created_at,updated_at,content_type)
            VALUES (gen_random_uuid(),'Test','claim','Fixture','DRAFT',now(),now(),'MOVIE');
            INSERT INTO episodes (id,title_id,ordinal,status,created_at,updated_at)
            SELECT gen_random_uuid(),id,1,'PUBLISHED',now(),now() FROM titles WHERE slug='claim';
            INSERT INTO video_assets (id,episode_id,raw_bucket,raw_object_key,status,created_at,updated_at)
            SELECT gen_random_uuid(),id,'vod-raw','test','QUEUED',now(),now() FROM episodes;
            INSERT INTO encoding_jobs (id,video_asset_id,status,attempt,queued_at)
            SELECT gen_random_uuid(),id,'QUEUED',1,now() FROM video_assets;
            SET LOCAL ROLE "{self.env['POSTGRES_BACKEND_USER']}";
            DO $$ BEGIN
                PERFORM * FROM encoding_dispatch(10000,1800);
                BEGIN
                    UPDATE encoding_queue_control SET backup_blocked=true;
                    RAISE EXCEPTION 'backend can open backup gate';
                EXCEPTION WHEN insufficient_privilege THEN NULL;
                END;
            END $$;
            SET LOCAL ROLE "{worker}";
            DO $$
            DECLARE holder uuid := gen_random_uuid(); token uuid := gen_random_uuid(); j encoding_jobs;
            BEGIN
                BEGIN
                    UPDATE encoding_jobs SET status='PROCESSING';
                    RAISE EXCEPTION 'worker can bypass dispatch';
                EXCEPTION WHEN insufficient_privilege THEN NULL;
                END;
                BEGIN
                    UPDATE encoding_queue_control SET paused=false;
                    RAISE EXCEPTION 'worker can bypass pause';
                EXCEPTION WHEN insufficient_privilege THEN NULL;
                END;
                SELECT * INTO STRICT j FROM encoding_jobs;
                PERFORM disk_register('WORKER',holder,100000000000,100000);
                PERFORM disk_reserve('WORKER',holder,gen_random_uuid(),j.id,100,100000000000,false);
                IF encoding_acquire(j.id,j.video_asset_id,1,holder,token,false) <> 'ACQUIRED' THEN
                    RAISE EXCEPTION 'worker could not claim';
                END IF;
                -- A stale process must never commit one FAILED half. Force the deferred check in
                -- each subtransaction so that the real pair is still usable for the READY proof below.
                FOR mode IN 0..2 LOOP
                    BEGIN
                        IF mode > 0 THEN
                            PERFORM set_config('vod.encoding_worker',holder::text,true);
                            PERFORM set_config('vod.encoding_claim',
                                CASE WHEN mode=1 THEN gen_random_uuid() ELSE token END::text,true);
                        END IF;
                        UPDATE video_assets SET status='FAILED',failure_reason='ENCODE_FAILED'
                            WHERE id=j.video_asset_id;
                        SET CONSTRAINTS encoding_failed_asset IMMEDIATE;
                        RAISE EXCEPTION 'isolated FAILED asset accepted';
                    EXCEPTION WHEN SQLSTATE 'P0394' THEN NULL;
                    END;
                END LOOP;
                PERFORM set_config('vod.encoding_worker',holder::text,true);
                PERFORM set_config('vod.encoding_claim',token::text,true);
                BEGIN
                    UPDATE encoding_jobs SET status='FAILED',error_message='ENCODE_FAILED' WHERE id=j.id;
                    SET CONSTRAINTS encoding_failed_job IMMEDIATE;
                    RAISE EXCEPTION 'isolated FAILED job accepted';
                EXCEPTION WHEN SQLSTATE 'P0394' THEN NULL;
                END;
            END $$;
            DO $$ BEGIN
                BEGIN
                    UPDATE video_assets SET source_streams='[]';
                    RAISE EXCEPTION 'worker changed metadata outside completion';
                EXCEPTION WHEN insufficient_privilege THEN NULL;
                END;
                BEGIN
                    UPDATE video_assets SET status='READY';
                    SET CONSTRAINTS encoding_ready_asset IMMEDIATE;
                    RAISE EXCEPTION 'isolated READY asset accepted';
                EXCEPTION WHEN SQLSTATE 'P0394' THEN NULL;
                END;
                BEGIN
                    UPDATE encoding_jobs SET status='READY',finished_at=clock_timestamp();
                    SET CONSTRAINTS encoding_ready_job IMMEDIATE;
                    RAISE EXCEPTION 'isolated READY job accepted';
                EXCEPTION WHEN SQLSTATE 'P0394' THEN NULL;
                END;
            END $$;
            UPDATE video_assets SET status='READY',hls_bucket='vod-hls',
                hls_master_object_key='video-assets/'||id||'/attempt-1/master.m3u8',duration_seconds=60,
                width=640,height=360,codec='h264';
            UPDATE encoding_jobs SET status='READY',finished_at=clock_timestamp();
            SET CONSTRAINTS encoding_ready_asset, encoding_ready_job IMMEDIATE;
            SELECT count(*)=1 FROM video_assets WHERE status='READY' AND timeline_id IS NULL AND retired_at IS NULL;
            RESET ROLE;
            SELECT count(*) FROM episodes WHERE first_playable_at IS NOT NULL;
            INSERT INTO users(id,email,password_hash,display_name,status,created_at,updated_at)
            VALUES(gen_random_uuid(),'fixture@example.test','unused','Fixture','ACTIVE',now(),now());
            INSERT INTO subtitle_sets SELECT id,0 FROM video_assets;
            INSERT INTO vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,mode,digests,reviewer)
            SELECT a.id,1,a.episode_id,'1',0,'APPROVED','HARD','{{}}',u.id
            FROM video_assets a CROSS JOIN users u WHERE u.email='fixture@example.test';
            UPDATE video_assets SET timeline_id=gen_random_uuid();
            UPDATE episodes e SET active_video_asset_id=a.id, activation_generation=1
                FROM video_assets a WHERE a.episode_id=e.id;
            UPDATE titles SET status='PUBLISHED' WHERE slug='claim';
            SET CONSTRAINTS ALL IMMEDIATE;
            SELECT first_playable_kind FROM episodes;
            ROLLBACK;
            """
        if self._psql(sql, "worker lifecycle").splitlines() != ["t", "t", "0", "LAUNCH"]:
            raise SmokeError("Check failed: READY trigger owner, ACL or lifecycle")
        print("PASS fenced READY and worker lifecycle guard", flush=True)

    def database_checks(self):
        # Pre-#106 layout: the bootstrap superuser migrated and owns every relation.
        self.compose_run("up", "-d", "--wait", "--wait-timeout", "120", "--no-build", "postgres", label="postgres up")
        legacy = dict(self.env, FLYWAY_USER=self.env["POSTGRES_USER"], FLYWAY_PASSWORD=self.env["POSTGRES_PASSWORD"],
                      FLYWAY_TARGET="17", FLYWAY_LOCATIONS="filesystem:/flyway/sql")
        previous, self.env = self.env, legacy
        try:
            self.compose_run("run", "--rm", "--no-deps", "-e", "FLYWAY_USER", "-e", "FLYWAY_PASSWORD",
                             "-e", "FLYWAY_LOCATIONS", "-e", "FLYWAY_TARGET", "flyway", label="legacy migration")
        finally:
            self.env = previous
        if self._psql("SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' "
                      "AND relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user);",
                      "legacy ownership").strip() != "0":
            raise SmokeError("Check failed: legacy-layout-prepared")
        print("PASS pre-#106 database migrated by the bootstrap superuser", flush=True)
        # The definer must first be created by the restricted owner, never the bootstrap superuser.
        version = self._psql("SELECT max(version::int) FROM flyway_schema_history WHERE success", "legacy version")
        if version.strip() != "17":
            raise SmokeError("Check failed: legacy version")
        # The normal dependency path: postgres-init (roles, ownership), then Flyway as the owner.
        # `run` returns Flyway's own exit status after its dependency conditions held.
        self.compose_run("run", "--rm", "flyway", label="flyway with dependencies")
        self.assert_ownership_and_grants()
        for _ in range(2):  # Both steps are idempotent on an initialized database.
            self.compose_run("run", "--rm", "--no-deps", "postgres-init", label="postgres-init rerun")
            self.compose_run("run", "--rm", "--no-deps", "flyway", label="flyway rerun")
        self.assert_ownership_and_grants()
        print("PASS init and owner migration: ownership transferred, exact grants, idempotent reruns", flush=True)
        self.lifecycle_checks()
        # The release runbook changes the schema owner before the previous identity is retired.
        self.env["POSTGRES_OWNER_USER"] += "_next"
        self.env["POSTGRES_OWNER_PASSWORD"] = secrets.token_urlsafe(32)
        self.compose_run("run", "--rm", "--no-deps", "postgres-init", label="schema owner rotation")
        self.compose_run("run", "--rm", "--no-deps", "flyway", label="rotated owner grants")
        self.assert_ownership_and_grants()
        self.lifecycle_checks()
        print("PASS schema owner rotation before retiring the previous identity", flush=True)
        # A reused role that inherits another role's privileges is refused, not silently kept.
        worker = self.env["POSTGRES_WORKER_USER"]
        self._psql('GRANT pg_read_all_data TO "%s";' % worker, "membership fixture")
        refused = self.compose_run("run", "--rm", "--no-deps", "postgres-init", check=False, label="membership init")
        if refused.returncode == 0 or "failed: role membership check" not in refused.stderr:
            raise SmokeError("Check failed: init-refuses-role-membership")
        self._psql('REVOKE pg_read_all_data FROM "%s";' % worker, "membership revoke")
        self.compose_run("run", "--rm", "--no-deps", "postgres-init", label="postgres-init after revoke")
        print("PASS init refuses a configured role that holds another role's membership", flush=True)
        self.compose_run("run", "--rm", "--no-deps", "--entrypoint", "/bin/sh", "postgres-init", "-ec", ROLE_CHECKS,
                         label="role checks")
        print("PASS owner, backend and worker roles can do only their own operations", flush=True)
        # Rotation: init updates the configured password; the previous one stops working.
        previous_password = self.env["POSTGRES_BACKEND_PASSWORD"]
        self.env = dict(self.env, POSTGRES_BACKEND_PASSWORD=secrets.token_urlsafe(32),
                        AUDIT_PREVIOUS_BACKEND_PASSWORD=previous_password)
        self.compose_run("run", "--rm", "--no-deps", "-e", "POSTGRES_BACKEND_PASSWORD", "postgres-init",
                         label="rotation init")
        self.compose_run("run", "--rm", "--no-deps", "-e", "POSTGRES_BACKEND_PASSWORD",
                         "-e", "AUDIT_PREVIOUS_BACKEND_PASSWORD", "--entrypoint", "/bin/sh", "postgres-init",
                         "-ec", ROLE_CHECKS, label="rotation checks")
        print("PASS backend password rotation through postgres-init", flush=True)

    def static_checks(self):
        config = json.loads(self.compose_run("config", "--format", "json", label="config", record=False).stdout)
        try:
            validate_proxy_topology(config)
        except (ValueError, KeyError):
            raise SmokeError("Check failed: proxy-network-topology") from None
        print("PASS edge/proxy/internal topology and Nginx-only forwarded trust", flush=True)

    def running_stack_checks(self):
        """Probes in a caller-started full stack after its aggregate health is UP: the apps hold
        only their scoped sessions, and Nginx reaches only the backend."""
        inspect = self.run(["docker", "network", "inspect", "--format", "{{.Internal}}",
                            self.project + "_vod_internal", self.project + "_vod_edge",
                            self.project + "_vod_proxy"], label="network inspect")
        if inspect.stdout.split() != ["true", "false", "false"]:
            raise SmokeError("Check failed: running-network-internal-flags")
        self.static_checks()
        services = json.loads(self.compose_run("config", "--format", "json", label="config", record=False).stdout)[
            "services"]
        backend, worker = services["backend"]["environment"], services["worker"]["environment"]
        # Every JDBC session belongs to an application role; the backend's pool is open after health UP.
        sessions = set(self._psql("SELECT DISTINCT usename FROM pg_stat_activity "
                                  "WHERE application_name = 'PostgreSQL JDBC Driver';", "database sessions").split())
        if backend["SPRING_DATASOURCE_USERNAME"] not in sessions or not sessions <= {
                backend["SPRING_DATASOURCE_USERNAME"], worker["SPRING_DATASOURCE_USERNAME"]}:
            raise SmokeError("Check failed: applications-use-their-database-roles")
        listed = self.compose_run("exec", "-T", "rabbitmq", "rabbitmqctl", "--quiet", "list_connections", "user",
                                  "--formatter", "json", label="broker connections").stdout
        users = {connection["user"] for connection in json.loads(listed or "[]")}
        if backend["RABBITMQ_USERNAME"] not in users or not users <= {
                backend["RABBITMQ_USERNAME"], worker["RABBITMQ_USERNAME"]}:
            raise SmokeError("Check failed: applications-use-their-broker-users")
        print("PASS the running applications use only their scoped identities", flush=True)
        def from_edge(*command):
            return self.probe("nginx", command, label="edge probe")

        # Each negative probe has a positive control, so a missing tool cannot pass vacuously.
        if not (from_edge("wget", "-q", "-T", "3", "-O", "/dev/null", "http://backend:8080/api/v1/health")
                and from_edge("getent", "hosts", "backend")
                and from_edge("nc", "-z", "-w", "3", self.address("backend", "vod_proxy"), "8080")):
            raise SmokeError("Check failed: edge-reaches-backend")
        # Docker DNS answers only for attached networks, so a resolvable name means a shared network.
        internal_names = ("postgres", "rabbitmq", "minio", "worker", "flyway", "minio-init", "postgres-init")
        if any_probe_succeeds(from_edge, [("getent", "hosts", name) for name in internal_names]):
            raise SmokeError("Check failed: edge-cannot-resolve-internal-services")
        # Not even by address: the edge has no route into the internal network.
        internal_ports = (("postgres", "5432"), ("minio", "9000"), ("backend", "8080"))
        address_probes = [("nc", "-z", "-w", "3", self.address(name, "vod_internal"), port)
                          for name, port in internal_ports]
        if any_probe_succeeds(from_edge, address_probes):
            raise SmokeError("Check failed: edge-cannot-reach-internal-addresses")
        print("PASS Nginx reaches the backend but no internal service by name or address", flush=True)

        def from_frontend(*command):
            return self.probe("frontend", command, label="frontend probe")

        if not (from_frontend("wget", "-q", "-T", "3", "-O", "/dev/null", "http://127.0.0.1/")
                and from_frontend("getent", "hosts", "frontend")
                and from_frontend("nc", "-z", "-w", "3", "127.0.0.1", "80")):
            raise SmokeError("Check failed: frontend-probe-positive-controls")
        backend_probes = [("getent", "hosts", "backend"),
                          ("wget", "-q", "-T", "3", "-O", "/dev/null", "http://backend:8080/api/v1/health")]
        backend_probes += [("nc", "-z", "-w", "3", self.address("backend", network), "8080")
                           for network in ("vod_proxy", "vod_internal")]
        if any_probe_succeeds(from_frontend, backend_probes):
            raise SmokeError("Check failed: frontend-cannot-reach-backend")
        print("PASS frontend cannot reach backend by name or either address (positive controls passed)", flush=True)

        def internal_status(path, *arguments):
            # Silo's pinned image uses curl in its healthcheck and is only on vod_internal.
            result = self.compose_run("exec", "-T", "minio", "curl", "-sS", "--max-time", "5",
                                      "-o", "/dev/null", "-w", "%{http_code}", *arguments,
                                      "http://backend:8080" + path, label="internal trust probe")
            return result.stdout.strip()

        login = "/api/v1/auth/login"
        body = ("-H", "Content-Type: application/json", "-d", "{}")
        if internal_status("/api/v1/health") != "200" or internal_status(login, *body) != "400":
            raise SmokeError("Check failed: internal-trust-positive-controls")
        # Keep curl's default Host=backend:8080: only forged forwarded values could match Origin.
        # Use a non-auth route: only CORS may reject this forged origin. An auth
        # Origin rejection would hide a regression in forwarded-header trust.
        if internal_status("/api/v1/health", "-H", "X-Forwarded-Host: forged.example.test",
                           "-H", "X-Forwarded-Port: 9443", "-H", "X-Forwarded-Proto: https",
                           "-H", "X-Forwarded-For: 198.51.100.7",
                           "-H", "Origin: https://forged.example.test:9443") != "403":
            raise SmokeError("Check failed: internal-peer-forwarded-forgery-rejected")
        print("PASS vod_internal peer cannot forge forwarded origin; direct GET/POST controls passed", flush=True)

    def address(self, service, network):
        inspected = self.run(["docker", "inspect", "--format", "{{(index .NetworkSettings.Networks \""
                              + self.project + "_" + network + "\").IPAddress}}", self.project + "-" + service + "-1"],
                             label="container address").stdout.strip()
        if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", inspected):
            raise SmokeError("Check failed: container-address-present")
        return inspected

    def assert_no_leaks(self):
        self.compose_run("logs", "--no-color", "postgres", label="service logs")
        combined = "".join(self.outputs)
        if any(value in combined for value in secret_values(self.env)):
            raise SmokeError("Check failed: credentials-absent-from-output")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--running-stack", action="store_true",
                        help="Only probe the network split of a full stack the caller started")
    args = parser.parse_args()
    require_project(args.project)
    with tempfile.TemporaryDirectory(prefix="vod-identity-smoke-") as directory:
        env_file = Path(directory) / "empty.env"
        env_file.write_text("", encoding="utf-8")
        if args.running_stack:
            # Interpolates like the caller's `up --env-file /dev/null`: pass the same environment.
            smoke = Smoke(args.project, dict(os.environ), str(env_file))
            smoke.running_stack_checks()
            smoke.assert_no_leaks()
            return
        smoke = Smoke(args.project, generated_environment(), str(env_file))
        smoke.require_fresh()
        failure = None
        try:
            smoke.static_checks()
            smoke.database_checks()
            smoke.assert_no_leaks()
        except BaseException as error:  # Preserve the first failure through cleanup.
            failure = error
        finally:
            cleanup = smoke.compose_run("down", "--volumes", "--remove-orphans", check=False, label="cleanup")
            if failure is None and cleanup.returncode:
                failure = SmokeError("Cleanup failed")
        if failure is not None:
            raise failure
    print("PASS least-privilege service identity smoke; disposable project removed", flush=True)


if __name__ == "__main__":
    try:
        main()
    except SmokeError as error:
        raise SystemExit("FAIL service identity smoke: " + str(error))
    except Exception as error:
        # Avoid tracebacks that can include command or configuration payloads.
        raise SystemExit("FAIL service identity smoke: " + type(error).__name__)
