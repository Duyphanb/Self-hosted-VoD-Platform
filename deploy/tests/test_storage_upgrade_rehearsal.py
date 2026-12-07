"""Check the upgrade rehearsal's guards and its runbook overlay without Docker or network access."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from test_storage_runtime_smoke import OPTIMIZED_RUNNER

SCRIPT = Path(__file__).with_name("storage-upgrade-rehearsal.py").resolve()
RUNBOOK = Path(__file__).resolve().parents[2] / "docs" / "deployment" / "README.md"
SPEC = importlib.util.spec_from_file_location("upgrade_rehearsal", SCRIPT)
REHEARSAL = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(REHEARSAL)
PREVIOUS = ("docker.io/pgsty/silo:RELEASE.2026-10-26T00-00-00Z"
            "@sha256:7bb2aff6b89efe1cb1303c10fc21d579447434ed06649ac9ec05a5e2dbf30ad7")
PROJECT = "vod-auth-audit-unit"
LOCK = PROJECT + "-rehearsal-lock"


def completed(args, stdout=""):
    return subprocess.CompletedProcess(args, 0, stdout, "")


class FakeDocker:
    """Answers the read-only Docker queries of the preflight and records every command."""

    def __init__(self, volumes=(), networks=(), declared_volumes=None, lock_taken=False):
        self.volumes = list(volumes)
        self.networks = list(networks)
        self.lock_taken = lock_taken
        if declared_volumes is None:
            declared_volumes = {"minio_data": {"name": PROJECT + "_minio_data"}}
        self.config = {
            "volumes": declared_volumes,
            "networks": {"vod_internal": {"name": PROJECT + "_vod_internal"}},
        }
        self.commands = []

    def __call__(self, args, **kwargs):
        self.commands.append(list(args))
        if args[:2] == ["docker", "create"] and self.lock_taken:
            return subprocess.CompletedProcess(args, 1, "", "")
        if args[:2] == ["docker", "compose"] and "config" in args:
            return completed(args, json.dumps(self.config))
        if args[:3] == ["docker", "volume", "ls"]:
            # No volume carries the project label: the collisions below are unlabelled.
            labelled = "--filter" in args
            return completed(args, "" if labelled else "\n".join(self.volumes))
        if args[:3] == ["docker", "network", "ls"]:
            return completed(args, "\n".join(self.networks))
        return completed(args)

    def mutating_commands(self):
        mutating = []
        for command in self.commands:
            if "up" in command or "down" in command or command[:3] == ["docker", "volume", "rm"]:
                mutating.append(command)
        return mutating


class UpgradeRehearsalGuardTests(unittest.TestCase):
    def rejected(self, *arguments):
        with patch.object(sys, "argv", [str(SCRIPT), *arguments]), patch("subprocess.run") as subprocess_run, \
                self.assertRaises(SystemExit) as caught:
            runpy.run_path(str(SCRIPT), run_name="__main__")
        subprocess_run.assert_not_called()
        return str(caught.exception)

    def test_refuses_a_project_that_is_not_a_disposable_audit_project(self):
        self.assertEqual(self.rejected("--project", "vod-platform", "--from-image", PREVIOUS),
                         "FAIL storage rehearsal: Use a disposable audit project")

    def test_refuses_a_previous_image_without_a_pinned_silo_digest(self):
        for image in ("docker.io/pgsty/silo:RELEASE.2026-10-26T00-00-00Z",
                      "docker.io/pgsty/silo:latest@sha256:" + "0" * 64,
                      "docker.io/minio/minio:RELEASE.2026-10-26T00-00-00Z@sha256:" + "0" * 64):
            with self.subTest(image=image):
                self.assertEqual(self.rejected("--project", "vod-auth-audit-unit", "--from-image", image),
                                 "FAIL storage rehearsal: Previous image must be a digest-pinned pgsty/silo release")

    def test_refuses_the_currently_pinned_image_as_the_previous_one(self):
        self.assertEqual(self.rejected("--project", "vod-auth-audit-unit", "--from-image", REHEARSAL.SMOKE.IMAGE),
                         "FAIL storage rehearsal: Previous image equals the pinned image")

    def test_refuses_optimized_python_before_any_docker_command(self):
        arguments = [sys.executable, "-O", "-c", OPTIMIZED_RUNNER, str(SCRIPT),
                     "--project", "vod-platform", "--from-image", PREVIOUS]
        result = subprocess.run(arguments, capture_output=True, text=True, timeout=120)
        expected = ("FAIL storage rehearsal: Run without python -O: the guards and checks are assert statements\n"
                    "calls 0\n")
        self.assertEqual(result.stdout, expected)


class UpgradeRehearsalCollisionTests(unittest.TestCase):
    def refused(self, docker):
        # main() changes into the repository root before its Docker queries.
        self.addCleanup(os.chdir, os.getcwd())
        arguments = [str(SCRIPT), "--project", PROJECT, "--from-image", PREVIOUS]
        with patch.object(sys, "argv", arguments), patch("subprocess.run", docker), \
                patch.dict(os.environ), self.assertRaises(SystemExit) as caught:
            runpy.run_path(str(SCRIPT), run_name="__main__")
        self.assertEqual(docker.mutating_commands(), [])
        return str(caught.exception)

    def test_refuses_an_unlabelled_volume_with_the_project_volume_name(self):
        docker = FakeDocker(volumes=["vod-platform_minio_data", PROJECT + "_minio_data"])
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal volume already exists")

    def test_refuses_an_existing_volume_with_a_declared_fixed_name(self):
        docker = FakeDocker(volumes=["shared_media"], declared_volumes={"media": {"name": "shared_media"}})
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal volume already exists")

    def test_refuses_an_existing_backup_or_restore_volume_name(self):
        docker = FakeDocker(volumes=[PROJECT + "_backup_previous"])
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal volume already exists")

    def test_refuses_an_existing_project_network(self):
        docker = FakeDocker(networks=["bridge", PROJECT + "_vod_internal"])
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal network already exists")

    def test_a_second_run_of_the_same_project_stops_at_the_lock(self):
        docker = FakeDocker(lock_taken=True)
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Another rehearsal holds this project; "
                                               "remove its lock container only if none runs")
        self.assertEqual(docker.commands[-1][:4], ["docker", "create", "--name", LOCK])
        self.assertNotIn(["docker", "rm", LOCK], docker.commands)

    def test_a_refused_preflight_releases_the_lock(self):
        docker = FakeDocker(volumes=[PROJECT + "_minio_data"])
        self.refused(docker)
        self.assertEqual(docker.commands.count(["docker", "rm", LOCK]), 1)
        self.assertEqual(docker.commands[-1], ["docker", "rm", LOCK])

    def test_cleanup_removes_only_volumes_created_by_the_run(self):
        created = PROJECT + "_minio_data"
        backup = PROJECT + "_backup_previous"
        unrelated = "vod-platform_minio_data"
        docker = FakeDocker()
        with tempfile.TemporaryDirectory() as directory, patch.object(REHEARSAL, "run", docker):
            rehearsal = REHEARSAL.Rehearsal(PROJECT, PREVIOUS, directory)
            rehearsal.preflight()
            # A declared volume that existed before the run is never removed, even if the preflight missed it.
            rehearsal.volumes_before.add(PROJECT + "_postgres_data")
            rehearsal.compose_volumes.add(PROJECT + "_postgres_data")
            rehearsal.created_volumes.append(backup)
            docker.volumes = [unrelated, created, backup, PROJECT + "_postgres_data"]
            rehearsal.cleanup()
        removed = [command[3] for command in docker.commands if command[:3] == ["docker", "volume", "rm"]]
        self.assertEqual(removed, [backup, created])
        downs = [command for command in docker.commands if "down" in command]
        self.assertEqual(len(downs), 3)
        self.assertTrue(all("--volumes" not in command for command in downs))


SEEDED_OBJECTS = {
    "raw/uploads/asset-a/source.mp4": (41943040, "a" * 64, "etag-3", "2026-12-07T00:00:00Z", "video/mp4"),
    "hls/video-assets/asset-a/attempt-1/master.m3u8": (
        30, "b" * 64, "etag", "2026-12-07T00:00:00Z", "application/vnd.apple.mpegurl"),
    "hls/video-assets/asset-a/attempt-1/720p/segment-0.ts": (
        262144, "c" * 64, "etag", "2026-12-07T00:00:00Z", "video/mp2t"),
    "thumbnails/posters/asset-a.jpg": (65536, "d" * 64, "etag", "2026-12-07T00:00:00Z", "image/jpeg"),
}


class IdentityLosingStore:
    """In-memory storage whose target image drops the backend identity at startup; init then recreates it."""

    def __init__(self):
        self.project = PROJECT
        self.previous_image = PREVIOUS
        self.target_image = REHEARSAL.SMOKE.IMAGE
        self.data_volume = PROJECT + "_minio_data"
        self.base = ["base"]
        self.previous = ["previous"]
        self.restore = ["restore"]
        self.users = {}

    def start(self, compose, expected_commit=None):
        if compose == self.base:
            self.users.pop("backend", None)
        return "silo test build"

    def init_twice(self, compose):
        self.users["backend"] = ("vod-backend", "enabled", "[]")
        self.users["worker"] = ("vod-worker", "enabled", "[]")
        return self.iam(compose)

    def iam(self, compose):
        return {"policies": {}, "attachments": {}, "users": dict(self.users)}

    def objects(self, compose):
        return dict(SEEDED_OBJECTS)

    def snapshot(self, compose):
        return {"objects": self.objects(compose), "iam": self.iam(compose)}

    def client(self, compose, script):
        return ""

    def probes(self, compose):
        return None

    def memory_peak(self, compose):
        return "unavailable"

    def copy_volume(self, source, destination, image):
        return 64, 1024


def fake_compose(args, **kwargs):
    if "config" in args:
        image = PREVIOUS if args[0] == "previous" else REHEARSAL.SMOKE.IMAGE
        services = {"minio": {"image": image}, "minio-init": {"image": image, "environment": {}}}
        return completed(args, json.dumps({"services": services}))
    return completed(args)


HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
OBJECT_PATH = "vod-raw/uploads/asset-a/source.mp4"
# A stand-in `mc` for the generated content script: READ_COMMAND answers `mc cat`, and `mc --json stat` prints
# a content type. Other calls, such as `mc alias set`, succeed silently.
FAKE_MC = """mc() {
  case "$1" in
    cat) READ_COMMAND;;
    --json) printf '{"metadata":{"Content-Type":"video/mp4"}}\\n';;
  esac
}
"""


class UpgradeRehearsalObjectContentTests(unittest.TestCase):
    def run_content_script(self, read):
        shell = shutil.which("sh")
        if shell is None:
            self.skipTest("No POSIX shell on this host")
        with tempfile.TemporaryDirectory() as directory:
            scratch = Path(directory, "object").as_posix()
            fake_mc = FAKE_MC.replace("READ_COMMAND", read)
            script = fake_mc + REHEARSAL.content_script([OBJECT_PATH], scratch=scratch)
            return subprocess.run([shell, "-ec", script], capture_output=True, text=True, timeout=60)

    def test_a_failed_object_read_stops_the_content_script(self):
        self.assertNotEqual(self.run_content_script("return 1").returncode, 0)

    def test_a_downloaded_object_yields_its_hash_size_and_type(self):
        result = self.run_content_script("printf hello")
        self.assertEqual(result.returncode, 0)
        manifest = REHEARSAL.object_manifest({OBJECT_PATH: (5, "etag", "modified")}, result.stdout)
        self.assertEqual(manifest, {OBJECT_PATH: (5, HELLO_SHA256, "etag", "modified", "video/mp4")})

    def test_a_short_download_does_not_match_the_listing(self):
        empty_sha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        output = (f"OBJECT {OBJECT_PATH}\n{empty_sha256}  /tmp/object\nBYTES 0\n"
                  '{"metadata":{"Content-Type":"video/mp4"}}\n')
        with self.assertRaisesRegex(AssertionError, "^Downloaded object size differs from its listing$"):
            REHEARSAL.object_manifest({OBJECT_PATH: (10, "etag", "modified")}, output)


class UpgradeRehearsalOrderTests(unittest.TestCase):
    def test_upgrade_state_is_compared_before_init_can_recreate_it(self):
        with patch.object(REHEARSAL, "run", fake_compose), \
                patch.object(REHEARSAL.SMOKE, "validate_config"), \
                patch.object(REHEARSAL.SMOKE, "verify_artifacts"), \
                patch.object(REHEARSAL, "validate_seeded_iam"), \
                patch.dict(os.environ, {"REHEARSAL_RETIRED_KEY": "retired"}), \
                contextlib.redirect_stdout(io.StringIO()), \
                self.assertRaisesRegex(AssertionError, "^Upgrade changed the IAM state$"):
            REHEARSAL.rehearse(IdentityLosingStore())


class UpgradeRehearsalRunbookTests(unittest.TestCase):
    def test_restore_overlay_is_the_runbook_example(self):
        runbook = RUNBOOK.read_text(encoding="utf-8")
        section = runbook.split("## Object Storage Backup and Restore", 1)[1]
        examples = re.findall(r"```yaml\n(.*?)```", section, flags=re.DOTALL)
        self.assertIn(REHEARSAL.RESTORE_OVERLAY, examples)

    def test_previous_override_pins_both_storage_services(self):
        override = REHEARSAL.PREVIOUS_OVERRIDE.format(image=PREVIOUS)
        self.assertEqual(override.count("image: " + PREVIOUS), 2)
        self.assertIn("  minio:\n", override)
        self.assertIn("  minio-init:\n", override)


if __name__ == "__main__":
    unittest.main()
