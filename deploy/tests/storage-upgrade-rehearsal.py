#!/usr/bin/env python3
"""Rehearse a Silo image bump on a disposable, populated vod-auth-audit-* Compose project (#291).

Seeds the previous image with media-shaped objects and IAM state, takes the offline backup from the deployment
runbook, starts the image pinned in deploy/docker-compose.yml on the same volume, then restores each backup into
a new volume with its matching image through the runbook's restore overlay. Every phase compares object keys,
sizes, SHA-256 hashes, ETags, modification times, content types, bucket privacy and the IAM inventory with the
seeded state.

Credentials are generated for this run only and never printed. Each run uses its own Compose project,
`<project>-<run id>`, so no other Compose command can address its services by name. The script holds the given
project with a lock container, refuses a run whose containers, volumes or networks already exist, by label or by
resolved name, labels everything it creates with a run label and removes only resources with that label. It
refuses `python -O`, which strips its asserts.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile

REPOSITORY = Path(__file__).resolve().parents[2]
SMOKE_SPEC = importlib.util.spec_from_file_location("storage_runtime_smoke",
                                                    Path(__file__).with_name("storage-runtime-smoke.py"))
SMOKE = importlib.util.module_from_spec(SMOKE_SPEC)
SMOKE_SPEC.loader.exec_module(SMOKE)
run = SMOKE.run

IMAGE_PATTERN = re.compile(r"docker\.io/pgsty/silo:RELEASE\.[0-9TZ-]+@sha256:[0-9a-f]{64}")
SAFE_KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9./_-]*")
PREVIOUS_OVERRIDE = """services:
  minio:
    image: {image}
  minio-init:
    image: {image}
