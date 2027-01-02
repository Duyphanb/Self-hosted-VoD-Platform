"""Exercise the #106 identity scripts' real shell logic with stub tools, without Docker."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import unittest


REPOSITORY = Path(__file__).resolve().parents[2]
SHELL = shutil.which("sh")
if SHELL is None:
    git_shell = Path("C:/Program Files/Git/bin/sh.exe")
    SHELL = str(git_shell) if git_shell.exists() else None

RECORDING_ENTRYPOINT = '''#!/bin/sh
printf '%s\\n' "$@" > "$AUDIT/args"
cat > "$AUDIT/stdin"
'''


class ScriptFixture:
    """A temporary directory with stub executables first on PATH and an audit folder."""

    def __init__(self, test):
        self.directory = tempfile.TemporaryDirectory(prefix=".identity-test-", dir=REPOSITORY / "deploy/tests")
        test.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name)
        self.audit = self.path / "audit"
        self.audit.mkdir()

    def tool(self, name, body):
        executable = self.path / name
        executable.write_text(body, encoding="utf-8", newline="\n")
        executable.chmod(0o755)

    def script(self, relative, replacements=()):
        source = (REPOSITORY / relative).read_text(encoding="utf-8")
        for old, new in replacements:
            assert source.count(old) >= 1, "Fixture target changed: " + old
            source = source.replace(old, new)
        target = self.path / Path(relative).name
        target.write_text(source, encoding="utf-8", newline="\n")
        return target

    def run(self, script, arguments=(), **environment):
        # Never inherit a developer's service settings; each test states its own.
        env = {name: value for name, value in os.environ.items()
               if not name.startswith(("POSTGRES_", "RABBITMQ_", "PG"))}
        env.update(PATH=str(self.path) + os.pathsep + os.environ["PATH"], AUDIT=self.audit.as_posix(), LC_ALL="C")
        env.update(environment)
        return subprocess.run([SHELL, str(script), *arguments], env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, encoding="utf-8", timeout=20)

    def read(self, name):
        target = self.audit / name
        return target.read_text(encoding="utf-8") if target.exists() else None


@unittest.skipUnless(SHELL, "POSIX shell is required for identity script tests")
class RabbitmqEntrypointTests(unittest.TestCase):
    BASE = {"RABBITMQ_DEFAULT_USER": "fixture-admin", "RABBITMQ_DEFAULT_PASS": "fixture-admin-secret",
            "RABBITMQ_BACKEND_USERNAME": "fixture-backend", "RABBITMQ_BACKEND_PASSWORD": "fixture-backend-secret",
            "RABBITMQ_WORKER_USERNAME": "fixture-worker", "RABBITMQ_WORKER_PASSWORD": "fixture-worker-secret",
            "RABBITMQ_ENCODING_QUEUE": "video-encoding-queue"}

    def start(self, **overrides):
        fixture = ScriptFixture(self)
        fixture.tool("docker-entrypoint.sh", RECORDING_ENTRYPOINT)
        fixture.tool("chown", '#!/bin/sh\nprintf \'%s\\n\' "$@" >> "$AUDIT/chown"\n')
        runtime = fixture.path / "run"
        config = fixture.path / "conf.d"
        config.mkdir()
        script = fixture.script("deploy/rabbitmq-entrypoint.sh", (
            ("/run/vod-rabbitmq", runtime.as_posix()), ("/etc/rabbitmq/conf.d", config.as_posix())))
        environment = dict(self.BASE)
        environment.update(overrides)
        environment = {name: value for name, value in environment.items() if value is not None}
        result = fixture.run(script, ("rabbitmq-server",), **environment)
        definitions = runtime / "definitions.json"
        return fixture, result, definitions, config / "90-vod-definitions.conf"

    def test_definitions_hold_the_administrator_and_scoped_users(self):
        fixture, result, definitions, config = self.start()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(fixture.read("args").splitlines(), ["rabbitmq-server"])
        self.assertEqual(config.read_text(encoding="utf-8"), "load_definitions = " + definitions.as_posix() + "\n")
        self.assertEqual(sorted(fixture.read("chown").split()), sorted(
            ["rabbitmq:rabbitmq", definitions.parent.as_posix(), definitions.as_posix(), config.as_posix()]))
        document = json.loads(definitions.read_text(encoding="utf-8"))
        self.assertEqual(document["vhosts"], [{"name": "/"}])
        self.assertEqual(document["users"], [
            {"name": "fixture-admin", "password": "fixture-admin-secret", "tags": ["administrator"]},
            {"name": "fixture-backend", "password": "fixture-backend-secret", "tags": []},
            {"name": "fixture-worker", "password": "fixture-worker-secret", "tags": []}])
        permissions = {entry["user"]: entry for entry in document["permissions"]}
        self.assertEqual({entry["vhost"] for entry in document["permissions"]}, {"/"})
        self.assertEqual((permissions["fixture-admin"]["configure"], permissions["fixture-admin"]["write"],
                          permissions["fixture-admin"]["read"]), (".*", ".*", ".*"))
        q = "video-encoding-queue"
        topology = "^(" + q + "|" + q + "\\.dlx|" + q + "\\.dlq)$"
        self.assertEqual(permissions["fixture-backend"], {
            "user": "fixture-backend", "vhost": "/", "configure": topology,
            "write": "^(amq\\.default|" + q + "\\.dlx|" + q + "\\.dlq)$", "read": "^(" + q + "|" + q + "\\.dlx)$"})
        self.assertEqual(permissions["fixture-worker"], {
            "user": "fixture-worker", "vhost": "/", "configure": topology,
            "write": "^(" + q + "\\.dlx|" + q + "\\.dlq)$", "read": "^(" + q + "|" + q + "\\.dlx)$"})
        for secret in ("fixture-admin-secret", "fixture-backend-secret", "fixture-worker-secret"):
            self.assertNotIn(secret, result.stdout + result.stderr + fixture.read("args") + fixture.read("chown"))

    def test_scoped_permissions_match_only_the_encoding_topology(self):
        _, result, definitions, _ = self.start(RABBITMQ_ENCODING_QUEUE="jobs.v1")
        self.assertEqual(result.returncode, 0, result.stderr)
        permissions = {entry["user"]: entry for entry in json.loads(definitions.read_text(encoding="utf-8"))["permissions"]}

        def allowed(user, kind, resource):
            return re.search(permissions[user][kind], resource) is not None

        for user in ("fixture-backend", "fixture-worker"):
            for resource in ("jobs.v1", "jobs.v1.dlx", "jobs.v1.dlq"):
                self.assertTrue(allowed(user, "configure", resource), (user, resource))
            for resource in ("jobsXv1", "jobs.v1.other", "other", "amq.default", "jobs.v1.dlqX", "Xjobs.v1"):
                self.assertFalse(allowed(user, "configure", resource), (user, resource))
            self.assertTrue(allowed(user, "read", "jobs.v1"))
            self.assertTrue(allowed(user, "read", "jobs.v1.dlx"))
            self.assertFalse(allowed(user, "read", "jobs.v1.dlq"), user)
            self.assertTrue(allowed(user, "write", "jobs.v1.dlx"))
            self.assertTrue(allowed(user, "write", "jobs.v1.dlq"))
            self.assertFalse(allowed(user, "write", "jobs.v1"), user)
            self.assertFalse(allowed(user, "write", "amq.direct"), user)
        self.assertTrue(allowed("fixture-backend", "write", "amq.default"))
        self.assertFalse(allowed("fixture-worker", "write", "amq.default"))

    def test_json_special_characters_are_escaped(self):
        password = 'quote"back\\slash-\u00e9'
        _, result, definitions, _ = self.start(RABBITMQ_BACKEND_PASSWORD=password, RABBITMQ_WORKER_USERNAME='odd"user\\')
        self.assertEqual(result.returncode, 0, result.stderr)
        users = {user["name"]: user["password"] for user in json.loads(definitions.read_text(encoding="utf-8"))["users"]}
        self.assertEqual(users["fixture-backend"], password)
        self.assertIn('odd"user\\', users)

    def test_invalid_configuration_fails_before_the_broker_starts(self):
        cases = {"missing admin": {"RABBITMQ_DEFAULT_USER": None}, "blank worker secret": {"RABBITMQ_WORKER_PASSWORD": " "},
                 "control character": {"RABBITMQ_BACKEND_PASSWORD": "tab\there"},
                 "backend reuses admin": {"RABBITMQ_BACKEND_USERNAME": "fixture-admin"},
                 "worker reuses backend": {"RABBITMQ_WORKER_USERNAME": "fixture-backend"},
                 "secret reuse": {"RABBITMQ_WORKER_PASSWORD": "fixture-admin-secret"},
                 "reserved queue": {"RABBITMQ_ENCODING_QUEUE": "amq.jobs"},
                 "unsafe queue": {"RABBITMQ_ENCODING_QUEUE": "jobs|other"},
                 "long queue": {"RABBITMQ_ENCODING_QUEUE": "q" * 252}}
        for label, overrides in cases.items():
            with self.subTest(label):
                fixture, result, definitions, config = self.start(**overrides)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stderr.strip(), "Broker identity initialization failed: configuration validation")
                self.assertIsNone(fixture.read("args"))
                self.assertFalse(definitions.exists())
                self.assertFalse(config.exists())


@unittest.skipUnless(SHELL, "POSIX shell is required for identity script tests")
class PostgresInitTests(unittest.TestCase):
    BASE = {"POSTGRES_HOST": "postgres", "POSTGRES_PORT": "5432", "POSTGRES_DB": "fixture_platform",
            "POSTGRES_USER": "fixture_bootstrap", "POSTGRES_PASSWORD": "fixture-bootstrap-secret",
            "POSTGRES_OWNER_USER": "fixture_owner", "POSTGRES_OWNER_PASSWORD": "fixture-owner-secret",
            "POSTGRES_BACKEND_USER": "fixture_backend", "POSTGRES_BACKEND_PASSWORD": "fixture-backend-secret",
            "POSTGRES_WORKER_USER": "fixture_worker", "POSTGRES_WORKER_PASSWORD": "fixture-worker-secret"}
    SECRETS = ("fixture-bootstrap-secret", "fixture-owner-secret", "fixture-backend-secret", "fixture-worker-secret")
    # The stub records argv/connection environment and the provisioning script. FAIL_AFTER
    # simulates an error after a marker; NO_SERVER fails the connection probe.
    PSQL = '''#!/bin/sh
printf '%s\\n' "$@" >> "$AUDIT/argv"
printf '%s|%s|%s|%s|%s\\n' "$PGHOST" "$PGPORT" "$PGDATABASE" "$PGUSER" "$PGPASSWORD" >> "$AUDIT/connection"
case " $* " in
  *" -c "*) [ -z "${NO_SERVER:-}" ] || exit 2; exit 0 ;;
esac
cat > "$AUDIT/script.sql"
if [ -n "${FAIL_AFTER:-}" ]; then
  printf 'VOD_STEP:session settings\\nVOD_STEP:%s\\n' "$FAIL_AFTER"
  echo "ERROR: statement quoting $POSTGRES_OWNER_PASSWORD" >&2
  exit 3
fi
printf 'VOD_STEP:complete\\n'
'''

    def start(self, **overrides):
        fixture = ScriptFixture(self)
        fixture.tool("psql", self.PSQL)
        fixture.tool("sleep", "#!/bin/sh\nexit 0\n")
        environment = dict(self.BASE)
        environment.update(overrides)
        environment = {name: value for name, value in environment.items() if value is not None}
        result = fixture.run(REPOSITORY / "deploy/postgres-init.sh", **environment)
        for secret in self.SECRETS:
            self.assertNotIn(secret, result.stdout + result.stderr)
            self.assertNotIn(secret, fixture.read("argv") or "")
        return fixture, result

    def test_provisioning_reads_every_secret_from_the_environment(self):
        fixture, result = self.start()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "Database roles and schema ownership initialized")
        self.assertEqual(set(fixture.read("connection").splitlines()),
                         {"postgres|5432|fixture_platform|fixture_bootstrap|fixture-bootstrap-secret"})
        script = fixture.read("script.sql")
        for secret in self.SECRETS:
            self.assertNotIn(secret, script)
        for variable in ("POSTGRES_OWNER_PASSWORD", "POSTGRES_BACKEND_PASSWORD", "POSTGRES_WORKER_PASSWORD"):
            self.assertIn("\\getenv " + variable.split("_")[1].lower() + "_password " + variable, script)
        # Server-log suppression precedes the transaction that carries the passwords.
        self.assertLess(script.index("SET log_min_error_statement = 'panic';"), script.index("BEGIN;"))
        self.assertLess(script.index("BEGIN;"), script.index("PASSWORD :'owner_password'"))
        for attributes in ("NOSUPERUSER", "NOCREATEDB", "NOCREATEROLE", "NOREPLICATION", "NOBYPASSRLS"):
            self.assertEqual(script.count(attributes), 3, attributes)
        # A reused role holding any membership is refused before its password or grants change.
        membership = script.index("\\echo VOD_STEP:role membership check")
        self.assertLess(script.index("BEGIN;"), membership)
        self.assertLess(membership, script.index("ALTER ROLE"))
        self.assertIn("RAISE EXCEPTION", script[membership:script.index("ALTER ROLE")])
        self.assertIn("WHERE r.rolname IN (:'owner_user', :'backend_user', :'worker_user')) \\gexec", script)
        self.assertIn("GRANT USAGE, CREATE ON SCHEMA public TO :\"owner_user\";", script)
        self.assertIn("GRANT USAGE ON SCHEMA public TO :\"backend_user\", :\"worker_user\";", script)
        self.assertIn("REVOKE ALL ON public.studio_editor_drafts FROM PUBLIC, %I', :'worker_user'", script)
        self.assertIn("REVOKE DELETE ON public.studio_editor_drafts FROM %I', :'backend_user'", script)
        self.assertEqual(script.count("WHERE to_regclass('public.studio_editor_drafts') IS NOT NULL \\gexec"), 2)

    def test_invalid_or_reused_identities_fail_before_any_connection(self):
        cases = {"uppercase role": {"POSTGRES_BACKEND_USER": "Fixture_backend"},
                 "dash in role": {"POSTGRES_WORKER_USER": "fixture-worker"},
                 "digit first": {"POSTGRES_OWNER_USER": "1owner"},
                 "reserved prefix": {"POSTGRES_OWNER_USER": "pg_owner"},
                 "too long": {"POSTGRES_WORKER_USER": "w" * 64},
                 "blank role": {"POSTGRES_BACKEND_USER": ""},
                 "missing password": {"POSTGRES_WORKER_PASSWORD": None},
                 "blank password": {"POSTGRES_OWNER_PASSWORD": "  "},
                 "missing database": {"POSTGRES_DB": None},
                 "owner is bootstrap": {"POSTGRES_OWNER_USER": "fixture_bootstrap"},
                 "worker is backend": {"POSTGRES_WORKER_USER": "fixture_backend"},
                 "backend reuses bootstrap secret": {"POSTGRES_BACKEND_PASSWORD": "fixture-bootstrap-secret"},
                 "worker reuses owner secret": {"POSTGRES_WORKER_PASSWORD": "fixture-owner-secret"}}
        for label, overrides in cases.items():
            with self.subTest(label):
                fixture, result = self.start(**overrides)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stderr.strip(), "Database role initialization failed: configuration validation")
                self.assertIsNone(fixture.read("argv"))

    def test_unreachable_server_fails_after_bounded_retries(self):
        fixture, result = self.start(NO_SERVER="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stderr.strip(), "Database role initialization failed: authentication or endpoint unavailable")
        self.assertEqual(fixture.read("argv").count("SELECT 1"), 30)
        self.assertIsNone(fixture.read("script.sql"))

    def test_failure_names_the_last_phase_without_tool_output(self):
        for phase in ("role provisioning", "role membership check", "database privileges", "schema privileges",
                      "ownership transfer"):
            with self.subTest(phase):
                _, result = self.start(FAIL_AFTER=phase)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stderr.strip(), "Database role initialization failed: " + phase)
                self.assertNotIn("ERROR", result.stdout + result.stderr)


class FlywayGrantCallbackTests(unittest.TestCase):
    def test_callback_resets_then_grants_only_the_documented_privileges(self):
        statements = [line.strip() for line in (REPOSITORY / "deploy/flyway/afterMigrate.sql").read_text(
            encoding="utf-8").splitlines() if line.strip() and not line.startswith("--")]
        self.assertEqual(statements, [
            'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${backend_role}", "${worker_role}";',
            'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "${backend_role}", "${worker_role}";',
            'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${backend_role}";',
            'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${backend_role}";',
            'REVOKE ALL ON TABLE "${flyway:table}" FROM "${backend_role}";',
            'GRANT SELECT ON TABLE encoding_jobs, video_assets TO "${worker_role}";',
            'DO $grants$',
            'DECLARE',
            'ready regprocedure := to_regprocedure(',
            "'public.finish_ready(uuid,uuid,integer,text,text,integer,integer,integer,text,integer,jsonb)');",
            'previous_grantee name;',
            'BEGIN',
            "IF to_regclass('public.video_marker_sets') IS NOT NULL OR EXISTS (",
            "SELECT FROM pg_attribute WHERE attrelid='public.video_assets'::regclass",
            "AND attname='chapter_candidates' AND NOT attisdropped",
            ') THEN',
            "IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='chapter_output' AND tgenabled IN ('O','A')",
            "AND tgrelid='public.video_assets'::regclass",
            "AND tgfoid=to_regprocedure('public.guard_chapter_output()'))",
            "OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='marker_edit' AND tgenabled IN ('O','A')",
            "AND tgrelid=to_regclass('public.video_marker_sets')",
            "AND tgfoid=to_regprocedure('public.guard_marker_edit()')) THEN",
            "RAISE EXCEPTION 'Missing chapter or marker guard';",
            'END IF;',
            'REVOKE ALL ON public.video_marker_sets FROM PUBLIC, "${worker_role}", "${backend_role}";',
            'GRANT SELECT, INSERT, UPDATE (revision, confirmed_revision, draft, own, carried,',
            'source_asset_id, source_attempt, source_revision)',
            'ON public.video_marker_sets TO "${backend_role}";',
            'GRANT UPDATE (chapter_candidates) ON public.video_assets TO "${worker_role}";',
            "IF has_table_privilege('${worker_role}', 'public.video_marker_sets', 'SELECT,INSERT,UPDATE,DELETE')",
            "OR has_table_privilege('${backend_role}', 'public.video_marker_sets', 'UPDATE,DELETE')",
            "OR has_column_privilege('${backend_role}', 'public.video_marker_sets', 'attempt', 'UPDATE') THEN",
            "RAISE EXCEPTION 'Excessive marker privileges';",
            'END IF;',
            'END IF;',
            "IF to_regclass('public.studio_editor_drafts') IS NOT NULL THEN",
            'REVOKE ALL ON public.studio_editor_drafts FROM PUBLIC, "${worker_role}";',
            'REVOKE DELETE ON public.studio_editor_drafts FROM "${backend_role}";',
            'END IF;',
            "IF to_regclass('public.viewer_image_variants') IS NOT NULL THEN",
            'REVOKE ALL ON public.title_image_sets, public.title_image_variants,',
            'public.asset_frame_sets, public.asset_frame_variants FROM "${backend_role}";',
            'REVOKE INSERT, UPDATE, DELETE ON public.viewer_image_variants FROM "${backend_role}";',
            'END IF;',
            "IF to_regclass('public.image_jobs') IS NOT NULL THEN",
            'REVOKE INSERT, UPDATE, DELETE ON public.image_jobs FROM "${backend_role}";',
            'GRANT INSERT (id, request_key, admin_id, title_id, kind, state, upload_reservation_id, writer_incarnation),',
            'UPDATE (state, byte_length, sha256, media_type, queued_at, failure_code, cleanup_pending)',
            'ON public.image_jobs TO "${backend_role}";',
            'END IF;',
            "IF to_regclass('public.image_promotions') IS NOT NULL THEN",
            'REVOKE ALL ON public.image_promotions, public.title_image_sources FROM "${backend_role}";',
            'GRANT SELECT, INSERT ON public.image_promotions, public.title_image_sources,',
            'public.title_image_sets, public.title_image_variants TO vod_frame_writer;',
            'GRANT UPDATE (is_current, superseded_at) ON public.title_image_sets TO vod_frame_writer;',
            'GRANT SELECT, UPDATE (state, worker_incarnation, sandbox_reservation_id, fence, exchange_id,',
            'retry_count, retry_after, failure_code, cleanup_pending) ON public.image_jobs TO vod_frame_writer;',
            '-- PostgreSQL row locks require UPDATE privilege on at least one column. The non-login',
            '-- role exposes only fixed functions and performs no UPDATE of titles or ledger holders.',
            'GRANT SELECT (id, status), UPDATE (id) ON public.titles TO vod_frame_writer;',
            'GRANT UPDATE (registered_at) ON public.disk_ledger_holders TO vod_frame_writer;',
            'GRANT EXECUTE ON FUNCTION public.artwork_step(text,uuid,uuid,bigint,uuid,jsonb) TO vod_frame_writer;',
            'END IF;',
            "IF to_regclass('public.admin_image_variants') IS NOT NULL THEN",
            'REVOKE INSERT, UPDATE, DELETE ON public.admin_image_variants FROM "${backend_role}";',
            'END IF;',
            "IF to_regclass('public.image_version_history') IS NOT NULL THEN",
            'REVOKE ALL ON public.image_version_history FROM "${backend_role}";',
            'GRANT SELECT ON public.video_assets, public.encoding_jobs, public.disk_reservations,',
            'public.disk_ledger_holders TO vod_frame_writer;',
            'GRANT SELECT, INSERT ON public.asset_frame_sets, public.asset_frame_variants,',
            'public.image_version_history TO vod_frame_writer;',
            'GRANT UPDATE (published) ON public.image_version_history TO vod_frame_writer;',
            'GRANT EXECUTE ON FUNCTION public.reserve_frame(uuid,uuid,integer,uuid),',
            'public.publish_frame(uuid,uuid,integer,uuid,jsonb), public.frame_discardable(uuid,uuid) TO vod_frame_writer;',
            'END IF;',
            "IF to_regclass('public.subtitle_rights_roots') IS NOT NULL THEN",
            '-- S5 changes READY authority at the same writer fence as the pointer view.',
            '-- A broken hybrid must never reach the legacy table-wide UPDATE grant.',
            "IF ready IS NOT NULL OR to_regprocedure('public.encoding_ready_pair()') IS NULL",
            "OR to_regprocedure('public.guard_activation()') IS NULL",
            "OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.encoding_jobs'::regclass",
            "AND tgname = 'job_ready')",
            "OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('O','A') AND NOT tgisinternal AND (",
            "(tgrelid = 'public.episodes'::regclass AND tgname = 'episode_activation'",
            "AND tgfoid = to_regprocedure('public.guard_activation()'))",
            "OR (tgrelid = 'public.video_assets'::regclass AND tgname = 'encoding_ready_asset'",
            "AND tgfoid = to_regprocedure('public.encoding_ready_pair()') AND tginitdeferred)",
            "OR (tgrelid = 'public.encoding_jobs'::regclass AND tgname = 'encoding_ready_job'",
            "AND tgfoid = to_regprocedure('public.encoding_ready_pair()') AND tginitdeferred)",
            "OR (tgrelid = 'public.encoding_jobs'::regclass AND tgname = 'job_transition'",
            "AND tgfoid = to_regprocedure('public.guard_encoding_transition()'))",
            "OR (tgrelid = 'public.video_assets'::regclass AND tgname = 'asset_transition'",
            "AND tgfoid = to_regprocedure('public.guard_encoding_transition()'))",
            "OR (tgrelid = 'public.encoding_jobs'::regclass AND tgname = 'encoding_end'",
            "AND tgfoid = to_regprocedure('public.encoding_finish_guard()')))) <> 6",
            "OR (EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.episodes'::regclass",
            "AND attname = 'first_playable_at' AND NOT attisdropped)",
            "AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.episodes'::regclass",
            "AND tgname = 'episode_activated' AND tgenabled IN ('O','A')",
            "AND tgfoid = to_regprocedure('public.record_first_playable()'))) THEN",
            "RAISE EXCEPTION 'Missing S5 activation or READY guard';",
            'END IF;',
            'REVOKE ALL ON TABLE public.video_assets, public.encoding_jobs, public.subtitle_rights_roots FROM PUBLIC;',
            'REVOKE ALL ON public.effective_playback_progress FROM PUBLIC, "${backend_role}", "${worker_role}";',
            'GRANT SELECT ON public.effective_playback_progress TO "${backend_role}";',
            'REVOKE ALL ON public.subtitle_rights_roots FROM "${backend_role}", "${worker_role}";',
            'GRANT SELECT, INSERT, UPDATE (revoked_by, revoked_at, reason)',
            'ON public.subtitle_rights_roots TO "${backend_role}";',
            'GRANT UPDATE (status, failure_reason, updated_at, hls_bucket, hls_master_object_key, duration_seconds,',
            'width, height, codec, bitrate, source_streams) ON public.video_assets TO "${worker_role}";',
            'GRANT UPDATE (status, started_at, finished_at, error_message) ON public.encoding_jobs TO "${worker_role}";',
            "IF has_table_privilege('${worker_role}', 'public.video_assets', 'UPDATE,INSERT,DELETE')",
            "OR has_table_privilege('${worker_role}', 'public.encoding_jobs', 'UPDATE,INSERT,DELETE')",
            "OR has_column_privilege('${worker_role}', 'public.video_assets', 'episode_id', 'UPDATE')",
            "OR has_column_privilege('${worker_role}', 'public.encoding_jobs', 'claim_id', 'UPDATE')",
            "OR has_any_column_privilege('${worker_role}', 'public.episodes', 'UPDATE')",
            "OR has_any_column_privilege('${worker_role}', 'public.subtitle_rights_roots', 'SELECT,UPDATE') THEN",
            "RAISE EXCEPTION 'Excessive S5 worker privileges';",
            'END IF;',
            'ELSIF ready IS NULL THEN',
            '-- Historical targets through V17 only. Never silently widen rights on an incomplete V18.',
            "IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.titles')",
            "AND attname = 'first_playable_at' AND NOT attisdropped)",
            "OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.episodes')",
            "AND attname = 'activation_generation' AND NOT attisdropped)",
            "OR to_regprocedure('public.encoding_ready_pair()') IS NOT NULL THEN",
            "RAISE EXCEPTION 'Missing fenced READY function';",
            'END IF;',
            'GRANT UPDATE ON TABLE encoding_jobs, video_assets TO "${worker_role}";',
            'ELSE',
            'REVOKE ALL ON TABLE public.video_assets, public.encoding_jobs FROM PUBLIC;',
            'GRANT UPDATE (status, failure_reason, updated_at) ON public.video_assets TO "${worker_role}";',
            'GRANT UPDATE (status, started_at, finished_at, error_message) ON public.encoding_jobs TO "${worker_role}";',
            'IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = ready AND proowner = current_user::regrole',
            "AND prosecdef AND provolatile = 'v' AND proconfig = ARRAY['search_path=pg_catalog, pg_temp']) THEN",
            "RAISE EXCEPTION 'Unsafe READY function';",
            'END IF;',
            '-- Revoke explicit default grants and obsolete identities before restoring only the current worker.',
            'REVOKE ALL ON FUNCTION public.finish_ready(',
            'uuid, uuid, integer, text, text, integer, integer, integer, text, integer, jsonb',
            ') FROM PUBLIC;',
            'FOR previous_grantee IN',
            'SELECT DISTINCT pg_get_userbyid(a.grantee)',
            'FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a',
            'WHERE p.oid = ready AND a.grantee <> p.proowner AND a.grantee <> 0',
            'LOOP',
            "EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', ready, previous_grantee);",
            'END LOOP;',
            'GRANT EXECUTE ON FUNCTION public.finish_ready(',
            'uuid, uuid, integer, text, text, integer, integer, integer, text, integer, jsonb',
            ') TO "${worker_role}";',
            'END IF;',
            "IF to_regprocedure('public.disk_reserve_sandbox(uuid,uuid,uuid,bigint,bigint)') IS NOT NULL THEN",
            'GRANT EXECUTE ON FUNCTION public.disk_reserve_sandbox(uuid,uuid,uuid,bigint,bigint),',
            'public.disk_release_sandbox(uuid,uuid) TO "${worker_role}";',
            'END IF;',
            "IF to_regclass('public.encoding_queue_control') IS NOT NULL THEN",
            'REVOKE INSERT, UPDATE, DELETE ON public.encoding_queue_control, public.encoding_waiting FROM "${backend_role}";',
            'GRANT UPDATE (paused, revision, aging_seconds, dispatch_job_id, dispatch_generation, dispatch_at)',
            'ON public.encoding_queue_control TO "${backend_role}";',
            'GRANT EXECUTE ON FUNCTION public.encoding_dispatch(bigint,integer) TO "${backend_role}";',
            'GRANT SELECT (dispatch_job_id) ON public.encoding_queue_control TO "${worker_role}";',
            'GRANT EXECUTE ON FUNCTION public.encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean),',
            'public.encoding_heartbeat(uuid,uuid,integer,uuid,uuid),',
            'public.encoding_cancel_stopped(uuid,uuid,integer,uuid,uuid) TO "${worker_role}";',
            'END IF;',
            "IF to_regclass('public.disk_domains') IS NOT NULL THEN",
            'REVOKE INSERT, DELETE, UPDATE ON disk_domains FROM "${backend_role}";',
            'GRANT SELECT, UPDATE (updated_at) ON disk_domains TO "${backend_role}", "${worker_role}";',
            'GRANT SELECT, INSERT, UPDATE ON disk_ledger_holders TO "${worker_role}";',
            'GRANT SELECT, INSERT, UPDATE, DELETE ON disk_reservations TO "${worker_role}";',
            'END IF;',
            'END',
            '$grants$;'])
        compose = (REPOSITORY / "deploy/docker-compose.yml").read_text(encoding="utf-8")
        self.assertIn("FLYWAY_PLACEHOLDERS_BACKEND_ROLE: ${POSTGRES_BACKEND_USER:-vod_backend}", compose)
        self.assertIn("FLYWAY_PLACEHOLDERS_WORKER_ROLE: ${POSTGRES_WORKER_USER:-vod_worker}", compose)


class NegativeProbeTests(unittest.TestCase):
    """#285: the running-stack smoke starts its negative network probes at once but decides on every result."""

    @classmethod
    def setUpClass(cls):
        script = REPOSITORY / "deploy/tests/service-identity-smoke.py"
        spec = importlib.util.spec_from_file_location("service_identity_smoke", script)
        cls.smoke = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.smoke)

    def test_probes_run_at_once_and_each_one_finishes(self):
        started = []

        def slow_failing_probe(*command):
            started.append(command)
            time.sleep(0.5)
            return False

        commands = [("getent", "hosts", f"internal-{index}") for index in range(8)]
        began = time.monotonic()
        self.assertFalse(self.smoke.any_probe_succeeds(slow_failing_probe, commands))
        self.assertLess(time.monotonic() - began, 2.0, "Eight half-second probes must not run one by one")
        self.assertCountEqual(started, commands)

    def test_one_reachable_target_fails_the_check_after_every_probe_finished(self):
        finished = []

        def probe(target):
            if target == "slow":
                time.sleep(0.2)
            finished.append(target)
            return target == "reachable"

        self.assertTrue(self.smoke.any_probe_succeeds(probe, [("reachable",), ("slow",), ("unreachable",)]))
        self.assertCountEqual(finished, ["reachable", "slow", "unreachable"])

    def test_a_probe_error_is_raised_even_when_another_probe_succeeded(self):
        def probe(target):
            if target == "timeout":
                raise self.smoke.SmokeError("Timed out: edge probe")
            return True

        with self.assertRaisesRegex(self.smoke.SmokeError, "Timed out: edge probe"):
            self.smoke.any_probe_succeeds(probe, [("reachable",), ("timeout",)])

    def probe_with(self, stdout, returncode=0):
        smoke = self.smoke.Smoke("vod-auth-audit-unit", {}, "empty.env")
        calls = []

        def run(arguments, **options):
            calls.append(arguments)
            return subprocess.CompletedProcess(arguments, returncode, stdout=stdout, stderr="")

        smoke.run = run
        return smoke.probe("nginx", ("getent", "hosts", "postgres"), label="edge probe"), calls

    def test_a_probe_reports_its_own_exit_status_from_inside_the_container(self):
        reachable, calls = self.probe_with("172.18.0.4 postgres\n\nprobe-exit:0\n")
        self.assertTrue(reachable)
        expected = ["exec", "-T", "nginx", "sh", "-c", self.smoke.PROBE_SCRIPT, "probe", "getent", "hosts", "postgres"]
        self.assertEqual(calls[0][-len(expected):], expected)
        unreachable, _ = self.probe_with("\nprobe-exit:2\n")
        self.assertFalse(unreachable)

    def test_a_probe_that_did_not_complete_fails_instead_of_counting_as_unreachable(self):
        never_started = [("", 1), ("", 126)]
        could_not_run = [("\nprobe-exit:126\n", 0), ("\nprobe-exit:127\n", 0)]
        ended_by_signal = [("\nprobe-exit:137\n", 0), ("\nprobe-exit:143\n", 0)]
        for stdout, returncode in never_started + could_not_run + ended_by_signal:
            with self.subTest(stdout=stdout, returncode=returncode):
                with self.assertRaisesRegex(self.smoke.SmokeError, "Check failed: probe-command-ran"):
                    self.probe_with(stdout, returncode)


if __name__ == "__main__":
    unittest.main()
