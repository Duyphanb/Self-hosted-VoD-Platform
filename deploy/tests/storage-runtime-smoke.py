#!/usr/bin/env python3
"""Storage contract smoke on a disposable vod-auth-audit-* Compose project.

Caller owns project creation and MUST trap `docker compose ... down --volumes`,
including failures. Never use this against a deployment or existing media volume.
Command output is captured: credentials/configuration are never printed.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

SOURCE = "44e848fedf8cec3d8c0da4b1aa8422390a2b7a8b"
TAG = "RELEASE.2026-11-12T00-00-00Z"
DIGEST = "sha256:c20d112390b9a9ce8c11b8af95ad35bcaa62f4759663c09c936cd8d2b511f329"
IMAGE = f"docker.io/pgsty/silo:{TAG}@{DIGEST}"
# Signed SPDX subjects: the per-architecture indexes (amd64, then arm64) that hold the same platform manifests
# as DIGEST. ADR-004 records how they were taken from the registry.
SBOMS = (
    "sha256:95f049eaaaa02fd6862155021bc4a91294088026f9330ae704b94ad4594e8af4",
    "sha256:0a8b1e933d276a33ec4f6fd5b1436b428002a13f44abc31ec9bb3f60259f8a9c",
)

SCRIPT_CHECKS = {
    "invalid-frame-denied", "worker-image-list-denied", "title-write", "title-read", "title-delete", "frame-put",
    "staging-put", "staging-read-denied", "staging-get", "staging-delete",
    "original-put", "original-read-denied", "original-write-denied", "original-delete-denied",
    "original-readback", "original-delete",
    "frame-delete", "sibling-retained", "frame-absent",
    "image-get", "image-denied", "image-delete-denied", "image-worker-denied", "image-list-denied",
    "backend-raw-put", "worker-raw-get", "worker-hls-put", "backend-hls-get",
    "backend-raw-read-denied", "worker-raw-delete-denied", "backend-hls-delete-denied",
    "backend-hls-write-denied", "outside-attempt-write-denied", "thumbnail-write-denied",
    "scoped-user-list-denied", "scoped-service-account-denied", "scoped-password-change-denied",
    "scoped-raw-list-denied", "scoped-hls-list-denied", "scoped-bucket-creation-denied",
    "force-delete-nested-put", "force-delete-playlist-put", "force-delete-sibling-put",
    "force-delete-exact-attempt", "force-delete-nested-missing", "force-delete-playlist-missing",
    "force-delete-sibling-kept", "force-delete-broad-prefix-denied", "force-delete-sibling-still-kept",
    "force-delete-sibling-cleanup", "backend-raw-delete", "worker-hls-delete",
}


class SmokeCommandError(RuntimeError):
    """A safe diagnostic constructed here, never from captured command output."""


def run(args, *, timeout=240, check=True):
    result = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", timeout=timeout)
    if check and result.returncode:
        raise SmokeCommandError("Storage smoke command failed (output withheld): " + args[0])
    return result


def require_script_success(result):
    if result.returncode:
        # Only relay a locally defined check name; captured output may contain credentials.
        for label in SCRIPT_CHECKS:
            if "SMOKE_CHECK:" + label + "\n" in result.stderr:
                raise SmokeCommandError("Storage check failed: " + label)
        raise SmokeCommandError("Storage smoke script failed (output withheld)")
    return result.stdout


def validate_config(services):
    server, init = services["minio"], services["minio-init"]
    assert server["image"] == init["image"] == IMAGE, "Storage image pin mismatch"
    assert re.search(r"@sha256:[0-9a-f]{64}$", server["image"]), "Storage image must be digest pinned"
    assert server["environment"]["MINIO_BROWSER"] == "off", "Console must be off"
    assert server["environment"]["MINIO_API_REQUESTS_MAX"] == "96", "Storage concurrency bound changed"
    assert server["command"] == ["server", "/data"], "Unexpected storage command"
    assert not server.get("ports"), "Storage must not publish ports"
    assert server["healthcheck"]["test"] == ["CMD", "curl", "-f", "http://localhost:9000/minio/health/live"], "Storage healthcheck mismatch"
    for key, expected in (("RAW", "vod-raw"), ("HLS", "vod-hls"), ("THUMBNAILS", "vod-thumbnails")):
        assert init["environment"]["MINIO_BUCKET_" + key] == expected, "Bucket contract changed"


    for service, role in (("backend", "BACKEND"), ("worker", "WORKER")):
        app = services[service]["environment"]
        assert app["MINIO_ACCESS_KEY"] == init["environment"]["MINIO_" + role + "_ACCESS_KEY"], "Scoped access key wiring mismatch"
        assert app["MINIO_SECRET_KEY"] == init["environment"]["MINIO_" + role + "_SECRET_KEY"], "Scoped secret key wiring mismatch"
        assert app["MINIO_ACCESS_KEY"] != server["environment"]["MINIO_ROOT_USER"], "App must not use root identity"
        assert app["MINIO_SECRET_KEY"] != server["environment"]["MINIO_ROOT_PASSWORD"], "App must not use root secret"


# Read as root in a disposable init container. Policy documents name only buckets and actions; the output also
# holds access keys, so it is compared in memory and never printed.
IAM_INVENTORY = ("mc --json admin policy info local vod-backend; "
                 "mc --json admin policy info local vod-worker; "
                 "mc --json admin policy entities local --policy vod-backend --policy vod-worker; "
                 "mc --json admin user list local")
SELF_CREDENTIAL_ACTIONS = ("admin:ChangeMyPassword", "admin:CreateServiceAccount")
WRITE_ACTIONS = ("s3:AbortMultipartUpload", "s3:DeleteObject", "s3:PutObject")


def json_documents(text):
    decoder = json.JSONDecoder()
    documents = []
    position = 0
    while True:
        while position < len(text) and text[position].isspace():
            position += 1
        if position == len(text):
            return documents
        document, position = decoder.raw_decode(text, position)
        documents.append(document)


def as_set(value):
    if value is None:
        return frozenset()
    if isinstance(value, str):
        return frozenset({value})
    return frozenset(value)


def statement_key(statement):
    # Silo may reorder actions; any key beyond these three (Condition, NotAction, Principal...) must fail.
    extra_keys = frozenset(statement) - {"Effect", "Action", "Resource"}
    return (statement.get("Effect"), as_set(statement.get("Action")), as_set(statement.get("Resource")), extra_keys)


def expected_policies(init_environment):
    raw_objects = "arn:aws:s3:::" + init_environment["MINIO_BUCKET_RAW"] + "/*"
    hls_attempts = "arn:aws:s3:::" + init_environment["MINIO_BUCKET_HLS"] + "/video-assets/*/attempt-*/*"
    bucket = "arn:aws:s3:::" + init_environment["MINIO_BUCKET_THUMBNAILS"]
    images = {bucket + "/titles/*/poster/*/" + name + ".webp" for name in ("p192", "p384", "p576")}
    images.update(bucket + "/titles/*/backdrop/*/" + name + ".webp"
                  for name in ("w320", "w640", "w960", "w1440", "w1920"))
    frames = {bucket + "/video-assets/*/attempt-*/frames/*/" + name + ".webp"
              for name in ("w320", "w640", "w960")}
    images.update(frames)
    staging = bucket + "/staging/title-images/*/source"
    originals = {bucket + "/sources/title-images/*/" + kind + "/*/source" for kind in ("poster", "backdrop")}
    deny = ("Deny", frozenset(SELF_CREDENTIAL_ACTIONS), frozenset(), frozenset())

    def allow(actions, resource):
        return ("Allow", frozenset(actions), as_set(resource), frozenset())

    return {
        "vod-backend": frozenset({
            deny, allow(WRITE_ACTIONS, {raw_objects, staging}), allow({"s3:GetObject"}, images | {hls_attempts})
        }),
        "vod-worker": frozenset({deny, allow({"s3:GetObject"}, raw_objects), allow(WRITE_ACTIONS, hls_attempts),
                                 allow({"s3:GetObject", "s3:DeleteObject"}, staging),
                                 allow({*WRITE_ACTIONS, "s3:GetObject"}, originals),
                                 allow({"s3:PutObject", "s3:DeleteObject"}, images)}),
    }


def iam_state(output):
    policies = {}
    attachments = {}
    users = {}
    for document in json_documents(output):
        assert document.get("status") == "success", "IAM inventory command failed"
        if "policyInfo" in document:
            info = document["policyInfo"]
            assert info["Policy"].get("Version") == "2012-10-17", "Unexpected scoped policy version"
            policies[info["PolicyName"]] = frozenset(statement_key(item) for item in info["Policy"]["Statement"])
        elif "result" in document:
            for mapping in document["result"].get("policyMappings") or ():
                attachments[mapping["policy"]] = (as_set(mapping.get("users")), as_set(mapping.get("groups")))
        elif "accessKey" in document:
            membership = json.dumps(document.get("memberOf") or [], sort_keys=True)
            users[document["accessKey"]] = (document.get("policyName"), document.get("userStatus"), membership)
        else:
            raise AssertionError("Unexpected IAM inventory output")
    return {"policies": policies, "attachments": attachments, "users": users}


def validate_iam_state(state, init_environment):
    backend = init_environment["MINIO_BACKEND_ACCESS_KEY"]
    worker = init_environment["MINIO_WORKER_ACCESS_KEY"]
    expected_attachments = {
        "vod-backend": (frozenset({backend}), frozenset()),
        "vod-worker": (frozenset({worker}), frozenset()),
    }
    expected_users = {
        backend: ("vod-backend", "enabled", "[]"),
        worker: ("vod-worker", "enabled", "[]"),
    }
    assert state["policies"] == expected_policies(init_environment), "Scoped policy documents changed"
    assert state["attachments"] == expected_attachments, "Scoped policy attachments changed"
    assert state["users"] == expected_users, "Unexpected storage identity inventory"


def verify_artifacts():
    signer = f"https://github.com/pgsty/silo/.github/workflows/docker-release.yml@refs/tags/{TAG}"
    common = ["--repo", "pgsty/silo", "--cert-identity", signer,
              "--source-digest", SOURCE, "--deny-self-hosted-runners"]
    run(["gh", "attestation", "verify", "oci://index.docker.io/pgsty/silo@" + DIGEST, *common])
    for digest in SBOMS:
        run(["gh", "attestation", "verify", "oci://index.docker.io/pgsty/silo@" + digest,
             *common, "--predicate-type", "https://spdx.dev/Document/v2.3"])
    print("PASS signed provenance and both architecture SBOMs", flush=True)


def require_assertions():
    """Refuse `python -O`, which strips the assert statements that hold every guard and check."""
    if not __debug__:
        raise SmokeCommandError("Run without python -O: the guards and checks are assert statements")


def main():
    require_assertions()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--verify-only", action="store_true", help="Verify config/provenance/SBOMs before any image use")
    args = parser.parse_args()
    assert args.project.startswith("vod-auth-audit-"), "Use a disposable audit project"
    os.chdir(Path(__file__).resolve().parents[2])
    compose = ["docker", "compose", "-p", args.project, "--env-file", os.devnull,
               "-f", "deploy/docker-compose.yml"]
    config = json.loads(run(compose + ["config", "--format", "json"]).stdout)
    validate_config(config["services"])
    verify_artifacts()
    if args.verify_only:
        return
    run(compose + ["pull", "--quiet", "minio", "minio-init"], timeout=360)
    digests = json.loads(run(["docker", "image", "inspect", "--format", "{{json .RepoDigests}}", IMAGE]).stdout)
    assert any(item.endswith("@" + DIGEST) for item in digests), "Pulled digest mismatch"
    run(compose + ["up", "--wait", "--wait-timeout", "120", "--no-build", "minio"])
    container = run(compose + ["ps", "-q", "minio"]).stdout.strip()
    assert run(["docker", "inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}', container]).stdout.strip() == args.project, "Storage container project label mismatch"
    alias = 'printf \'%s\\n%s\\n\' "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" | mc alias set local http://minio:9000 >/dev/null 2>&1; '
    def client(script):
        command = compose + ["run", "--rm", "--no-deps", "--entrypoint", "/bin/sh", "minio-init", "-ec", script]
        return require_script_success(run(command, check=False))
    init_environment = config["services"]["minio-init"]["environment"]
    init_logs = []
    iam_states = []
    for _ in range(2):
        result = run(compose + ["run", "--rm", "--no-deps", "minio-init"])
        init_logs.append(result.stdout + result.stderr)
        iam_states.append(iam_state(client(alias + IAM_INVENTORY)))
    for state in iam_states:
        validate_iam_state(state, init_environment)
    assert iam_states[0] == iam_states[1], "Second init changed the IAM state"
    listeners = run(compose + ["exec", "-T", "minio", "cat", "/proc/net/tcp", "/proc/net/tcp6"]).stdout
    ports = {int(parts[1].split(":")[1], 16) for line in listeners.splitlines()
             if len(parts := line.split()) > 3 and parts[3] == "0A"
             and parts[1].split(":")[0] != "0B00007F"}  # Docker DNS at 127.0.0.11
    assert ports == {9000}, "Unexpected object-store listener"
    print("PASS digest pull, healthy, init twice with unchanged scoped IAM, console off", flush=True)
    client(alias + '''printf scope-test >/tmp/scope
expect() { if [ "$1" != "$2" ]; then printf 'SMOKE_CHECK:%s\\n' "$3" >&2; exit 1; fi; }
backend() { curl -sS --aws-sigv4 aws:amz:us-east-1:s3 --user "$MINIO_BACKEND_ACCESS_KEY:$MINIO_BACKEND_SECRET_KEY" -o /dev/null -w '%{http_code}' "$@"; }
worker() { curl -sS --aws-sigv4 aws:amz:us-east-1:s3 --user "$MINIO_WORKER_ACCESS_KEY:$MINIO_WORKER_SECRET_KEY" -o /dev/null -w '%{http_code}' "$@"; }
raw="http://minio:9000/$MINIO_BUCKET_RAW/ci-smoke/scoped.mp4"
hls="http://minio:9000/$MINIO_BUCKET_HLS/video-assets/ci-smoke/attempt-1/master.m3u8"
art="http://minio:9000/$MINIO_BUCKET_THUMBNAILS"
for key in titles/a/poster/v/p192.webp titles/a/backdrop/v/w1920.webp video-assets/a/attempt-10/frames/v/w320.webp; do
 mc cp -q /tmp/scope "local/$MINIO_BUCKET_THUMBNAILS/$key" >/dev/null
 expect "$(backend "$art/$key")" 200 image-get
 expect "$(worker "$art/$key")" 403 image-worker-denied
 expect "$(backend -X DELETE "$art/$key")" 403 image-delete-denied
 mc rm -q "local/$MINIO_BUCKET_THUMBNAILS/$key" >/dev/null
done
for key in sources/title-images/a/frame/v/source staging/title-images/a/source titles/a/poster/v/w320.webp video-assets/a/attempt-1/frames/v/w1920.webp; do
 expect "$(backend "$art/$key")" 403 image-denied
 expect "$(worker -X PUT --data-binary @/tmp/scope "$art/$key")" 403 invalid-frame-denied
done
expect "$(backend "$art?list-type=2")" 403 image-list-denied
expect "$(worker "$art?list-type=2")" 403 worker-image-list-denied
stage="$art/staging/title-images/a/source"
expect "$(backend -X PUT --data-binary @/tmp/scope "$stage")" 200 staging-put
expect "$(backend "$stage")" 403 staging-read-denied
expect "$(worker "$stage")" 200 staging-get
expect "$(worker -X DELETE "$stage")" 204 staging-delete
for kind in poster backdrop; do
 original="$art/sources/title-images/a/$kind/v/source"
 expect "$(worker -X PUT --data-binary @/tmp/scope "$original")" 200 original-put
 expect "$(backend "$original")" 403 original-read-denied
 expect "$(backend -X PUT --data-binary @/tmp/scope "$original")" 403 original-write-denied
 expect "$(backend -X DELETE "$original")" 403 original-delete-denied
 expect "$(worker "$original")" 200 original-readback
 expect "$(worker -X DELETE "$original")" 204 original-delete
done
for key in titles/a/poster/v/p192.webp titles/a/backdrop/v/w1920.webp; do
 expect "$(worker -X PUT --data-binary @/tmp/scope "$art/$key")" 200 title-write
 expect "$(backend "$art/$key")" 200 title-read
 expect "$(worker -X DELETE "$art/$key")" 204 title-delete
done
for n in 1 10; do
 key="video-assets/a/attempt-$n/frames/v/w320.webp"
 expect "$(worker -X PUT --data-binary @/tmp/scope "$art/$key")" 200 frame-put
done
expect "$(worker -X DELETE "$art/video-assets/a/attempt-1/frames/v/w320.webp")" 204 frame-delete
expect "$(backend "$art/video-assets/a/attempt-10/frames/v/w320.webp")" 200 sibling-retained
expect "$(backend "$art/video-assets/a/attempt-1/frames/v/w320.webp")" 404 frame-absent
mc rm -q "local/$MINIO_BUCKET_THUMBNAILS/video-assets/a/attempt-10/frames/v/w320.webp" >/dev/null
expect "$(backend -X PUT --data-binary @/tmp/scope "$raw")" 200 backend-raw-put
expect "$(worker "$raw")" 200 worker-raw-get
expect "$(worker -X PUT --data-binary @/tmp/scope "$hls")" 200 worker-hls-put
expect "$(backend "$hls")" 200 backend-hls-get
expect "$(backend "$raw")" 403 backend-raw-read-denied
expect "$(worker -X DELETE "$raw")" 403 worker-raw-delete-denied
expect "$(backend -X DELETE "$hls")" 403 backend-hls-delete-denied
expect "$(backend -X PUT --data-binary @/tmp/scope "$hls")" 403 backend-hls-write-denied
expect "$(worker -X PUT --data-binary @/tmp/scope "http://minio:9000/$MINIO_BUCKET_HLS/outside-attempt/file.ts")" 403 outside-attempt-write-denied
expect "$(backend -X PUT --data-binary @/tmp/scope "http://minio:9000/$MINIO_BUCKET_THUMBNAILS/forbidden")" 403 thumbnail-write-denied
printf '%s\n%s\n' "$MINIO_BACKEND_ACCESS_KEY" "$MINIO_BACKEND_SECRET_KEY" | mc alias set backend http://minio:9000 >/dev/null 2>&1
printf '%s\n%s\n' "$MINIO_WORKER_ACCESS_KEY" "$MINIO_WORKER_SECRET_KEY" | mc alias set worker http://minio:9000 >/dev/null 2>&1
# JSON is captured in the disposable container and never logged. Verify an IAM
# denial rather than accidentally accepting a connection/argument failure.
denied() {
 label="$1"; shift
 if "$@" >/tmp/denied.json 2>/dev/null; then expect 0 1 "$label"; fi
 # The bundled Silo image intentionally has no grep; inspect JSON with shell builtins.
 case "$(cat /tmp/denied.json)" in
  *'"Code"'*'"AccessDenied"'*|*'"code"'*'"AccessDenied"'*|*'"Code"'*'"XMinioAdminAccessDenied"'*|*'"code"'*'"XMinioAdminAccessDenied"'*) ;;
  *) expect 0 1 "$label";;
 esac
}
denied scoped-user-list-denied mc --json admin user list backend
for role in backend worker; do
 case "$role" in backend) own_key="$MINIO_BACKEND_ACCESS_KEY"; new_secret="$MINIO_BACKEND_SECRET_KEY";;
   worker) own_key="$MINIO_WORKER_ACCESS_KEY"; new_secret="$MINIO_WORKER_SECRET_KEY";; esac
 denied scoped-service-account-denied mc --json admin user svcacct add "$role" "$own_key"
 printf '%s\n' "$new_secret" | denied scoped-password-change-denied mc --json admin user add "$role" "$own_key"
done
for role in backend worker; do
 expect "$("$role" "http://minio:9000/$MINIO_BUCKET_RAW?list-type=2")" 403 scoped-raw-list-denied
 expect "$("$role" "http://minio:9000/$MINIO_BUCKET_HLS?list-type=2")" 403 scoped-hls-list-denied
 expect "$("$role" -X PUT "http://minio:9000/ci-forbidden-bucket")" 403 scoped-bucket-creation-denied
done
# Silo exact-prefix delete is authorized on the prefix object, without listing.
attempt="http://minio:9000/$MINIO_BUCKET_HLS/video-assets/ci-force-delete/attempt-1/"
sibling="http://minio:9000/$MINIO_BUCKET_HLS/video-assets/ci-force-delete/attempt-10/master.m3u8"
expect "$(worker -X PUT --data-binary @/tmp/scope "${attempt}segments/one.ts")" 200 force-delete-nested-put
expect "$(worker -X PUT --data-binary @/tmp/scope "${attempt}master.m3u8")" 200 force-delete-playlist-put
expect "$(worker -X PUT --data-binary @/tmp/scope "$sibling")" 200 force-delete-sibling-put
expect "$(worker -X DELETE -H 'x-minio-force-delete: true' "$attempt")" 204 force-delete-exact-attempt
expect "$(backend "${attempt}segments/one.ts")" 404 force-delete-nested-missing
expect "$(backend "${attempt}master.m3u8")" 404 force-delete-playlist-missing
expect "$(backend "$sibling")" 200 force-delete-sibling-kept
expect "$(worker -X DELETE -H 'x-minio-force-delete: true' "http://minio:9000/$MINIO_BUCKET_HLS/video-assets/")" 403 force-delete-broad-prefix-denied
expect "$(backend "$sibling")" 200 force-delete-sibling-still-kept
expect "$(worker -X DELETE "$sibling")" 204 force-delete-sibling-cleanup
expect "$(backend -X DELETE "$raw")" 204 backend-raw-delete
expect "$(worker -X DELETE "$hls")" 204 worker-hls-delete
''')
    print("PASS scoped operations, IAM/self-credential denials and exact attempt-prefix cleanup", flush=True)
    checksum = client(alias + '''head -c 1048576 /dev/urandom >/tmp/o
want=$(sha256sum /tmp/o); want=${want%% *}
for b in "$MINIO_BUCKET_RAW" "$MINIO_BUCKET_HLS" "$MINIO_BUCKET_THUMBNAILS"; do
 mc stat "local/$b" >/dev/null
 policy=$(mc anonymous get --json "local/$b")
 case "$policy" in *'"permission":"private"'*) ;; *) exit 1;; esac
 mc cp -q /tmp/o "local/$b/ci-smoke/o" >/dev/null
 got=$(mc cat "local/$b/ci-smoke/o" | sha256sum); [ "${got%% *}" = "$want" ]
 [ "$(curl -s -o /dev/null -w '%{http_code}' "http://minio:9000/$b/ci-smoke/o")" = 403 ]
 [ "$(curl -s -o /dev/null -w '%{http_code}' "http://minio:9000/$b?list-type=2")" = 403 ]
 [ "$(curl -s -X PUT --data-binary @/tmp/o -o /dev/null -w '%{http_code}' "http://minio:9000/$b/ci-smoke/anon")" = 403 ]
done
printf '%s' "$want"''').strip()
    assert re.fullmatch(r"[0-9a-f]{64}", checksum), "Invalid checksum output"
    def current_server_logs():
        current = run(compose + ["ps", "-q", "minio"]).stdout.strip()
        result = run(["docker", "logs", current])
        return result.stdout + result.stderr
    server_history = [current_server_logs()]
    for command in (["restart", "minio"], ["up", "-d", "--force-recreate", "--no-deps", "minio"]):
        run(compose + command)
        run(compose + ["up", "--wait", "--wait-timeout", "120", "--no-build", "minio"])
        client(alias + 'for b in "$MINIO_BUCKET_RAW" "$MINIO_BUCKET_HLS" "$MINIO_BUCKET_THUMBNAILS"; do '
               'got=$(mc cat "local/$b/ci-smoke/o" | sha256sum); [ "${got%% *}" = "' + checksum + '" ]; done')
        server_history.append(current_server_logs())
    print("PASS three private buckets, SHA256 put/get, anonymous denial, restart/recreate persistence", flush=True)
    # Exercise the actual bounded init entrypoint, not just a separate mc invocation. The server accepted the
    # correct credentials just above and accepts them again below, so two attempts reach authentication; the
    # default 60-attempt budget is covered by test_storage_init.py (#285).
    bad = run(compose + ["run", "--rm", "--no-deps", "-e", "MINIO_SECRET_KEY=deliberately-wrong-test-only",
                         "-e", "MINIO_INIT_AUTH_ATTEMPTS=2", "minio-init"], timeout=60, check=False)
    rejected = "Storage initialization failed: authentication or endpoint unavailable"
    assert bad.returncode != 0 and rejected in bad.stderr, "Bad credentials did not fail bounded init"
    combined_logs = "".join(init_logs + server_history) + bad.stdout + bad.stderr + current_server_logs()
    secrets = [config["services"]["minio"]["environment"]["MINIO_ROOT_PASSWORD"],
               config["services"]["minio-init"]["environment"]["MINIO_BACKEND_SECRET_KEY"],
               config["services"]["minio-init"]["environment"]["MINIO_WORKER_SECRET_KEY"]]
    assert all(secret not in combined_logs for secret in secrets), "Storage credential leaked into logs"
    client(alias + 'for b in "$MINIO_BUCKET_RAW" "$MINIO_BUCKET_HLS" "$MINIO_BUCKET_THUMBNAILS"; do mc rm -q "local/$b/ci-smoke/o" >/dev/null; done')
    print("PASS bounded wrong-credential init and secret-free storage logs", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, SmokeCommandError) as error:
        # All assertion messages are fixed strings; our command error contains only the tool name.
        raise SystemExit("FAIL storage smoke: " + (str(error) or type(error).__name__))
    except Exception as error:
        # Avoid tracebacks that can include command/configuration payloads.
        raise SystemExit("FAIL storage smoke: " + type(error).__name__)