"""
# The example restore overlay from docs/deployment/README.md (Object Storage Backup and Restore), unchanged.
RESTORE_OVERLAY = """services:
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
"""
ROOT_ALIAS = ('printf \'%s\\n%s\\n\' "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" | '
              'mc alias set local http://minio:9000 >/dev/null 2>&1\n')
SEED = ROOT_ALIAS + r'''cd /tmp
head -c 1024 /dev/urandom >small
head -c 1048576 /dev/urandom >medium
head -c 41943040 /dev/urandom >large
head -c 65536 /dev/urandom >poster
printf '#EXTM3U\n#EXT-X-VERSION:3\n' >playlist
put() { mc cp -q --attr "Content-Type=$1" "$2" "local/$3" >/dev/null; }
put video/mp4 large "$MINIO_BUCKET_RAW/uploads/asset-a/source.mp4"
put video/mp4 medium "$MINIO_BUCKET_RAW/uploads/asset-b/source.mp4"
put video/mp4 small "$MINIO_BUCKET_RAW/uploads/asset-c/source.mp4"
for attempt in asset-a/attempt-1 asset-a/attempt-10 asset-b/attempt-1; do
  prefix="$MINIO_BUCKET_HLS/video-assets/$attempt"
  put application/vnd.apple.mpegurl playlist "$prefix/master.m3u8"
  put application/vnd.apple.mpegurl playlist "$prefix/720p/index.m3u8"
  for index in 0 1 2; do
    head -c 262144 /dev/urandom >segment
    put video/mp2t segment "$prefix/720p/segment-$index.ts"
  done
done
put image/jpeg poster "$MINIO_BUCKET_THUMBNAILS/posters/asset-a.jpg"
put image/jpeg poster "$MINIO_BUCKET_THUMBNAILS/posters/asset-b.jpg"
code=$(curl -sS --aws-sigv4 aws:amz:us-east-1:s3 --user "$MINIO_BACKEND_ACCESS_KEY:$MINIO_BACKEND_SECRET_KEY" \
  -H 'Content-Type: video/mp4' -X PUT --data-binary @small -o /dev/null -w '%{http_code}' \
  "http://minio:9000/$MINIO_BUCKET_RAW/uploads/asset-d/source.mp4")
[ "$code" = 200 ]
printf '%s\n' "$REHEARSAL_RETIRED_SECRET" | mc admin user add local "$REHEARSAL_RETIRED_KEY" >/dev/null
mc admin policy attach local vod-worker --user "$REHEARSAL_RETIRED_KEY" >/dev/null
mc admin user disable local "$REHEARSAL_RETIRED_KEY" >/dev/null
'''
LISTING = ROOT_ALIAS + '''for bucket in "$MINIO_BUCKET_RAW" "$MINIO_BUCKET_HLS" "$MINIO_BUCKET_THUMBNAILS"; do
  printf 'BUCKET %s\\n' "$bucket"
  mc --json ls --recursive "local/$bucket"
  printf 'POLICY '
  mc --json anonymous get "local/$bucket"
done
'''
# Each probe prints its label and HTTP status; expected statuses are compared in Python.
PROBES = r'''probe() {
  label="$1"
  shift
  printf '%s %s\n' "$label" "$(curl -sS -o /dev/null -w '%{http_code}' "$@")"
}
hls="http://minio:9000/$MINIO_BUCKET_HLS/video-assets/asset-a/attempt-1/master.m3u8"
raw="http://minio:9000/$MINIO_BUCKET_RAW/uploads/asset-b/source.mp4"
poster="http://minio:9000/$MINIO_BUCKET_THUMBNAILS/posters/asset-a.jpg"
backend="$MINIO_BACKEND_ACCESS_KEY:$MINIO_BACKEND_SECRET_KEY"
worker="$MINIO_WORKER_ACCESS_KEY:$MINIO_WORKER_SECRET_KEY"
retired="$REHEARSAL_RETIRED_KEY:$REHEARSAL_RETIRED_SECRET"
sigv4="aws:amz:us-east-1:s3"
probe backend-hls-get --aws-sigv4 "$sigv4" --user "$backend" "$hls"
probe backend-raw-read-denied --aws-sigv4 "$sigv4" --user "$backend" "$raw"
probe worker-raw-get --aws-sigv4 "$sigv4" --user "$worker" "$raw"
probe worker-outside-attempt-write-denied --aws-sigv4 "$sigv4" --user "$worker" -X PUT --data-binary x \
  "http://minio:9000/$MINIO_BUCKET_HLS/video-assets/asset-a/outside.ts"
probe retired-raw-get-denied --aws-sigv4 "$sigv4" --user "$retired" "$raw"
probe anonymous-raw-get-denied "$raw"
probe anonymous-hls-get-denied "$hls"
probe anonymous-thumbnail-get-denied "$poster"
probe anonymous-hls-list-denied "http://minio:9000/$MINIO_BUCKET_HLS?list-type=2"
'''
EXPECTED_PROBES = {
    "backend-hls-get": "200",
    "backend-raw-read-denied": "403",
    "worker-raw-get": "200",
    "worker-outside-attempt-write-denied": "403",
    "retired-raw-get-denied": "403",
    "anonymous-raw-get-denied": "403",
    "anonymous-hls-get-denied": "403",
    "anonymous-thumbnail-get-denied": "403",
    "anonymous-hls-list-denied": "403",
}
EXACT_ATTEMPT_CLEANUP = r'''worker="$MINIO_WORKER_ACCESS_KEY:$MINIO_WORKER_SECRET_KEY"
attempt="http://minio:9000/$MINIO_BUCKET_HLS/video-assets/asset-a/attempt-1/"
code=$(curl -sS --aws-sigv4 aws:amz:us-east-1:s3 --user "$worker" -X DELETE -H 'x-minio-force-delete: true' \
  -o /dev/null -w '%{http_code}' "$attempt")
[ "$code" = 204 ]
'''
RETIRED_REMOVAL = ROOT_ALIAS + 'mc admin user remove local "$REHEARSAL_RETIRED_KEY" >/dev/null\n'
SEEDED_CONTENT_TYPES = {"video/mp4", "application/vnd.apple.mpegurl", "video/mp2t", "image/jpeg"}


def try_command(args):
    """Run a cleanup command whose failure or timeout must not stop the rest of the cleanup."""
    try:
        run(args, check=False)
    except (subprocess.TimeoutExpired, OSError):
        # Cleanup lists the remaining resources afterwards and reports them.
        pass


# Docker listings by resource kind; a `--filter` is appended to each.
LISTINGS = {
    "container": ["docker", "ps", "-a", "-q"],
    "network": ["docker", "network", "ls", "-q"],
    "volume": ["docker", "volume", "ls", "-q"],
}


class Rehearsal:
    def __init__(self, project, previous_image, directory):
        run_id = secrets.token_hex(8)
        # A Compose project of its own: `stop`, `exec` and `up` by service name can only reach this run's services.
        self.project = project + "-" + run_id
        self.previous_image = previous_image
        self.target_image = SMOKE.IMAGE
        self.data_volume = self.project + "_minio_data"
        self.created_volumes = []
        self.compose_volumes = set()
        self.volumes_before = None
        # Every container, network and volume this run creates carries this label; cleanup removes nothing else.
        self.run_label = "vod.storage-rehearsal.run=" + run_id
        repository = ["docker", "compose", "-p", self.project, "--env-file", os.devnull,
                      "-f", "deploy/docker-compose.yml"]
        previous_file = Path(directory) / "previous.yml"
        previous_file.write_text(PREVIOUS_OVERRIDE.format(image=previous_image), encoding="utf-8")
        restore_file = Path(directory) / "restore.yml"
        restore_file.write_text(RESTORE_OVERLAY, encoding="utf-8")
        # Written by the preflight, which needs the resolved configuration first.
        self.owner_file = Path(directory) / "owner.yml"
        self.repository = repository
        self.base = repository + ["-f", str(self.owner_file)]
        self.previous = repository + ["-f", str(previous_file), "-f", str(self.owner_file)]
        self.restore = repository + ["-f", str(restore_file), "-f", str(self.owner_file)]

    def preflight(self):
        """Refuse to start when a container, volume or network this run would create or remove already exists.

        Compose labels are not enough: Compose reuses an unlabelled volume that has a resolved project volume name.
        The preflight then writes the override that labels this run's containers, networks and volumes.
        """
        config = json.loads(run(self.repository + ["config", "--format", "json"]).stdout)
        declared_volumes = {key: volume for key, volume in config.get("volumes", {}).items()
                            if not volume.get("external")}
        declared_networks = {key: network for key, network in config.get("networks", {}).items()
                             if not network.get("external")}
        self.compose_volumes = {volume["name"] for volume in declared_volumes.values()}
        compose_networks = {network["name"] for network in declared_networks.values()}
        label = "label=com.docker.compose.project=" + self.project
        containers = run(["docker", "ps", "-a", "-q", "--filter", label]).stdout.split()
        labelled_volumes = run(["docker", "volume", "ls", "-q", "--filter", label]).stdout.split()
        volumes = set(run(["docker", "volume", "ls", "-q"]).stdout.split())
        networks = set(run(["docker", "network", "ls", "--format", "{{.Name}}"]).stdout.split())
        prefixed_volumes = {name for name in volumes if name.startswith(self.project + "_")}
        assert not containers, "Rehearsal project already has containers"
        assert not labelled_volumes and not prefixed_volumes and not self.compose_volumes & volumes, \
            "Rehearsal volume already exists"
        assert not compose_networks & networks, "Rehearsal network already exists"
        self.volumes_before = volumes
        label_key, label_value = self.run_label.split("=", 1)
        labels = {label_key: label_value}
        # The run creates the data volume itself before Compose starts (`prepare_data_volume`), so Compose can
        # never adopt a volume that another command created under that name after this preflight.
        volumes = {}
        for key, volume in declared_volumes.items():
            if volume["name"] == self.data_volume:
                volumes[key] = {"external": True, "name": self.data_volume}
            else:
                volumes[key] = {"labels": labels}
        owner = {
            "services": {"minio": {"labels": labels}, "minio-init": {"labels": labels}},
            "volumes": volumes,
            "networks": {key: {"labels": labels} for key in declared_networks},
        }
        # JSON is valid YAML, so Compose reads this file as one more override.
        self.owner_file.write_text(json.dumps(owner, indent=2), encoding="utf-8")

    def create_volume(self, name):
        exists = run(["docker", "volume", "inspect", name], check=False)
        assert exists.returncode != 0, "Rehearsal volume already exists"
        run(["docker", "volume", "create", "--label", self.run_label, name])
        # `docker volume create` returns a volume that appeared meanwhile unchanged, so prove the run label is on it.
        assert name in self.owned("volume", check=True), "Rehearsal volume already exists"
        self.created_volumes.append(name)

    def prepare_data_volume(self):
        self.create_volume(self.data_volume)

    def client(self, compose, script):
        command = compose + ["run", "--rm", "--no-deps", "-e", "REHEARSAL_RETIRED_KEY",
                             "-e", "REHEARSAL_RETIRED_SECRET", "--entrypoint", "/bin/sh", "minio-init", "-ec", script]
        result = run(command, check=False)
        if result.returncode:
            raise SMOKE.SmokeCommandError("Rehearsal storage script failed (output withheld)")
        return result.stdout

    def start(self, compose, expected_commit=None):
        run(compose + ["up", "--wait", "--wait-timeout", "120", "--no-build", "minio"])
        version = run(compose + ["exec", "-T", "minio", "silo", "--version"]).stdout.splitlines()[0]
        if expected_commit is not None:
            assert "commit-id=" + expected_commit in version, "Unexpected storage server build"
        return version

    def init_twice(self, compose):
        states = []
        for _ in range(2):
            run(compose + ["run", "--rm", "--no-deps", "minio-init"])
            states.append(self.iam(compose))
        assert states[0] == states[1], "Second init changed the IAM state"
        return states[1]

    def iam(self, compose):
        return SMOKE.iam_state(self.client(compose, ROOT_ALIAS + SMOKE.IAM_INVENTORY))

    def objects(self, compose):
        listing = {}
        privacy = {}
        bucket = None
        for line in self.client(compose, LISTING).splitlines():
            if line.startswith("BUCKET "):
                bucket = line.split(" ", 1)[1]
            elif line.startswith("POLICY "):
                privacy[bucket] = json.loads(line.split(" ", 1)[1]).get("permission")
            elif line.strip():
                entry = json.loads(line)
                assert entry.get("status") == "success" and entry.get("type") == "file", "Unexpected listing entry"
                assert SAFE_KEY.fullmatch(entry["key"]), "Unexpected object key"
                listing[bucket + "/" + entry["key"]] = (entry["size"], entry["etag"], entry["lastModified"])
        assert len(privacy) == 3 and set(privacy.values()) == {"private"}, "Bucket is not private"
        return object_manifest(listing, self.client(compose, content_script(listing)))

    def snapshot(self, compose):
        return {"objects": self.objects(compose), "iam": self.iam(compose)}

    def probes(self, compose):
        results = dict(line.split(" ", 1) for line in self.client(compose, PROBES).splitlines() if line.strip())
        assert results == EXPECTED_PROBES, "Scoped, retired or anonymous access changed"

    def helper(self, image, entrypoint, mounts, arguments, timeout=240):
        """Run a one-off container with the run label, so cleanup can stop it if a timeout leaves it running."""
        command = ["docker", "run", "--rm", "--label", self.run_label, "--entrypoint", entrypoint]
        for mount in mounts:
            command += ["-v", mount]
        return run(command + [image] + arguments, timeout=timeout).stdout

    def copy_volume(self, source, destination, image):
        self.create_volume(destination)
        self.helper(image, "cp", [source + ":/source:ro", destination + ":/destination"],
                    ["-a", "/source/.", "/destination/"], timeout=600)
        # Compare regular files only: a copied directory can have a different size than its source.
        totals = []
        for volume in (source, destination):
            listing = self.helper(image, "ls", [volume + ":/volume:ro"], ["-lAR", "/volume"])
            sizes = [int(line.split()[4]) for line in listing.splitlines() if line.startswith("-")]
            totals.append((len(sizes), sum(sizes)))
        top_level = self.helper(image, "ls", [destination + ":/volume:ro"], ["-A", "/volume"]).split()
        assert ".minio.sys" in top_level, "Backup lacks storage metadata"
        assert totals[0] == totals[1], "Volume copy differs from its source"
        return totals[1]

    def memory_peak(self, compose):
        result = run(compose + ["exec", "-T", "minio", "cat", "/sys/fs/cgroup/memory.peak"], check=False)
        return result.stdout.strip() if result.returncode == 0 else "unavailable"

    def owned(self, kind, check=False):
        """IDs of this run's containers, networks or volumes, found by the run label alone.

        Cleanup lists best effort; checks pass `check=True` so that a failed listing cannot read as empty.
        """
        return run(LISTINGS[kind] + ["--filter", "label=" + self.run_label], check=check).stdout.split()

    def try_listing(self, kind):
        """This run's resources of one kind, or None when the listing fails or times out."""
        try:
            listing = run(LISTINGS[kind] + ["--filter", "label=" + self.run_label], check=False)
        except (subprocess.TimeoutExpired, OSError):
            return None
        if listing.returncode:
            return None
        return listing.stdout.split()

    def cleanup(self):
        """Remove this run's resources and return what is still present or could not be checked afterwards.

        No failed or timed-out Docker command stops it, so every kind is attempted and the caller's own error stays
        the one that is raised.
        """
        # Containers first, including helpers a timeout left running, so that their volumes are free to remove.
        containers = self.try_listing("container") or []
        if containers:
            try_command(["docker", "rm", "--force", "--volumes", *containers])
        for network in self.try_listing("network") or []:
            try_command(["docker", "network", "rm", network])
        for volume in self.try_listing("volume") or []:
            try_command(["docker", "volume", "rm", volume])
        leftovers = []
        for kind in ("container", "network", "volume"):
            remaining = self.try_listing(kind)
            # A failed listing proves nothing about removal, so it counts as unverified, not as empty.
            if remaining is None:
                leftovers.append(kind + " (listing failed)")
            elif remaining:
                leftovers.append(kind)
        return leftovers


