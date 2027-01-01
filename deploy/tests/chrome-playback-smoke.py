#!/usr/bin/env python3
"""Run Chrome against an isolated, real upload/worker/HLS stack."""
import argparse
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

from chrome_process_tree import run_browser_tree
from proxy_network import disposable_proxy_environment, start_with_proxy_retry

ROOT = Path(__file__).resolve().parents[2]
COMPOSE = ROOT / "deploy/docker-compose.yml"
SERVICES = ("backend", "frontend", "worker")
PREFIX = "vod-auth-audit-chrome-"
READY_TIMEOUT_SECONDS = 360
PROFILE_CLEANUP_TIMEOUT_SECONDS = 10
WINDOWS_TRANSIENT_FILE_ERRORS = {5, 32, 33, 145}


class SmokeFailure(RuntimeError):
    """A failure with a fixed label safe for CI."""


def command(args, label, *, env=None, timeout=120, check=True, binary=False):
    try:
        result = subprocess.run(args, cwd=ROOT, env=env, timeout=timeout, capture_output=True)
    except (OSError, subprocess.TimeoutExpired):
        raise SmokeFailure(f"{label} could not finish") from None
    if check and result.returncode:
        raise SmokeFailure(f"{label} failed (exit {result.returncode})")
    if not binary:
        result.stdout = result.stdout.decode("utf-8", "replace")
        result.stderr = result.stderr.decode("utf-8", "replace")
    return result


def environment(port):
    compose_keys = set(re.findall(r"\$\{([A-Z0-9_]+)", COMPOSE.read_text(encoding="utf-8")))
    env = {key: value for key, value in os.environ.items()
           if key not in compose_keys and not key.startswith(("COMPOSE_", "VOD_CHROME_", "DEBUG", "PWDEBUG"))}
    env.update(disposable_proxy_environment())
    env.update({
        "NGINX_HTTP_PORT": f"127.0.0.1:{port}",
        "CORS_ALLOWED_ORIGINS": f"http://127.0.0.1:{port}",
        "AUTH_COOKIE_SECURE": "true",
        "JWT_ACCESS_TOKEN_TTL_MINUTES": "1",
        "MAX_UPLOAD_SIZE_MB": "32",
        "WORKER_FFPROBE_TIMEOUT_SECONDS": "15",
        "WORKER_FFMPEG_TIMEOUT_MIN_SECONDS": "120",
        "WORKER_FFMPEG_TIMEOUT_FACTOR": "8",
    })
    for key in ("JWT_SECRET", "POSTGRES_PASSWORD", "POSTGRES_OWNER_PASSWORD", "POSTGRES_BACKEND_PASSWORD",
                "POSTGRES_WORKER_PASSWORD", "RABBITMQ_PASSWORD", "RABBITMQ_BACKEND_PASSWORD",
                "RABBITMQ_WORKER_PASSWORD"):
        env[key] = secrets.token_urlsafe(48)
    for prefix in ("MINIO", "MINIO_BACKEND", "MINIO_WORKER"):
        env[prefix + "_ACCESS_KEY"] = "audit_" + secrets.token_hex(12)
        env[prefix + "_SECRET_KEY"] = secrets.token_urlsafe(48)
    return env


def project_resources(project):
    label = "label=com.docker.compose.project=" + project
    return [resource for resource, flags in (("container", "-aq"), ("volume", "-q"), ("network", "-q"))
            if command(["docker", resource, "ls", flags, "--filter", label],
                       "inspect project resources").stdout.strip()]


def clip_containers(project):
    label = "label=vod.chrome-smoke.project=" + project
    return command(["docker", "container", "ls", "-aq", "--filter", label],
                   "inspect owned clip container").stdout.split()


