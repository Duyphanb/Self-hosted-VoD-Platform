#!/usr/bin/env python3
"""Issue 5.8: the hardened worker in a running, disposable Compose stack.

Run it after `docker compose up --wait` on a dedicated project whose edge listens on loopback. It signs in
as an existing administrator whose address and password come from NEWMAN_ADMIN_EMAIL and
NEWMAN_ADMIN_PASSWORD; neither is printed.

1. Runtime configuration: the worker container runs as a non-root user, with a read-only root filesystem,
   every capability dropped, no-new-privileges, a positive pids limit and a 30 s stop timeout.
   A disk-backed volume on /tmp holds WORKER_TEMP_DIR and java.io.tmpdir. The optional D8 volume must be
   a separate tmpfs. Writes to image paths fail, and writes to both temp paths succeed.
2. End to end: a 4 s H.264/AAC clip, generated with the worker image's own ffmpeg, is uploaded through
   Nginx. The worker claims, probes, encodes and uploads it, and the asset/job pair becomes READY with the
   attempt's master key. The master playlist and at least one segment exist under the attempt prefix, the
   movie reports videoStatus READY, and no job directory remains in WORKER_TEMP_DIR.
3. Thread budget: the container's peak task count (cgroup pids.peak, which counts threads) during the job
   stays below its pids limit, and both numbers are printed.
4. Authenticated HLS through Nginx: DRAFT is hidden; after publishing, playback selects this asset,
   playlist/segment bytes have the frozen types, no-store and length, Range is ignored, a missing
   segment is 404 with the backend's unchanged GetObject-only storage policy, and query-only JWT is 401.

Output names the checks and safe identifiers only, never tokens, passwords or response bodies.
"""
from auth_cookies import auth_headers, capture_auth_cookie
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

LOCAL_STACK_PROJECT = "vod-platform"
CLIP_SECONDS = 4
NO_NEW_PRIVILEGES = {"no-new-privileges", "no-new-privileges:true"}


class SmokeError(AssertionError):
    pass


def check(condition, message):
    if not condition:
        raise SmokeError(message)


def hardening_failures(inspected, image_user):
    """Compose hardening problems in one `docker inspect` object; an empty list means it is hardened."""
    config, host = inspected.get("Config") or {}, inspected.get("HostConfig") or {}
    failures = []
    user = (config.get("User") or image_user or "").split(":", 1)[0]
    if user in ("", "0", "root"):
        failures.append("the container user is root")
    if host.get("ReadonlyRootfs") is not True:
        failures.append("the root filesystem is writable")
    if [cap.upper() for cap in host.get("CapDrop") or []] != ["ALL"]:
        failures.append("not every capability is dropped")
    if host.get("CapAdd"):
        failures.append("capabilities are added back")
    if not NO_NEW_PRIVILEGES & set(host.get("SecurityOpt") or []):
        failures.append("no-new-privileges is not set")
    if host.get("Privileged"):
        failures.append("the container is privileged")
    if not isinstance(host.get("PidsLimit"), int) or host["PidsLimit"] <= 0:
        failures.append("no positive pids limit")
    if config.get("StopTimeout") != 30:
        failures.append("the stop timeout is not 30 s")
    if host.get("Tmpfs") or any(mount.get("Type") == "tmpfs" for mount in inspected.get("Mounts") or []):
        failures.append("a tmpfs mount exists")
    temp = [mount for mount in inspected.get("Mounts") or [] if mount.get("Destination") == "/tmp"]
    if len(temp) != 1 or temp[0].get("Type") != "volume" or temp[0].get("RW") is not True:
        failures.append("/tmp is not one writable named volume")
    writable = {mount.get("Destination") for mount in inspected.get("Mounts") or [] if mount.get("RW")}
    environment = dict(item.split("=", 1) for item in config.get("Env") or [] if "=" in item)
    allowed = {"/tmp"}
    exchange = environment.get("MEDIA_SANDBOX_DIR")
    if exchange:
        project = (config.get("Labels") or {}).get("com.docker.compose.project")
        matches = [m for m in inspected.get("Mounts") or [] if m.get("Destination") == exchange]
        if (project and len(matches) == 1 and matches[0].get("Name") == project + "_media_sandbox"
                and matches[0].get("Type") == "volume" and matches[0].get("RW") and exchange != "/tmp"):
            allowed.add(exchange)
        else:
            failures.append("sandbox exchange is not the project's writable named volume")
    if writable - allowed:
        failures.append("writable mounts other than /tmp: " + ", ".join(sorted(writable - allowed)))
    temp_dir = environment.get("WORKER_TEMP_DIR", "")
    if not temp_dir.startswith("/tmp/") or temp_dir.rstrip("/") == "/tmp" or ".." in temp_dir.split("/"):
        failures.append("WORKER_TEMP_DIR is not below the /tmp volume")
    return failures