def content_script(paths, scratch="/tmp/object"):
    """Download each object to a file, so a failed read stops the `sh -e` script instead of hashing empty input.

    One block per object: its path, the SHA-256 line, the downloaded byte count, then its `mc stat` JSON line.
    """
    blocks = []
    for path in sorted(paths):
        blocks.append(
            f"mc cat 'local/{path}' >{scratch}\n"
            f"printf 'OBJECT %s\\n' '{path}'\n"
            f"sha256sum {scratch}\n"
            f"printf 'BYTES %s\\n' \"$(wc -c <{scratch})\"\n"
            f"mc --json stat 'local/{path}'\n")
    return ROOT_ALIAS + "".join(blocks)


def object_manifest(listing, output):
    """Join the listing with each object's downloaded hash, downloaded byte count and content type."""
    digests = {}
    downloaded = {}
    content_types = {}
    path = None
    for line in output.splitlines():
        if line.startswith("OBJECT "):
            path = line.split(" ", 1)[1]
        elif line.startswith("BYTES "):
            downloaded[path] = int(line.split(" ", 1)[1])
        elif line.startswith("{"):
            content_types[path] = json.loads(line)["metadata"].get("Content-Type")
        elif line.strip():
            digests[path] = line.split()[0]
    inventories = (set(digests), set(downloaded), set(content_types))
    assert all(inventory == set(listing) for inventory in inventories), "Object content inventory incomplete"
    manifest = {}
    for path, (size, etag, modified) in listing.items():
        assert re.fullmatch(r"[0-9a-f]{64}", digests[path]), "Unexpected object hash output"
        assert downloaded[path] == size, "Downloaded object size differs from its listing"
        assert etag and modified, "Object listing lacks ETag or modification time"
        manifest[path] = (size, digests[path], etag, modified, content_types[path])
    return manifest