def create_clip(project, image, seconds=120):
    args = ["docker", "run", "--rm", "--name", f"{project}-clip", "--label", f"vod.chrome-smoke.project={project}",
            "--network", "none", "--entrypoint", "ffmpeg", image,
            "-nostdin", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=24:duration={seconds}",
            "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={seconds}",
            "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"]
    return command(args, "generate H.264/AAC fixture", binary=True).stdout


def wait_for_ready(stack, asset):
    started = time.monotonic()
    deadline = started + READY_TIMEOUT_SECONDS
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            status = stack.sql(f"SELECT status FROM video_assets WHERE id = '{asset}';", timeout=remaining)
        except subprocess.TimeoutExpired:
            break
        if status == "READY":
            print(f"READY wait seconds: {time.monotonic() - started:.2f}", flush=True)
            return
        if status == "FAILED":
            # Use the fixed operator code, never an arbitrary diagnostic from a stored job.
            known = {"INSUFFICIENT_DISK", "STORAGE_ERROR", "WORKER_INTERRUPTED", "PROBE_FAILED", "ENCODE_FAILED",
                     "PROBE_TIMEOUT", "ENCODE_TIMEOUT", "UNSUPPORTED_MEDIA", "MEDIA_LIMIT_EXCEEDED"}
            reason = stack.sql(f"SELECT failure_reason FROM video_assets WHERE id='{asset}'")
            code = reason if reason in known else "INTERNAL_ERROR"
            raise SmokeFailure(f"worker marked the uploaded asset FAILED ({code})")
        time.sleep(max(0, min(1, deadline - time.monotonic())))
    raise SmokeFailure(f"uploaded asset did not reach READY in {READY_TIMEOUT_SECONDS} seconds")


def seed_legacy_series(compose, env, group, series, episodes):
    """Only an upgrade can supply a public, unplayable successor under ADR-019."""
    migration = command(compose + ["run", "--rm", "-e", "FLYWAY_TARGET=25", "flyway"],
                        "prepare V25", env=env, check=False, timeout=240)
    if migration.returncode:
        return migration
    first, second, third = episodes
    sql = f"""
        BEGIN;
        DO $$ BEGIN
          IF (SELECT max(version::int) FROM flyway_schema_history WHERE success) IS DISTINCT FROM 25
              OR EXISTS (SELECT FROM titles) THEN RAISE EXCEPTION 'expected empty V25'; END IF;
        END $$;
        INSERT INTO franchises(id,name,slug,status,created_at,updated_at)
        VALUES ('{group}','Đường về','duong-ve','PUBLISHED',now(),now());
        INSERT INTO titles(id,title,slug,description,status,content_type,created_at,updated_at,
                           franchise_id,franchise_order,expected_episode_count,release_year)
        VALUES ('{series}','Chuyến tàu mùa hạ','chuyen-tau','Theo chuyến tàu xuyên Việt qua những miền ký ức mùa hạ.',
                'PUBLISHED','TV_SEASON',now(),now(),'{group}',1,6,2024);
        INSERT INTO episodes(id,title_id,ordinal,display_label,name,status,created_at,updated_at)
        VALUES ('{first}','{series}',1,'1','Khởi hành','DRAFT',now(),now()),
               ('{second}','{series}',2,'2','Qua đèo','DRAFT',now(),now()),
               ('{third}','{series}',3,'3','Bến cuối','PUBLISHED',now(),now());
        COMMIT;
    """
    command(compose + ["exec", "-T", "postgres", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                       "-U", "vod_app", "-d", "vod_platform", "-c", sql], "seed V25 series", env=env)
    return migration


