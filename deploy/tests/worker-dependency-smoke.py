#!/usr/bin/env python3
"""Exercise worker JDBC and object storage against a fresh PostgreSQL/Silo Compose project.

The production init scripts provision the schema and identities. A test overlay binds the
dependencies only to random loopback ports. The runner owns and removes the project and volumes.
"""
import argparse
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[2]
SUITES = {
    "status": "com.vodplatform.worker.status.WorkerJdbcPostgresTest",
    "storage": "com.vodplatform.worker.storage.WorkerObjectStorageSiloTests",
}


class SmokeError(RuntimeError):
    """A fixed diagnostic that cannot include credentials."""


def require_reports(reports):
    for report in reports:
        if not report.is_file():
            raise SmokeError("Worker dependency test report missing")
        suite = ET.parse(report).getroot()
        if (suite.tag != "testsuite" or int(suite.attrib["tests"]) < 1
                or any(int(suite.attrib[key]) != 0 for key in ("skipped", "errors", "failures"))):
            raise SmokeError("Worker dependency suite did not execute successfully")


def fixture_environment():
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("COMPOSE_", "MINIO_", "POSTGRES_", "SPRING_", "WORKER_", "FLYWAY_"))}
    env.update({
        "POSTGRES_DB": "s5w6_fixture",
        "POSTGRES_BACKEND_USER": "s5w6_backend",
        "POSTGRES_WORKER_USER": "s5w6_worker",
        "MINIO_BUCKET_RAW": "vod-raw",
        "MINIO_BUCKET_HLS": "vod-hls",
        "MINIO_BUCKET_THUMBNAILS": "vod-thumbnails",
        "WORKER_JDBC_STATEMENT_TIMEOUT_MS": "700",
        "WORKER_JDBC_READ_TIMEOUT_SECONDS": "8",
    })
    for identity in ("POSTGRES", "POSTGRES_OWNER", "POSTGRES_BACKEND", "POSTGRES_WORKER"):
        env[identity + "_PASSWORD"] = secrets.token_urlsafe(32)
    for identity in ("MINIO", "MINIO_BACKEND", "MINIO_WORKER"):
        for kind in ("ACCESS", "SECRET"):
            env[f"{identity}_{kind}_KEY"] = "audit_" + secrets.token_hex(20)
    return env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--maven-repository")
    parser.add_argument("--before-p24a", action="store_true",
                        help="Test the hypothetical S5-first history in this disposable project only")
    args = parser.parse_args()
    if not re.fullmatch(r"s5w[67]-[a-z0-9][a-z0-9-]*", args.project):
        raise SmokeError("Use a disposable s5w6-* or s5w7-* project")
    mvn = shutil.which("mvn.cmd" if os.name == "nt" else "mvn")
    if mvn is None:
        raise SmokeError("Maven is required")

    env = fixture_environment()
    diagnostics = ROOT / "worker/target/worker-dependency-smoke" / (args.project + "-" + secrets.token_hex(4))

    def run(command, label, *, timeout=240, save_output=True, child_env=env):
        try:
            result = subprocess.run(command, cwd=ROOT, env=child_env, capture_output=True, timeout=timeout)
            if result.returncode == 0:
                return result.stdout.decode("utf-8")
            output = result.stdout + result.stderr
        except subprocess.TimeoutExpired as error:
            output = (error.stdout or b"") + (error.stderr or b"")
        if save_output:
            redacted = output.decode("utf-8", errors="replace")
            for key, value in env.items():
                if value and key.startswith(("MINIO_", "POSTGRES_", "SPRING_DATASOURCE_")) and (
                        key.endswith(("_KEY", "_PASSWORD"))):
                    redacted = redacted.replace(value, "[redacted]")
            diagnostics.mkdir(parents=True, exist_ok=True)
            (diagnostics / (label + ".log")).write_text(redacted, encoding="utf-8")
        raise SmokeError("Command failed: " + label)

    project_label = "label=com.docker.compose.project=" + args.project
    for command in (["ps", "-aq"], ["volume", "ls", "-q"], ["network", "ls", "-q"]):
        if run(["docker", *command, "--filter", project_label], "check-project").strip():
            raise SmokeError("Project already exists; refusing reuse")

    with tempfile.TemporaryDirectory(prefix="s5w6-worker-dependencies-") as directory:
        overlay = Path(directory) / "ports.json"
        config_overlay = {
            "services": {name: {"ports": [{"target": port, "host_ip": "127.0.0.1"}],
                                "networks": ["vod_internal", "audit_published"]}
                         for name, port in (("postgres", 5432), ("minio", 9000))},
            "networks": {"audit_published": {}},
        }
        if args.before_p24a:
            migrations = Path(directory) / "pre-p24a"
            migrations.mkdir()
            source = ROOT / "backend/common/src/main/resources/db/migration"
            for path in source.glob("V*__*.sql"):
                version = int(path.name[1:].split("__")[0])
                if version <= 37 and version not in (18, 28):
                    shutil.copyfile(path, migrations / path.name)
            config_overlay["services"]["flyway"] = {"volumes": [{
                "type": "bind", "source": str(migrations), "target": "/flyway/sql", "read_only": True
            }]}
        overlay.write_text(json.dumps(config_overlay), encoding="utf-8")
        compose = ["docker", "compose", "-p", args.project, "--env-file", os.devnull,
                   "-f", "deploy/docker-compose.yml", "-f", str(overlay)]

        def local_port(service, target):
            output = run(compose + ["port", service, str(target)], service + "-port").strip()
            match = re.fullmatch(r"127\.0\.0\.1:([1-9][0-9]{0,4})", output)
            if match is None:
                raise SmokeError("Dependency must publish a loopback port")
            return match.group(1)

        try:
            config = run(compose + ["config", "--format", "json"], "compose-config", save_output=False)
            worker = json.loads(config)["services"]["worker"]["environment"]
            # Check the production identity mapping before pointing the test client at loopback.
            for target, source in (("SPRING_DATASOURCE_USERNAME", "POSTGRES_WORKER_USER"),
                                   ("SPRING_DATASOURCE_PASSWORD", "POSTGRES_WORKER_PASSWORD"),
                                   ("MINIO_ACCESS_KEY", "MINIO_WORKER_ACCESS_KEY"),
                                   ("MINIO_SECRET_KEY", "MINIO_WORKER_SECRET_KEY")):
                if worker[target] != env[source]:
                    raise SmokeError("Compose must map the scoped worker identity")
            run(compose + ["up", "-d", "--wait", "--wait-timeout", "120", "postgres", "minio"], "dependencies-up")
            def sql(statement, label):
                return run(compose + ["exec", "-T", "postgres", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                                      "-U", "vod_app", "-d", env["POSTGRES_DB"], "-c", statement], label).strip()

            if args.before_p24a:
                # No runtime roles, historical callback or application process until the V36 fence is installed.
                run(compose + ["run", "--rm", "-e", "FLYWAY_LOCATIONS=filesystem:/flyway/sql",
                               "flyway", "-target=35", "migrate"], "history-before-p24a")
                seed = runpy.run_path(str(ROOT / "deploy/tests/catalog-revisions-migration-smoke.py"))["SEED"]
                sql(seed.replace("SET LOCAL ROLE fixture_backend", "SET LOCAL ROLE vod_owner"), "seed-before-p24a")
                run(compose + ["run", "--rm", "--no-deps", "flyway", "-target=36", "migrate"], "migrate-to-36")
                if sql("""SELECT NOT EXISTS (SELECT FROM flyway_schema_history WHERE version IN ('18','28'))
                         AND (SELECT count(*)=2 FROM released_episode_assets)
                         AND (SELECT count(*)=2 FROM pg_trigger WHERE tgname IN ('asset_transition','job_transition'))
                         AND to_regprocedure('public.record_first_playable()') IS NULL
                         AND NOT has_table_privilege('s5w6_worker','video_assets','UPDATE')
                         AND NOT has_database_privilege('vod_owner',current_database(),'TEMP')""",
                       "verify-intermediate") != "t":
                    raise SmokeError("Unexpected intermediate history or worker grants")
            else:
                run(compose + ["run", "--rm", "flyway"], "migrate-schema")
            run(compose + ["run", "--rm", "--no-deps", "minio-init"], "provision-storage")
            test_env = dict(env)
            test_env.update({name: value for name, value in worker.items()
                             if name.startswith(("SPRING_DATASOURCE_", "MINIO_", "WORKER_JDBC_"))})
            test_env["SPRING_DATASOURCE_URL"] = (
                f"jdbc:postgresql://127.0.0.1:{local_port('postgres', 5432)}/{env['POSTGRES_DB']}")
            test_env["MINIO_ENDPOINT"] = "http://127.0.0.1:" + local_port("minio", 9000)
            test_env["WORKER_TEST_POSTGRES_USER"] = env["POSTGRES_WORKER_USER"]
            test_env["WORKER_DEPENDENCY_SMOKE"] = "true"
            test_env["WORKER_TEST_HISTORY"] = "V36" if args.before_p24a else "current"

            reports = [ROOT / "worker" / module / "target/surefire-reports" / f"TEST-{suite}.xml"
                       for module, suite in SUITES.items()]
            for report in reports:
                report.unlink(missing_ok=True)
            maven = [mvn, "-f", "worker/pom.xml", "-B", "-ntp", "-pl", "storage,status", "-am",
                     "-Dtest=" + ",".join(SUITES.values()), "-Dsurefire.failIfNoSpecifiedTests=false", "test"]
            if args.maven_repository:
                maven.insert(5, "-Dmaven.repo.local=" + args.maven_repository)
            run(maven, "worker-boundary-tests", timeout=600, child_env=test_env)
            require_reports(reports)
            if args.before_p24a:
                if sql("""SELECT NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='episodes'::regclass
                                          AND attname='first_playable_at')""", "jdbc-ready-no-marker") != "t":
                    raise SmokeError("Markers installed before worker tests finished")
                run(compose + ["run", "--rm", "--no-deps", "flyway", "-target=37", "migrate"], "install-markers")
                if sql("""SELECT (SELECT count(*)=2 AND count(DISTINCT first_playable_at)=1
                                  AND bool_and(first_playable_kind='LEGACY') FROM episodes
                                  WHERE first_playable_at IS NOT NULL)
                          AND (SELECT count(*)=2 AND bool_and(t.first_playable_source='LEGACY'
                                  AND t.first_playable_at=e.first_playable_at)
                               FROM titles t JOIN episodes e ON e.title_id=t.id WHERE t.first_playable_at IS NOT NULL)
                          AND NOT EXISTS (SELECT FROM episodes e LEFT JOIN released_episode_assets r ON r.episode_id=e.id
                                          WHERE e.first_playable_at IS NOT NULL AND r.asset_id IS NULL)
                          AND (SELECT count(*)=35 AND bool_and(success) FROM flyway_schema_history
                               WHERE version IS NOT NULL)""", "verify-legacy-markers") != "t":
                    raise SmokeError("Unexpected LEGACY observation")
                print("PASS S5-first lab, V36 JDBC READY without marker, V37 single LEGACY observation", flush=True)
        except BaseException:
            try:
                run(compose + ["down", "--volumes", "--remove-orphans"], "cleanup")
            except Exception:
                print("Worker dependency smoke cleanup also failed", file=sys.stderr, flush=True)
            raise
        else:
            run(compose + ["down", "--volumes", "--remove-orphans"], "cleanup")
    print("PASS worker PostgreSQL and Silo boundary tests executed; disposable project removed", flush=True)


if __name__ == "__main__":
    try:
        main()
    except SmokeError as error:
        raise SystemExit("FAIL worker dependency smoke: " + str(error))
    except Exception as error:
        raise SystemExit("FAIL worker dependency smoke: " + type(error).__name__ + " (details withheld)")