def summary(state):
    buckets = {}
    total = 0
    for path, record in state["objects"].items():
        bucket = path.split("/", 1)[0]
        buckets[bucket] = buckets.get(bucket, 0) + 1
        total += record[0]
    canonical = json.dumps(sorted(state["objects"].items()), separators=(",", ":"))
    fingerprint = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    disabled = sum(1 for record in state["iam"]["users"].values() if record[1] == "disabled")
    return (f"{len(state['objects'])} objects {buckets}, {total} bytes, manifest sha256 {fingerprint}, "
            f"{len(state['iam']['policies'])} scoped policies, {len(state['iam']['users'])} users "
            f"({disabled} disabled)")


def validate_seeded_iam(state, init_environment, retired_key):
    backend = init_environment["MINIO_BACKEND_ACCESS_KEY"]
    worker = init_environment["MINIO_WORKER_ACCESS_KEY"]
    expected_attachments = {
        "vod-backend": (frozenset({backend}), frozenset()),
        "vod-worker": (frozenset({worker, retired_key}), frozenset()),
    }
    expected_users = {
        backend: ("vod-backend", "enabled", "[]"),
        worker: ("vod-worker", "enabled", "[]"),
        retired_key: ("vod-worker", "disabled", "[]"),
    }
    assert state["policies"] == SMOKE.expected_policies(init_environment), "Seeded policy documents changed"
    assert state["attachments"] == expected_attachments, "Seeded policy attachments changed"
    assert state["users"] == expected_users, "Seeded identity inventory changed"