def seed(project, base_url, env, worker_image, group, series, episodes):
    worker = runpy.run_path(str(ROOT / "deploy/tests/worker-stack-smoke.py"))
    stack = worker["Stack"](project, base_url)
    clip = create_clip(project, worker_image)
    helper_env = {key: value for key, value in env.items() if key.lower() != "no_proxy"}
    helper_env["no_proxy"] = "*"
    command([sys.executable, str(ROOT / "deploy/tests/newman-catalog-admin.py"),
             "--project", project, "--base-url", base_url], "register and grant fixture administrator", env=helper_env)
    login = json.dumps({"email": env["NEWMAN_ADMIN_EMAIL"], "password": env["NEWMAN_ADMIN_PASSWORD"]}).encode()

    def login_admin():
        status, auth = stack.request("/api/v1/auth/login", body=login, content_type="application/json")
        if status != 200:
            raise SmokeFailure("fixture administrator login rejected")
        return auth["accessToken"]

    token = login_admin()

    def read_admin(path):
        code, response = stack.request("/api/v1/admin/" + path, token)
        if code != 200:
            raise SmokeFailure(f"GET {path} rejected (HTTP {code})")
        return response

    def write(path, payload, method="POST"):
        code, response = stack.request("/api/v1/admin/" + path, token, json.dumps(payload).encode(),
                                       "application/json", method=method)
        if code != (201 if method == "POST" else 200):
            raise SmokeFailure(f"{method} {path} rejected (HTTP {code})")
        return response

    def gate(paused):
        status, queue = stack.request("/api/v1/admin/encoding-queue", token)
        if status != 200 or queue["paused"] == paused:
            raise SmokeFailure(f"unexpected initial queue gate (HTTP {status})")
        status, _ = stack.request("/api/v1/admin/encoding-queue", token,
                                  json.dumps({"paused": paused, "revision": queue["revision"]}).encode(),
                                  "application/json", method="PUT")
        if status != 200:
            raise SmokeFailure(f"queue control rejected (HTTP {status})")

    def retry_after_storage_fault(episode, asset):
        nonlocal token
        path = f"/api/v1/admin/encoding-queue?view=HISTORY&episodeId={episode}"
        status, queue = stack.request(path, token)
        if status != 200 or not queue["paused"] or queue["counts"] != {"QUEUED": 1}:
            raise SmokeFailure("paused queue did not retain the accepted upload")
        before = stack.sql(f"SELECT md5(raw_bucket || '/' || raw_object_key) FROM video_assets WHERE id='{asset}'")
        # Stack.container verifies the disposable Compose owner. Only interrupt its Silo, after durable ingress.
        command(["docker", "stop", stack.minio], "interrupt fixture storage")
        try:
            gate(False)
            deadline = time.monotonic() + 90
            while stack.sql(f"SELECT status FROM video_assets WHERE id='{asset}'") != "FAILED":
                if time.monotonic() > deadline:
                    raise SmokeFailure("storage interruption did not settle to FAILED")
                time.sleep(1)
        finally:
            command(["docker", "start", stack.minio], "restore fixture storage")
        deadline = time.monotonic() + 60
        while command(["docker", "inspect", "--format", "{{.State.Health.Status}}", stack.minio],
                      "fixture storage health").stdout.strip() != "healthy":
            if time.monotonic() > deadline:
                raise SmokeFailure("fixture storage failed to recover")
            time.sleep(1)
        # A stopped Compose service also disappears from DNS. Allow the JVM negative cache to expire.
        time.sleep(15)
        token = login_admin()
        status, queue = stack.request(path, token)
        item = queue["items"][0] if status == 200 else {}
        if (item.get("id") != str(asset) or item["failureCode"] != "STORAGE_ERROR"
                or not item["retryEligible"] or item["attempt"] != 1 or item["draftRequired"]):
            raise SmokeFailure("wrong failed attempt or retry projection")
        status, response = stack.request(f"/api/v1/admin/video-assets/{asset}/retry", token, method="POST")
        if status != 202 or response.get("videoAssetId") != str(asset) or response["status"] != "QUEUED":
            raise SmokeFailure(f"manual retry rejected (HTTP {status})")
        wait_for_ready(stack, asset)
        proof = stack.sql(f"""
            SELECT md5(raw_bucket || '/' || raw_object_key), string_agg(j.status, ',' ORDER BY j.attempt)
            FROM video_assets a JOIN encoding_jobs j ON j.video_asset_id=a.id
            WHERE a.id='{asset}' GROUP BY a.id;
        """)
        if proof != before + "|FAILED,READY":
            raise SmokeFailure("manual retry changed RAW or created unexpected attempts")
        print("PASS paused upload, storage failure, manual retry, same asset and RAW, attempts FAILED/READY", flush=True)

    def prepare(episode, media, retry=False):
        nonlocal token
        content_type, body = worker["multipart"]("file", "chrome-fixture.mp4", "video/mp4", media)
        stack.wait_for_upload_admission()
        if retry:
            gate(True)
        status, accepted = stack.request(f"/api/v1/admin/episodes/{episode}/video", token,
                                         body, content_type, timeout=120)
        if status != 202:
            raise SmokeFailure(f"fixture upload rejected (HTTP {status})")
        asset = uuid.UUID(accepted["videoAssetId"])
        if retry:
            retry_after_storage_fault(episode, asset)
        else:
            wait_for_ready(stack, asset)
        # Encoding can outlive this scenario's deliberately short token lifetime.
        token = login_admin()
        worker["review_clip"](stack, token, episode, asset)
        return asset

    def publish_movie(payload, media):
        created = write("titles", payload)
        title = uuid.UUID(created["id"])
        episode = uuid.UUID(created["episode"]["id"])
        asset = prepare(episode, media, retry=payload["slug"] == "chrome-playback-smoke")
        publish = dict(payload, status="PUBLISHED", expectedVersion=created["version"])
        if "franchise" in created:
            publish["expectedFranchiseOrders"] = [group_condition(created["franchise"]["orderVersion"])]
        write(f"titles/{title}", publish, "PUT")
        return title, episode, asset

    def group_condition(version):
        return {"franchiseId": str(group), "expectedVersion": version}

    genre = write("genres", {"name": "Smoke"})
    movie = {"title": "Chrome playback smoke", "slug": "chrome-playback-smoke",
             "description": "Generated browser smoke fixture.", "releaseYear": 2024,
             "contentType": "MOVIE", "maturityRating": "T13", "genreIds": [genre["id"]], "people": [], "status": "DRAFT"}
    movie_id, episode_id, asset = publish_movie(movie, clip)
    short = create_clip(project, worker_image, seconds=18)
    order = read_admin(f"franchises/{group}")["orderVersion"]
    publish_movie(dict(movie, expectedFranchiseOrders=[group_condition(order)],
                       title="Sân ga cũ", slug="san-ga", franchiseId=str(group), franchiseOrder=2,
                       franchiseRole="SIDE_STORY", releaseYear=2020), short)

    # Editing a pre-upgrade public title keeps its visibility and its blocked successor.
    current = read_admin(f"titles/{series}")
    condition = group_condition(current["franchise"]["orderVersion"])
    write(f"titles/{series}", dict(movie, expectedFranchiseOrders=[condition], expectedVersion=current["version"],
                                   title="Chuyến tàu mùa hạ", slug="chuyen-tau",
                                   description="Hành trình xuyên Việt.", contentType="TV_SEASON",
                                   expectedEpisodeCount=6, franchiseId=str(group), franchiseOrder=1,
                                   status="PUBLISHED"), "PUT")

    # A grandfathered sibling must neither authorize a fresh release nor block a reviewed one.
    version = read_admin(f"episodes/{episodes[0]}")["version"]
    attempted = {"name": "Khởi hành", "status": "PUBLISHED", "expectedVersion": version}
    code, error = stack.request(f"/api/v1/admin/episodes/{episodes[0]}", token, json.dumps(attempted).encode(),
                                "application/json", method="PUT")
    if code != 409 or error.get("code") != "VIETSUB_REQUIRED":
        raise SmokeFailure(f"expected VIETSUB_REQUIRED for unreviewed episode (HTTP {code})")

    # Keep the browser's publication test on a new season with a reviewed episode.
    draft = write("titles", dict(movie, title="Mùa mới", slug="mua-moi", contentType="TV_SEASON",
                                 expectedEpisodeCount=6))["id"]
    order = read_admin(f"titles/{draft}/episodes")["orderVersion"]
    opening = write(f"titles/{draft}/episodes", {"name": "Mở đầu", "status": "DRAFT",
                                                 "expectedOrderVersion": order})["id"]
    for item, name in zip([opening, *episodes[:2]], ["Mở đầu", "Khởi hành", "Qua đèo"], strict=True):
        version = read_admin(f"episodes/{item}")["version"]
        prepare(item, short)
        write(f"episodes/{item}", {"name": name, "status": "PUBLISHED", "expectedVersion": version,
                                   "synopsis": "Một chuyến đi xuyên Việt."}, "PUT")
    return movie_id, episode_id, asset, draft