def multipart(field, filename, content_type, content):
    boundary = "vod-worker-smoke-" + uuid.uuid4().hex
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {content_type}\r\n\r\n").encode("ascii")
    return "multipart/form-data; boundary=" + boundary, head + content + f"\r\n--{boundary}--\r\n".encode("ascii")


def parse_job_row(row):
    """`asset|job|attempt|master key|failure` from the polling query, or None before the pair exists."""
    if not row:
        return None
    parts = row.split("|")
    check(len(parts) == 5, "Unexpected job row shape")
    return {"asset": parts[0], "job": parts[1], "attempt": int(parts[2]), "master": parts[3], "failure": parts[4]}


class Stack:
    def __init__(self, project, base_url):
        self.project, self.base_url = project, base_url.rstrip("/")
        self.worker = self.container("worker")
        self.postgres = self.container("postgres")
        self.minio = self.container("minio")

    @staticmethod
    def run(arguments, label, input_text=None, timeout=120):
        result = subprocess.run(arguments, input=input_text, text=True, encoding="utf-8", capture_output=True,
                                timeout=timeout)
        check(result.returncode == 0, label + " failed (details withheld)")
        return result.stdout

    def container(self, service):
        name = f"{self.project}-{service}-1"
        label = self.run(["docker", "inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}',
                          name], "inspect " + service).strip()
        check(label == self.project, service + " container is not in the disposable project")
        return name

    def exec(self, container, script, label, *arguments):
        return self.run(["docker", "exec", "-i", container, "sh", "-c", script, "sh", *arguments], label)

    def sql(self, statement, *, timeout=120):
        return self.run(["docker", "exec", "-i", self.postgres, "sh", "-c",
                         'psql -X -q -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                        "SQL", input_text=statement, timeout=timeout).strip()

    def wait_for_upload_admission(self):
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if self.sql("SELECT count(*) FROM disk_ledger_holders WHERE role='BACKEND';") == "1":
                return
            time.sleep(1)
        raise RuntimeError("Backend did not register for disk admission")

    def request(self, path, token=None, body=None, content_type=None, timeout=60, *, method=None):
        status, _, content = self.raw_request(path, token, body, content_type, timeout, method=method)
        return status, json.loads(content) if content else None

    def raw_request(self, path, token=None, body=None, content_type=None, timeout=60, extra_headers=None, *, method=None):
        headers = {"Authorization": "Bearer " + token} if token else {}
        headers.update(extra_headers or {})
        auth_headers(self.base_url, path, headers)
        if content_type:
            headers["Content-Type"] = content_type
        req = urllib.request.Request(self.base_url + path, data=body, headers=headers,
                                     method=method or ("POST" if body is not None else "GET"))
        try:
            response = urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as error:
            response = error
        except (urllib.error.URLError, TimeoutError):
            raise SmokeError("HTTP request failed (details withheld)") from None
        with response:
            content = response.read()
            if path.startswith("/api/v1/auth/"):
                capture_auth_cookie(response, json.loads(content) if content else None, path)
            return response.status, response.headers, content


def review_clip(stack, token, episode, asset):
    """Synthetic tone + test pattern only. Bind the test review to this upload, including its actual run."""
    base = f"/api/v1/admin/video-assets/{uuid.UUID(str(asset))}"
    status, preview = stack.request(base + "/preview", token)
    check(status == 200 and preview["episodeId"] == str(episode) and not preview["tracks"],
          "Wrong preview fixture")
    manifest = f"/hls/admin/video-assets/{asset}/master.m3u8"
    check(preview["hlsManifestUrl"] == manifest, "Unexpected preview path")
    status, _, playlist = stack.raw_request(manifest, token)
    check(status == 200 and playlist.startswith(b"#EXTM3U"), "Missing preview playlist")

    def binding():
        status, data = stack.request(base + "/subtitles", token)
        check(status == 200 and data.pop("videoAssetId") == str(asset)
              and data["attempt"] == preview["attempt"] and data["episodeId"] == str(episode),
              "Fixture changed during review")
        result = {key: data[key] for key in ("titleId", "episodeId", "ordinal", "attempt", "setRevision", "reviewRevision")}
        return dict(result, expectedActivationGeneration=data["activationGeneration"])

    metadata = dict(binding(), language="vi", label="Việt", default=True, forced=False,
                    sourceFormat="VTT", rightsNote="Generated test pattern and tone")
    cue = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n[Âm thử]\n"
    body = ('--vodfixture\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n'
            + json.dumps(metadata) + '\r\n--vodfixture\r\nContent-Disposition: form-data; name="file"; '
            'filename="vi.vtt"\r\n\r\n' + cue + '\r\n--vodfixture--\r\n')
    status, track = stack.request(base + "/subtitles", token, body.encode(), "multipart/form-data; boundary=vodfixture")
    check(status == 201, f"Fixture cue rejected ({status})")
    current = binding()
    status, _, content = stack.raw_request(base + f"/subtitles/preview/{current['setRevision']}/{track['id']}", token)
    check(status == 200 and "[Âm thử]".encode() in content, "Draft cue missing")
    decision = dict(current, decision="APPROVE", mode="SIDECAR", rightsReference="Generated test pattern",
                    cutIdentity=str(asset), qaScope="Synthetic tone only", sourceMethods=["HUMAN"],
                    flagDispositions=[], hardsubConfirmed=False,
                    samples=[dict(startMs=ms, endMs=ms+1, disposition="Synthetic tone verified")
                             for ms in (0, preview["durationSeconds"] * 500, preview["durationSeconds"] * 800)],
                    checks=[dict(point=point, sampleIndex=i) for i, point in enumerate(("START", "MIDDLE", "END"))]
                           + [dict(point=point, notApplicableReason="No credits in generated clip")
                              for point in ("AFTER_OP", "AFTER_ED")])
    status, result = stack.request(base + "/vietsub-review", token, json.dumps(decision).encode(),
                                   "application/json", method="PUT")
    check(status == 200 and result["status"] == "APPROVED", f"Fixture review rejected ({status})")


def activate_clip(stack, token, episode, asset, timeline="NEW"):
    path = f"/api/v1/admin/video-assets/{uuid.UUID(str(asset))}/activation"
    status, plan = stack.request(path + "?timeline=" + timeline, token)
    check(status == 200 and not plan["reasons"], f"Fixture activation blocked ({status})")
    confirmation = plan["confirmation"]
    check(confirmation["target"]["videoAssetId"] == str(asset) and confirmation["episodeId"] == str(episode)
          and confirmation["timeline"] == timeline, "Activation confirmation target mismatch")
    status, result = stack.request(path, token, json.dumps(confirmation).encode(), "application/json")
    check(status == 200 and result["activeVideoAssetId"] == str(asset)
          and result["activationGeneration"] == str(int(confirmation["expectedActivationGeneration"]) + 1),
          f"Fixture activation failed ({status})")
    return result


def publish_fixture(stack, token, title, episode=None):
    base = f"/api/v1/admin/titles/{uuid.UUID(str(title))}"
    scope = "EPISODE" if episode else "TITLE"
    path = base + "/publication?scope=" + scope + (f"&episodeId={episode}" if episode else "")
    status, plan = stack.request(path, token)
    check(status == 200 and plan["titleId"] == str(title) and not plan["reasons"],
          f"Fixture publication blocked ({status})")
    body = dict(scope=scope, expectedStatus="DRAFT", expectedTitleVersion=plan["titleVersion"],
                expectedOrderVersion=plan["orderVersion"], publicationSnapshot=plan["publicationSnapshot"])
    if episode or plan["type"] == "MOVIE":
        item, = plan["episodes"]
        check(item["eligible"] and (not episode or item["episodeId"] == str(episode)), "Publication target mismatch")
        body["episode"] = {key: item[key] for key in (
            "episodeId", "ordinal", "episodeStatus", "episodeVersion", "activeVideoAssetId",
            "activationGeneration", "attempt", "setRevision", "reviewRevision")}
    status, result = stack.request(base + "/publish", token, json.dumps(body).encode(), "application/json")
    check(status == 200 and result["id"] == str(episode or title) and result["status"] == "PUBLISHED",
          f"Fixture publication failed ({status})")
    return result


def encode_fixture(stack, token, episode):
    image = stack.run(["docker", "inspect", "--format", "{{.Image}}", stack.worker], "worker image").strip()
    with tempfile.TemporaryDirectory(prefix="vod-fixture-") as directory:
        os.chmod(directory, 0o777)
        clip = generate_clip(image, os.path.realpath(directory))
    kind, body = multipart("file", "clip.mp4", "video/mp4", clip)
    stack.wait_for_upload_admission()
    status, accepted = stack.request(f"/api/v1/admin/episodes/{episode}/video", token, body, kind)
    check(status == 202, f"Fixture upload rejected ({status})")
    asset = uuid.UUID(accepted["videoAssetId"])
    for _ in range(90):
        state = stack.sql(f"SELECT status FROM video_assets WHERE id='{asset}';")
        check(state != "FAILED", "Fixture encode failed")
        if state == "READY":
            review_clip(stack, token, episode, asset)
            activate_clip(stack, token, episode, asset)
            return asset
        time.sleep(1)
    raise SmokeError("Fixture encode timeout")


def verify_hls(stack, movie, episode, asset, token, version):
    """Probe the real edge and scoped backend storage; never include URLs or bodies in failures."""
    master = f"/hls/video-assets/{asset}/master.m3u8"
    status, headers, body = stack.raw_request(master, token)
    check(status == 404 and json.loads(body).get("code") == "VIDEO_ASSET_NOT_FOUND",
          "DRAFT HLS must be hidden with 404")
    check(headers.get("Cache-Control") == "no-store", "DRAFT HLS cache policy")
    review_clip(stack, token, episode, asset)
    check(stack.raw_request(master, token)[0] == 404, "QA made the candidate visible")
    activate_clip(stack, token, episode, asset)
    check(stack.raw_request(master, token)[0] == 404, "Activation made the draft visible")
    published = publish_fixture(stack, token, movie)
    check(published["version"] == str(int(version) + 1), "Wrong published version")
    status, playback = stack.request(f"/api/v1/episodes/{episode}/playback", token)
    check(status == 200 and playback.get("videoAssetId") == asset and playback.get("hlsManifestUrl") == master,
          "Playback must select the worker's READY asset")
    status, headers, body = stack.raw_request(master, token)
    check(status == 200 and headers.get_content_type() == "application/vnd.apple.mpegurl"
          and headers.get("Cache-Control") == "no-store" and body.startswith(b"#EXTM3U"), "HLS playlist response")
    check(int(headers.get("Content-Length", -1)) == len(body), "HLS playlist length")
    import re
    uris = [line for line in body.decode("utf-8").splitlines() if line and not line.startswith("#")]
    check(uris and re.fullmatch(r"segments/[A-Za-z0-9._-]+\.ts", uris[0]), "HLS relative segment URI")
    segment = master.removesuffix("master.m3u8") + uris[0]
    status, headers, body = stack.raw_request(segment, token)
    check(status == 200 and headers.get_content_type() == "video/mp2t" and headers.get("Cache-Control") == "no-store",
          "HLS segment response")
    check(int(headers.get("Content-Length", -1)) == len(body) and len(body) > 0, "HLS segment length")
    status, headers, ranged = stack.raw_request(segment, token, extra_headers={"Range": "bytes=0-9"})
    check(status == 200 and ranged == body and int(headers.get("Content-Length", -1)) == len(body)
          and headers.get("Content-Range") is None and headers.get("Accept-Ranges") is None
          and headers.get("Cache-Control") == "no-store", "HLS Range is ignored")
    missing = master.removesuffix("master.m3u8") + "segments/seg_99999.ts"
    status, headers, body = stack.raw_request(missing, token)
    check(status == 404 and json.loads(body).get("code") == "VIDEO_ASSET_NOT_FOUND"
          and headers.get("Cache-Control") == "no-store", "HLS missing object under scoped MinIO policy")
    status, headers, body = stack.raw_request(master + "?access_token=" + urllib.parse.quote(token, safe=""))
    check(status == 401 and json.loads(body).get("code") == "UNAUTHORIZED"
          and headers.get("Cache-Control") == "no-store", "HLS query token is refused")
    print("PASS HLS visibility, playback, playlist, segment, length, no-store, ignored Range, missing object and query-token rejection", flush=True)


def verify_runtime(stack):
    inspected = json.loads(stack.run(["docker", "inspect", stack.worker], "inspect worker"))[0]
    image_user = json.loads(stack.run(["docker", "image", "inspect", inspected["Image"]], "inspect image"))[0][
        "Config"].get("User")
    failures = hardening_failures(inspected, image_user)
    check(not failures, "Worker hardening: " + "; ".join(failures))
    uid = stack.exec(stack.worker, "id -u", "worker id").strip()
    check(uid not in ("", "0"), "The worker process runs as root")
    probe = (
        'for path in /opt/worker /usr/local /; do if (: > "$path/.vod-smoke-probe") 2>/dev/null; then '
        'echo "$path"; rm -f "$path/.vod-smoke-probe"; fi; done')
    check(stack.exec(stack.worker, probe, "read-only probe").strip() == "", "An image path accepted a write")
    # The running JVM proves java.io.tmpdir: embedded Tomcat creates its base directory there at startup.
    # (A second JVM started with docker exec would also raise the container's pids.peak measured below.)
    tomcat = stack.exec(stack.worker, 'find /tmp -mindepth 1 -maxdepth 1 -type d -name "tomcat.*" -user "$(id -u)"',
                        "java tmpdir").split()
    check(tomcat, "The worker JVM wrote no Tomcat base directory to the /tmp volume")
    options = stack.exec(stack.worker, 'printf "%s" "${JAVA_TOOL_OPTIONS:-}"', "JVM options")
    check("java.io.tmpdir" not in options, "JAVA_TOOL_OPTIONS moves java.io.tmpdir off the /tmp volume")
    writable = (
        'set -e; [ "$(stat -f -c %T /tmp)" != tmpfs ]; '
        'p="/tmp/.vod-smoke-$$"; : > "$p"; rm "$p"; '
        '[ -d "$WORKER_TEMP_DIR" ] && [ ! -L "$WORKER_TEMP_DIR" ] && [ "$(stat -c %u "$WORKER_TEMP_DIR")" = "$(id -u)" ]; '
        'q="$WORKER_TEMP_DIR/.vod-smoke-$$"; : > "$q"; rm "$q"')
    stack.exec(stack.worker, writable, "temp volume probe")
    stack.exec(stack.worker, 'test -z "${MEDIA_SANDBOX_DIR:-}" || test "$(stat -f -c %T "$MEDIA_SANDBOX_DIR")" = tmpfs',
               "sandbox volume type")
    print(f"PASS worker runs as uid {uid} with a read-only root, no capabilities, no-new-privileges, "
          f"pids limit {inspected['HostConfig']['PidsLimit']} and a disk-backed /tmp volume", flush=True)
    return inspected["Image"], inspected["HostConfig"]["PidsLimit"]


def generate_clip(image, directory):
    user = ["--user", f"{os.getuid()}:{os.getgid()}"] if hasattr(os, "getuid") else []
    Stack.run(["docker", "run", "--rm", "--network", "none", *user,
               "--mount", f"type=bind,source={directory},target=/out", "--entrypoint", "ffmpeg", image,
               "-nostdin", "-hide_banner", "-loglevel", "error",
               "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=25:duration={CLIP_SECONDS}",
               "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={CLIP_SECONDS}",
               "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
               "-shortest", "/out/clip.mp4"], "generate clip")
    clip = Path(directory) / "clip.mp4"
    check(clip.is_file() and clip.stat().st_size > 0, "The generated clip is missing")
    return clip.read_bytes()


def pids_peak(stack):
    raw = stack.exec(stack.worker, "cat /sys/fs/cgroup/pids.peak 2>/dev/null || true", "pids peak").strip()
    return int(raw) if raw.isdigit() else None


def end_to_end(stack, image, pids_limit, timeout):
    email, password = os.environ.get("NEWMAN_ADMIN_EMAIL"), os.environ.get("NEWMAN_ADMIN_PASSWORD")
    check(bool(email and password), "NEWMAN_ADMIN_EMAIL and NEWMAN_ADMIN_PASSWORD are required")
    def admin_token():
        login_body = json.dumps({"email": email, "password": password}).encode()
        status, session = stack.request("/api/v1/auth/login", body=login_body, content_type="application/json")
        check(status == 200 and session and session.get("accessToken"), "Administrator login failed")
        return session["accessToken"]

    token = admin_token()

    suffix = uuid.uuid4().hex[:8]
    status, genre = stack.request("/api/v1/admin/genres", token, json.dumps({"name": f"Smoke {suffix}"}).encode(),
                                  "application/json")
    check(status == 201 and genre and genre.get("id"), "Fixture genre was not created")
    movie_payload = {"title": f"Worker stack smoke {suffix}", "slug": f"worker-stack-smoke-{suffix}",
                     "description": "Issue 5.8 worker stack smoke fixture.", "genreIds": [genre["id"]],
                     "people": [], "status": "DRAFT", "contentType": "MOVIE"}
    status, created = stack.request("/api/v1/admin/titles", token, json.dumps(movie_payload).encode(),
                                    "application/json")
    check(status == 201 and created and created.get("episode"), "Draft title and single episode were not created")
    movie = uuid.UUID(created["id"])
    episode = uuid.UUID(created["episode"]["id"])
    with tempfile.TemporaryDirectory(prefix="vod-worker-smoke-") as directory:
        directory = os.path.realpath(directory)
        os.chmod(directory, 0o777)
        clip = generate_clip(image, directory)
    content_type, body = multipart("file", "clip.mp4", "video/mp4", clip)
    stack.wait_for_upload_admission()
    status, accepted = stack.request(f"/api/v1/admin/episodes/{episode}/video", token, body, content_type, timeout=120)
    check(status == 202 and accepted and accepted.get("status") == "QUEUED", f"Upload was not accepted ({status})")
    asset = str(uuid.UUID(accepted["videoAssetId"]))
    print(f"PASS clip of {len(clip)} bytes accepted through Nginx as asset {asset}", flush=True)

    query = ("SELECT a.status || '|' || j.status || '|' || j.attempt || '|' || coalesce(a.hls_master_object_key, '')"
             " || '|' || coalesce(a.failure_reason, '') FROM video_assets a JOIN encoding_jobs j"
             f" ON j.video_asset_id = a.id WHERE a.id = '{asset}' ORDER BY j.attempt DESC LIMIT 1;")
    deadline, row = time.monotonic() + timeout, None
    while time.monotonic() < deadline:
        row = parse_job_row(stack.sql(query))
        if row and row["asset"] in ("READY", "FAILED"):
            break
        time.sleep(1)
    check(row is not None and row["asset"] in ("READY", "FAILED"), f"The job did not finish within {timeout} s")
    check(row["asset"] == "READY" and row["job"] == "READY",
          f"The job ended {row['asset']}/{row['job']} with code {row['failure'] or 'none'}")
    prefix = f"video-assets/{asset}/attempt-{row['attempt']}/"
    check(row["master"] == prefix + "master.m3u8", "The READY asset stores an unexpected master key")
    print(f"PASS worker encoded the clip to READY under {prefix}", flush=True)

    listing = stack.exec(stack.minio, 'printf \'%s\\n%s\\n\' "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | '
                         'mc alias set smoke http://127.0.0.1:9000 >/dev/null 2>&1 && '
                         'mc ls --recursive "smoke/vod-hls/$1"', "list HLS objects", prefix)
    names = [line.split()[-1] for line in listing.splitlines() if line.strip()]
    check("master.m3u8" in names, "The master playlist is missing from vod-hls")
    segments = [name for name in names if name.startswith("segments/") and name.endswith(".ts")]
    check(segments, "No HLS segment exists in vod-hls")
    print(f"PASS vod-hls holds master.m3u8 and {len(segments)} segment(s) for the attempt", flush=True)

    # Job polling can outlast the access token. Authenticate the independent read phase freshly.
    token = admin_token()
    status, detail = stack.request(f"/api/v1/admin/titles/{movie}", token)
    check(status == 200 and detail["episode"]["videoStatus"] != "READY", "Candidate marked active prematurely")
    status, current = stack.request(f"/api/v1/admin/episodes/{episode}", token)
    check(status == 200 and not current.get("currentReadyAssetId") and current["candidateCount"] == 1
          and current["activationGeneration"] == "0", "Unexpected initial episode inventory")
    leftovers = stack.exec(stack.worker, 'find "$WORKER_TEMP_DIR" -mindepth 1 -maxdepth 1 -name "job-*"',
                           "job directories").strip()
    check(leftovers == "", "A job directory remains in WORKER_TEMP_DIR")
    print("PASS private candidate, no activation, worker removed its job directory", flush=True)

    verify_hls(stack, movie, episode, asset, token, created["version"])

    peak = pids_peak(stack)
    if peak is None:
        print(f"INFO cgroup pids.peak is not available; pids limit {pids_limit} was not measured", flush=True)
    else:
        check(peak < pids_limit, f"Peak task count {peak} reached the pids limit {pids_limit}")
        print(f"PASS peak task count {peak} (threads included) stayed below the pids limit {pids_limit}", flush=True)
    return episode, asset


def write_streaming_fixtures(stack, path, ready_episode, ready_asset):
    """Reserve the fourth ID for the isolated V25 database created by newman-safe.py."""
    episode, title, legacy = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    stack.sql(f"""
        BEGIN;
        INSERT INTO titles (id,title,slug,description,status,content_type,created_at,updated_at)
        VALUES ('{title}','Newman streaming fixture','newman-{title}','Streaming fixture','DRAFT','MOVIE',now(),now());
        INSERT INTO episodes (id,title_id,ordinal,display_label,status,created_at,updated_at)
        VALUES ('{episode}','{title}',1,'1','PUBLISHED',now(),now());
        COMMIT;
    """)
    ids = (ready_episode, ready_asset, episode, legacy)
    path.write_text("".join(f"{value}\n" for value in ids), encoding="ascii", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--project", required=True)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--timeout", type=int, default=300, help="seconds to wait for the job (default 300)")
    parser.add_argument("--streaming-fixtures", type=Path, help="write episode and asset IDs for Sprint 6 Newman")
    args = parser.parse_args()
    check(args.project != LOCAL_STACK_PROJECT, "Use a dedicated, disposable Compose project")
    check(urllib.parse.urlparse(args.base_url).hostname in ("localhost", "127.0.0.1"), "Use a loopback base URL")
    stack = Stack(args.project, args.base_url)
    image, pids_limit = verify_runtime(stack)
    episode, asset = end_to_end(stack, image, pids_limit, args.timeout)
    if args.streaming_fixtures:
        write_streaming_fixtures(stack, args.streaming_fixtures, episode, asset)


if __name__ == "__main__":
    try:
        main()
    except (SmokeError, subprocess.TimeoutExpired) as error:
        print("FAIL " + str(error), file=sys.stderr)
        sys.exit(1)