def generate_credentials():
    def access_key():
        return "audit_" + secrets.token_hex(12)

    os.environ.update({
        "MINIO_ACCESS_KEY": access_key(),
        "MINIO_SECRET_KEY": secrets.token_urlsafe(48),
        "MINIO_BACKEND_ACCESS_KEY": access_key(),
        "MINIO_BACKEND_SECRET_KEY": access_key(),
        "MINIO_WORKER_ACCESS_KEY": access_key(),
        "MINIO_WORKER_SECRET_KEY": access_key(),
        "REHEARSAL_RETIRED_KEY": access_key(),
        "REHEARSAL_RETIRED_SECRET": access_key(),
    })


def rehearse(rehearsal):
    config = json.loads(run(rehearsal.base + ["config", "--format", "json"]).stdout)
    SMOKE.validate_config(config["services"])
    previous_config = json.loads(run(rehearsal.previous + ["config", "--format", "json"]).stdout)["services"]
    assert previous_config["minio"]["image"] == previous_config["minio-init"]["image"] == rehearsal.previous_image, \
        "Previous image override mismatch"
    init_environment = config["services"]["minio-init"]["environment"]
    SMOKE.verify_artifacts()
    run(rehearsal.base + ["pull", "--quiet", "minio"], timeout=360)

    rehearsal.prepare_data_volume()
    previous_version = rehearsal.start(rehearsal.previous)
    # Cleanup and the audit find resources by the run label, so prove that Compose applied it.
    assert rehearsal.owned("container", check=True) and rehearsal.owned("network", check=True), \
        "Compose did not apply the run label"
    rehearsal.init_twice(rehearsal.previous)
    rehearsal.client(rehearsal.previous, SEED)
    seeded = rehearsal.snapshot(rehearsal.previous)
    validate_seeded_iam(seeded["iam"], init_environment, os.environ["REHEARSAL_RETIRED_KEY"])
    seeded_types = {record[4] for record in seeded["objects"].values()}
    assert seeded_types == SEEDED_CONTENT_TYPES, "Seeded content types were not captured"
    multipart = [record for record in seeded["objects"].values() if re.search(r"-[0-9]+$", record[2])]
    assert len(multipart) == 1, "The large raw object was not stored as a multipart upload"
    rehearsal.probes(rehearsal.previous)
    previous_peak = rehearsal.memory_peak(rehearsal.previous)
    print("PASS seeded", previous_version + ":", summary(seeded), flush=True)

    run(rehearsal.previous + ["stop", "minio"])
    previous_backup = rehearsal.project + "_backup_previous"
    backup_files, backup_bytes = rehearsal.copy_volume(rehearsal.data_volume, previous_backup,
                                                       rehearsal.previous_image)
    print(f"PASS offline backup with the previous image: {backup_files} files, {backup_bytes} bytes, "
          ".minio.sys present", flush=True)

    target_version = rehearsal.start(rehearsal.base, SMOKE.SOURCE)
    # Compare before init first: init recreates the configured identities, policies and bucket privacy, so it
    # could hide state that the upgrade itself lost.
    upgraded = rehearsal.snapshot(rehearsal.base)
    assert upgraded["iam"] == seeded["iam"], "Upgrade changed the IAM state"
    assert upgraded["objects"] == seeded["objects"], "Upgrade changed stored objects"
    rehearsal.probes(rehearsal.base)
    assert rehearsal.init_twice(rehearsal.base) == seeded["iam"], "Init changed the upgraded IAM state"
    assert rehearsal.objects(rehearsal.base) == seeded["objects"], "Init changed upgraded objects"
    rehearsal.probes(rehearsal.base)
    target_peak = rehearsal.memory_peak(rehearsal.base)
    print("PASS in-place upgrade to", target_version + ": objects, metadata, privacy, IAM and scoped, retired and "
          "anonymous probes unchanged before init and after init twice", flush=True)

    run(rehearsal.base + ["stop", "minio"])
    target_backup = rehearsal.project + "_backup_target"
    target_files, target_bytes = rehearsal.copy_volume(rehearsal.data_volume, target_backup, rehearsal.target_image)
    rehearsal.start(rehearsal.base, SMOKE.SOURCE)
    rehearsal.client(rehearsal.base, EXACT_ATTEMPT_CLEANUP)
    cleaned = rehearsal.objects(rehearsal.base)
    removed = sorted(set(seeded["objects"]) - set(cleaned))
    expected_removed = sorted(path for path in seeded["objects"] if "/asset-a/attempt-1/" in path)
    assert removed == expected_removed and len(removed) == 5, "Exact attempt cleanup removed the wrong objects"
    assert all(cleaned[path] == seeded["objects"][path] for path in cleaned), "Cleanup changed other objects"
    assert set(cleaned) | set(removed) == set(seeded["objects"]), "Cleanup added objects"
    print(f"PASS target backup ({target_files} files, {target_bytes} bytes); exact attempt cleanup on upgraded "
          f"data removed {len(removed)} objects and kept the attempt-10 sibling", flush=True)
    run(rehearsal.base + ["stop", "minio"])

    for label, backup, image, commit in (("previous", "_backup_previous", rehearsal.previous_image, None),
                                         ("target", "_backup_target", rehearsal.target_image, SMOKE.SOURCE)):
        restore_volume = rehearsal.project + "_restore_" + label
        rehearsal.copy_volume(rehearsal.project + backup, restore_volume, image)
        os.environ["STORAGE_RESTORE_IMAGE"] = image
        os.environ["RESTORE_VOLUME"] = restore_volume
        version = rehearsal.start(rehearsal.restore, commit)
        restored = rehearsal.snapshot(rehearsal.restore)
        assert restored == seeded, "Restore differs from the seeded state"
        rehearsal.probes(rehearsal.restore)
        assert rehearsal.init_twice(rehearsal.restore) == seeded["iam"], "Init changed restored IAM"
        assert rehearsal.objects(rehearsal.restore) == seeded["objects"], "Init changed restored objects"
        rehearsal.probes(rehearsal.restore)
        if label == "target":
            # Runbook reconciliation: a restored backup revives identities removed since; remove them as root.
            rehearsal.client(rehearsal.restore, RETIRED_REMOVAL)
            SMOKE.validate_iam_state(rehearsal.iam(rehearsal.restore), init_environment)
        run(rehearsal.restore + ["stop", "minio"])
        print(f"PASS {label} backup restored to a new volume with {version}: objects, metadata, privacy, IAM and "
              "probes identical to the seeded state before init and after init twice", flush=True)
    print("PASS restored retired identity removed; inventory matches the configured identities", flush=True)
    print(f"INFO cgroup memory.peak bytes (not a benchmark): previous {previous_peak}, target {target_peak}",
          flush=True)