def remove_browser_output(output):
    # Windows can briefly retain file handles after the job's last process terminates.
    deadline = time.monotonic() + PROFILE_CLEANUP_TIMEOUT_SECONDS
    while True:
        try:
            shutil.rmtree(output)
            return
        except OSError as error:
            if os.name != "nt" or getattr(error, "winerror", None) not in WINDOWS_TRANSIENT_FILE_ERRORS:
                raise
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise
            time.sleep(min(0.2, remaining))


def run_browser(project, base_url, env, group, series, episodes):
    stage = "prepare fixture"
    try:
        movie, episode, asset, draft = seed(project, base_url, env, f"{project}-worker", group, series, episodes)
        browser_env = os.environ.copy()
        for key in ("DEBUG", "PWDEBUG", "NODE_DEBUG"):
            browser_env.pop(key, None)
        browser_env.update({
            "VOD_CHROME_BASE_URL": base_url, "VOD_CHROME_MOVIE_ID": str(movie), "VOD_CHROME_EPISODE_ID": str(episode),
            "VOD_CHROME_ASSET_ID": str(asset),
            "VOD_CHROME_PLAYER_MODE": env["VOD_CHROME_PLAYER_MODE"],
            "VOD_CHROME_DRAFT": draft, "VOD_CHROME_SERIES": str(series), "VOD_CHROME_GROUP": str(group),
            "VOD_CHROME_FIRST": str(episodes[0]), "VOD_CHROME_SECOND": str(episodes[1]),
            "VOD_CHROME_THIRD": str(episodes[2]),
            "VOD_CHROME_EMAIL": env["NEWMAN_ADMIN_EMAIL"], "VOD_CHROME_PASSWORD": env["NEWMAN_ADMIN_PASSWORD"],
        })
        stage = "Chrome playback scenario"
        node = shutil.which("node")
        if node is None:
            raise SmokeFailure("Node.js is required for the Chrome playback scenario")
        output = tempfile.mkdtemp(prefix=project + "-")
        try:
            browser_env.update({
                "TMP": output, "TEMP": output, "TMPDIR": output,
                "VOD_CHROME_OUTPUT": str(Path(output) / "results"),
            })
            cli = ROOT / "frontend/node_modules/@playwright/test/cli.js"
            result = run_browser_tree([node, str(cli), "test", "--config", "playwright.chrome.config.ts"],
                                      cwd=ROOT / "frontend", env=browser_env, timeout=500,
                                      after_stop=lambda: remove_browser_output(output))
        finally:
            if not Path(output).exists():
                print(f"Browser temp cleanup verified for {project}", flush=True)
        for line in result.stdout.splitlines():
            if line.startswith("CHROME_SMOKE "):
                print(line, flush=True)
        if result.returncode:
            raise SmokeFailure("Chrome scenario failed (see allowlisted checkpoints)")
    except SmokeFailure:
        raise
    except Exception:
        raise SmokeFailure(f"{stage} failed (details withheld)") from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default=PREFIX + "local", help="Label prefix, extended with a per-run nonce")
    parser.add_argument("--custom", action="store_true", help="Build and exercise the custom player controls")
    args = parser.parse_args()
    if not re.fullmatch(PREFIX + r"[a-z0-9][a-z0-9-]{0,35}", args.project):
        raise SmokeFailure("use a fresh vod-auth-audit-chrome-* project")
    project = args.project + "-" + secrets.token_hex(8)
    if project_resources(project) or clip_containers(project):
        raise SmokeFailure("project already owns resources")
    images = [f"{project}-{service}:latest" for service in SERVICES]
    for image in images:
        if command(["docker", "image", "inspect", image], "inspect image", check=False).returncode == 0:
            raise SmokeFailure("project image tag already exists")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = environment(port)
    env["VOD_CHROME_PLAYER_MODE"] = "custom" if args.custom else "native"
    env["NEWMAN_ADMIN_EMAIL"] = f"{project}@example.test"
    env["NEWMAN_ADMIN_PASSWORD"] = "Browser-" + secrets.token_urlsafe(24)
    compose = ["docker", "compose", "--env-file", os.devnull, "-p", project, "-f", str(COMPOSE)]

    def down():
        return command(compose + ["down", "--volumes", "--remove-orphans"], "remove Compose project", env=env)

    group, series = uuid.uuid4(), uuid.uuid4()
    episodes = [uuid.uuid4() for _ in range(3)]

    def start():
        migration = seed_legacy_series(compose, env, group, series, episodes)
        if migration.returncode:
            return migration
        return command(compose + ["up", "-d", "--no-build", "--wait", "--wait-timeout", "180"],
                       "start Compose project", env=env, timeout=230, check=False)

    def remove_image(image):
        if command(["docker", "image", "inspect", image], "inspect image", check=False).returncode == 0:
            command(["docker", "image", "rm", image], "remove project image")

    def verify_cleanup():
        if project_resources(project) or clip_containers(project):
            raise SmokeFailure("disposable project cleanup left resources")
        print(f"Cleanup verified for {project}: zero Compose resources or clip containers", flush=True)

    def remove_clip():
        clips = clip_containers(project)
        if clips:
            command(["docker", "container", "rm", "-f", *clips], "remove owned clip container", check=False)
            if clip_containers(project):
                raise SmokeFailure("owned clip container still present")

    first_failure = None
    try:
        # This standalone driver uses the shared Stack transport only for its disposable loopback edge.
        urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
        print(f"Building disposable project {project}", flush=True)
        build_args = ["--build-arg", "VITE_PLAYER_CONTROLS=custom"] if args.custom else []
        command(compose + ["build", *build_args, *SERVICES], "build Compose images", env=env, timeout=1200)
        result = start_with_proxy_retry(start, down, env)
        if result.returncode:
            raise SmokeFailure("Compose project did not become healthy")
        run_browser(project, f"http://127.0.0.1:{port}", env, group, series, episodes)
    except BaseException as failure:
        first_failure = failure
    finally:
        steps = [("clip container cleanup", remove_clip), ("Compose teardown", down)]
        steps.extend(("project image cleanup", lambda image=image: remove_image(image)) for image in images)
        steps.append(("project resource verification", verify_cleanup))
        for label, cleanup in steps:
            try:
                cleanup()
            except BaseException as failure:
                print(f"FAIL: {label}", file=sys.stderr, flush=True)
                if first_failure is None:
                    first_failure = failure
    if first_failure is not None:
        raise first_failure


def cancelled(_signum, _frame):
    raise SmokeFailure("Chrome smoke cancelled")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, cancelled)
    signal.signal(signal.SIGINT, cancelled)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, cancelled)
    try:
        main()
    except SmokeFailure as failure:
        print(f"FAIL: {failure}", file=sys.stderr)
        sys.exit(1)