class RehearsalRefused(Exception):
    """A fixed-message refusal raised before any resource of the run exists."""


def reserve_project(project, image):
    """Hold the project with a container that is created but never started.

    Docker refuses a duplicate container name, so a second rehearsal of the same project stops here instead of
    cleaning up this run's containers and volumes. Compose ignores the container: it has no Compose labels.
    """
    name = project + "-rehearsal-lock"
    # The image declares a /data volume; a tmpfs there keeps Docker from creating an anonymous volume for it.
    created = run(["docker", "create", "--name", name, "--label", "vod.storage-rehearsal=" + project,
                   "--mount", "type=tmpfs,destination=/data", image], check=False)
    if created.returncode:
        raise RehearsalRefused("Another rehearsal holds this project; remove its lock container only if none runs")
    return name


def release_project(lock):
    """Remove the lock without raising, so a failed run keeps its own error; the audit checks the result."""
    try:
        removed = run(["docker", "rm", "--volumes", lock], check=False).returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        removed = False
    if not removed:
        print("WARN rehearsal lock container " + lock + " could not be removed", file=sys.stderr, flush=True)


def rehearse_reserved(args):
    with tempfile.TemporaryDirectory(prefix="storage-rehearsal-") as directory:
        rehearsal = Rehearsal(args.project, args.from_image, directory)
        # Outside the try block: a refused run must not reach cleanup.
        rehearsal.preflight()
        succeeded = False
        try:
            rehearse(rehearsal)
            succeeded = True
        finally:
            leftovers = rehearsal.cleanup()
            # A successful run is audited afterwards; a failed one reports here without hiding its own error.
            if leftovers and not succeeded:
                print("WARN rehearsal cleanup left " + ", ".join(leftovers) + " with label " + rehearsal.run_label,
                      file=sys.stderr, flush=True)
    return rehearsal


def audit_cleanup(rehearsal, lock):
    """Run after the lock is released, so the audit also covers the lock container."""
    # Other disposable audit projects may remove their own volumes meanwhile, so the audit skips theirs.
    volumes_after = set(run(["docker", "volume", "ls", "-q"]).stdout.split())
    kept = {name for name in rehearsal.volumes_before if not name.startswith("vod-auth-audit-")}
    assert kept <= volumes_after, "A volume outside the disposable audit projects disappeared"
    for kind in ("container", "network", "volume"):
        assert not rehearsal.owned(kind, check=True), "Rehearsal " + kind + " left behind"
    # A checked listing by exact name: a failed query must not read as a removed lock.
    lock_listing = run(LISTINGS["container"] + ["--filter", "name=^/" + lock + "$"]).stdout.split()
    assert not lock_listing, "Rehearsal lock left behind"
    print(f"PASS cleanup removed only this rehearsal's resources; all {len(kept)} other volumes kept", flush=True)


def main():
    SMOKE.require_assertions()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--from-image", required=True, help="Previous digest-pinned docker.io/pgsty/silo image")
    args = parser.parse_args()
    assert args.project.startswith("vod-auth-audit-"), "Use a disposable audit project"
    assert IMAGE_PATTERN.fullmatch(args.from_image), "Previous image must be a digest-pinned pgsty/silo release"
    assert args.from_image != SMOKE.IMAGE, "Previous image equals the pinned image"
    os.chdir(REPOSITORY)
    generate_credentials()
    run(["docker", "pull", "-q", args.from_image], timeout=360)
    lock = reserve_project(args.project, args.from_image)
    try:
        rehearsal = rehearse_reserved(args)
    finally:
        release_project(lock)
    audit_cleanup(rehearsal, lock)


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, SMOKE.SmokeCommandError, RehearsalRefused) as error:
        # Assertion and refusal messages are fixed strings; command errors carry only the tool name.
        raise SystemExit("FAIL storage rehearsal: " + (str(error) or type(error).__name__))
    except Exception as error:
        raise SystemExit("FAIL storage rehearsal: " + type(error).__name__)
