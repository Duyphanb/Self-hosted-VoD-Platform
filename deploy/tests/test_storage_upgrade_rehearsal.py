"""Check the upgrade rehearsal's guards and its runbook overlay without Docker or network access."""
import argparse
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
# Tests that need predictable resource names fix the run ID; each run's Compose project is `<project>-<run ID>`.
RUN_ID = "0123456789abcdef"
RUN_PROJECT = PROJECT + "-" + RUN_ID


def completed(args, stdout=""):
    return subprocess.CompletedProcess(args, 0, stdout, "")


def failed(args):
    return subprocess.CompletedProcess(args, 1, "", "")


class FakeDocker:
    """Answers the Docker queries of the preflight, cleanup and audit, and records every command.

    `owned` lists the IDs that carry the run label; no resource carries the Compose project label, so the
    collisions in these tests are unlabelled.
    """

    def __init__(self, volumes=(), networks=(), declared_volumes=None, lock_taken=False, lock_left=False,
                 appears_on_create=(), listing_fails=False, lock_listing_fails=False):
        self.volumes = list(volumes)
        self.networks = list(networks)
        self.lock_taken = lock_taken
        self.lock_left = lock_left
        # Names another command creates between the run's existence check and its `docker volume create`.
        self.appears_on_create = set(appears_on_create)
        # Failures of the run-label listings and of the lock listing by name, respectively.
        self.listing_fails = listing_fails
        self.lock_listing_fails = lock_listing_fails
        self.owned = {"container": [], "network": [], "volume": []}
        # Predicates for commands that time out once, as a stalled Docker CLI does.
        self.time_out_once = []
        if declared_volumes is None:
            declared_volumes = {"minio_data": {"name": RUN_PROJECT + "_minio_data"}}
        self.config = {
            "volumes": declared_volumes,
            "networks": {"vod_internal": {"name": RUN_PROJECT + "_vod_internal"}},
        }
        self.commands = []

    def __call__(self, args, **kwargs):
        self.commands.append(list(args))
        filter_value = args[args.index("--filter") + 1] if "--filter" in args else ""
        run_filter = filter_value.startswith("label=vod.storage-rehearsal.run=")
        project_filter = filter_value.startswith("label=com.docker.compose.project=")
        if args[:2] == ["docker", "create"] and self.lock_taken:
            return failed(args)
        if args[:2] == ["docker", "compose"] and "config" in args:
            return completed(args, json.dumps(self.config))
        if args[:3] == ["docker", "volume", "inspect"]:
            return completed(args) if args[3] in self.volumes else failed(args)
        if args[:3] == ["docker", "volume", "create"]:
            name = args[-1]
            # Docker returns an existing volume unchanged, without the requested label.
            if name not in self.volumes and name not in self.appears_on_create:
                self.owned["volume"].append(name)
            self.volumes.append(name)
            return completed(args, name)
        if args[:2] == ["docker", "run"] and args[-2:] == ["-A", "/volume"]:
            # The top-level listing of a copied storage volume.
            return completed(args, ".minio.sys\n")
        if args[:2] == ["docker", "ps"]:
            if filter_value == "name=^/" + LOCK + "$":
                if self.lock_listing_fails:
                    return failed(args)
                return completed(args, "lock-container-id" if self.lock_left else "")
            if self.listing_fails and run_filter:
                return failed(args)
            return completed(args, "\n".join(self.owned["container"]) if run_filter else "")
        if args[:3] == ["docker", "volume", "ls"]:
            if run_filter:
                return completed(args, "\n".join(self.owned["volume"]))
            return completed(args, "" if project_filter else "\n".join(self.volumes))
        if args[:3] == ["docker", "network", "ls"]:
            return completed(args, "\n".join(self.owned["network"] if run_filter else self.networks))
        return completed(args)

    def as_run(self, args, *, timeout=240, check=True):
        """Stand in for the scripts' `run` helper, including its failure on a non-zero exit when checked."""
        for predicate in list(self.time_out_once):
            if predicate(args):
                self.time_out_once.remove(predicate)
                self.commands.append(list(args))
                raise subprocess.TimeoutExpired(args, timeout)
        result = self(args)
        if check and result.returncode:
            raise REHEARSAL.SMOKE.SmokeCommandError("Storage smoke command failed (output withheld): " + args[0])
        return result

    def mutating_commands(self):
        """Every command that starts, stops or removes something, except the release of the run's own lock."""
        mutating = []
        for command in self.commands:
            removes = command[:2] == ["docker", "rm"] or command[1:3] in (["volume", "rm"], ["network", "rm"])
            if "up" in command or "down" in command or removes:
                if command != ["docker", "rm", "--volumes", LOCK]:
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
                patch("secrets.token_hex", return_value=RUN_ID), \
                patch.dict(os.environ), self.assertRaises(SystemExit) as caught:
            runpy.run_path(str(SCRIPT), run_name="__main__")
        self.assertEqual(docker.mutating_commands(), [])
        return str(caught.exception)

    def test_refuses_an_unlabelled_volume_with_the_project_volume_name(self):
        docker = FakeDocker(volumes=["vod-platform_minio_data", RUN_PROJECT + "_minio_data"])
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal volume already exists")

    def test_refuses_an_existing_volume_with_a_declared_fixed_name(self):
        docker = FakeDocker(volumes=["shared_media"], declared_volumes={"media": {"name": "shared_media"}})
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal volume already exists")

    def test_refuses_an_existing_backup_or_restore_volume_name(self):
        docker = FakeDocker(volumes=[RUN_PROJECT + "_backup_previous"])
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal volume already exists")

    def test_refuses_an_existing_project_network(self):
        docker = FakeDocker(networks=["bridge", RUN_PROJECT + "_vod_internal"])
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Rehearsal network already exists")

    def test_a_second_run_of_the_same_project_stops_at_the_lock(self):
        docker = FakeDocker(lock_taken=True)
        self.assertEqual(self.refused(docker), "FAIL storage rehearsal: Another rehearsal holds this project; "
                                               "remove its lock container only if none runs")
        self.assertEqual(docker.commands[-1][:4], ["docker", "create", "--name", LOCK])
        self.assertNotIn(["docker", "rm", "--volumes", LOCK], docker.commands)

    def test_a_refused_preflight_releases_the_lock(self):
        docker = FakeDocker(volumes=[RUN_PROJECT + "_minio_data"])
        self.refused(docker)
        self.assertEqual(docker.commands.count(["docker", "rm", "--volumes", LOCK]), 1)
        self.assertEqual(docker.commands[-1], ["docker", "rm", "--volumes", LOCK])

    def test_the_lock_mounts_a_tmpfs_over_the_declared_data_volume(self):
        docker = FakeDocker(volumes=[RUN_PROJECT + "_minio_data"])
        self.refused(docker)
        create = [command for command in docker.commands if command[:2] == ["docker", "create"]]
        self.assertEqual(len(create), 1)
        self.assertIn("type=tmpfs,destination=/data", create[0])


class UpgradeRehearsalOwnershipTests(unittest.TestCase):
    def prepared(self, docker, directory):
        with patch.object(REHEARSAL, "run", docker.as_run), patch("secrets.token_hex", return_value=RUN_ID):
            rehearsal = REHEARSAL.Rehearsal(PROJECT, PREVIOUS, directory)
            rehearsal.preflight()
        return rehearsal

    def test_every_compose_command_labels_the_run_and_the_preflight_does_not(self):
        declared_volumes = {
            "minio_data": {"name": RUN_PROJECT + "_minio_data"},
            "postgres_data": {"name": RUN_PROJECT + "_postgres_data"},
        }
        docker = FakeDocker(declared_volumes=declared_volumes)
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
            owner = json.loads(rehearsal.owner_file.read_text(encoding="utf-8"))
        label_key, label_value = rehearsal.run_label.split("=", 1)
        labels = {label_key: label_value}
        self.assertEqual(owner["services"], {"minio": {"labels": labels}, "minio-init": {"labels": labels}})
        # The run creates the data volume itself, so Compose must not create or adopt one.
        self.assertEqual(owner["volumes"], {
            "minio_data": {"external": True, "name": RUN_PROJECT + "_minio_data"},
            "postgres_data": {"labels": labels},
        })
        self.assertEqual(owner["networks"], {"vod_internal": {"labels": labels}})
        for compose in (rehearsal.base, rehearsal.previous, rehearsal.restore):
            self.assertEqual(compose[-2:], ["-f", str(rehearsal.owner_file)])
        config = [command for command in docker.commands if "config" in command]
        self.assertNotIn(str(rehearsal.owner_file), config[0])

    def test_each_run_gets_its_own_label_and_compose_project(self):
        with tempfile.TemporaryDirectory() as directory:
            first = REHEARSAL.Rehearsal(PROJECT, PREVIOUS, directory)
            second = REHEARSAL.Rehearsal(PROJECT, PREVIOUS, directory)
        self.assertNotEqual(first.run_label, second.run_label)
        self.assertNotEqual(first.project, second.project)
        for rehearsal in (first, second):
            run_id = rehearsal.run_label.split("=", 1)[1]
            self.assertEqual(rehearsal.project, PROJECT + "-" + run_id)
            self.assertEqual(rehearsal.data_volume, rehearsal.project + "_minio_data")
            for compose in (rehearsal.repository, rehearsal.base, rehearsal.previous, rehearsal.restore):
                self.assertEqual(compose[2:4], ["-p", rehearsal.project])

    def test_volume_copy_helpers_carry_the_run_label(self):
        docker = FakeDocker()
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
            with patch.object(REHEARSAL, "run", docker.as_run):
                rehearsal.copy_volume(rehearsal.data_volume, RUN_PROJECT + "_backup_previous", PREVIOUS)
        helpers = [command for command in docker.commands if command[:2] == ["docker", "run"]]
        self.assertEqual(len(helpers), 4)
        for command in helpers:
            self.assertEqual(command[2:5], ["--rm", "--label", rehearsal.run_label])

    def test_a_failed_run_reports_what_cleanup_left(self):
        docker = FakeDocker()
        # The volume removal does not take effect, as when a stalled helper still mounts the volume.
        docker.owned["volume"] = [RUN_PROJECT + "_backup_previous"]
        arguments = argparse.Namespace(project=PROJECT, from_image=PREVIOUS)
        errors = io.StringIO()
        with patch.object(REHEARSAL, "run", docker.as_run), patch("secrets.token_hex", return_value=RUN_ID), \
                patch.object(REHEARSAL, "rehearse", side_effect=RuntimeError("copy timed out")), \
                contextlib.redirect_stderr(errors), self.assertRaisesRegex(RuntimeError, "^copy timed out$"):
            REHEARSAL.rehearse_reserved(arguments)
        warning = "WARN rehearsal cleanup left volume with label vod.storage-rehearsal.run=" + RUN_ID + "\n"
        self.assertEqual(errors.getvalue(), warning)
        self.assertIn(["docker", "volume", "rm", RUN_PROJECT + "_backup_previous"], docker.commands)

    def test_a_docker_timeout_does_not_stop_cleanup_or_hide_the_run_error(self):
        docker = FakeDocker()
        docker.owned["volume"] = [RUN_PROJECT + "_backup_previous"]

        def run_container_listing(args):
            return args[:2] == ["docker", "ps"] and args[-1] == "label=vod.storage-rehearsal.run=" + RUN_ID

        def volume_removal(args):
            return args[:3] == ["docker", "volume", "rm"]

        docker.time_out_once = [run_container_listing, volume_removal]
        arguments = argparse.Namespace(project=PROJECT, from_image=PREVIOUS)
        errors = io.StringIO()
        with patch.object(REHEARSAL, "run", docker.as_run), patch("secrets.token_hex", return_value=RUN_ID), \
                patch.object(REHEARSAL, "rehearse", side_effect=RuntimeError("copy timed out")), \
                contextlib.redirect_stderr(errors), self.assertRaisesRegex(RuntimeError, "^copy timed out$"):
            REHEARSAL.rehearse_reserved(arguments)
        run_filter = "label=vod.storage-rehearsal.run=" + RUN_ID
        self.assertIn(["docker", "network", "ls", "-q", "--filter", run_filter], docker.commands)
        self.assertIn(["docker", "volume", "rm", RUN_PROJECT + "_backup_previous"], docker.commands)
        warning = "WARN rehearsal cleanup left volume with label " + "vod.storage-rehearsal.run=" + RUN_ID + "\n"
        self.assertEqual(errors.getvalue(), warning)

    def test_a_lock_release_timeout_warns_without_raising(self):
        def stalled(args, **kwargs):
            raise subprocess.TimeoutExpired(args, 240)

        errors = io.StringIO()
        with patch.object(REHEARSAL, "run", stalled), contextlib.redirect_stderr(errors):
            REHEARSAL.release_project(LOCK)
        self.assertEqual(errors.getvalue(), "WARN rehearsal lock container " + LOCK + " could not be removed\n")

    def test_a_failed_lock_removal_warns_without_raising(self):
        def refused_removal(args, **kwargs):
            return failed(args)

        errors = io.StringIO()
        with patch.object(REHEARSAL, "run", refused_removal), contextlib.redirect_stderr(errors):
            REHEARSAL.release_project(LOCK)
        self.assertEqual(errors.getvalue(), "WARN rehearsal lock container " + LOCK + " could not be removed\n")

    def test_a_removed_lock_is_silent(self):
        def removal(args, **kwargs):
            return completed(args, LOCK)

        errors = io.StringIO()
        with patch.object(REHEARSAL, "run", removal), contextlib.redirect_stderr(errors):
            REHEARSAL.release_project(LOCK)
        self.assertEqual(errors.getvalue(), "")

    def test_a_failed_cleanup_listing_is_reported_as_unverified(self):
        docker = FakeDocker()
        arguments = argparse.Namespace(project=PROJECT, from_image=PREVIOUS)
        errors = io.StringIO()

        def fail_after_the_preflight(rehearsal):
            docker.listing_fails = True
            raise RuntimeError("copy timed out")

        with patch.object(REHEARSAL, "run", docker.as_run), patch("secrets.token_hex", return_value=RUN_ID), \
                patch.object(REHEARSAL, "rehearse", side_effect=fail_after_the_preflight), \
                contextlib.redirect_stderr(errors), self.assertRaisesRegex(RuntimeError, "^copy timed out$"):
            REHEARSAL.rehearse_reserved(arguments)
        warning = ("WARN rehearsal cleanup left container (listing failed) with label vod.storage-rehearsal.run="
                   + RUN_ID + "\n")
        self.assertEqual(errors.getvalue(), warning)

    def test_created_volumes_carry_the_run_label(self):
        docker = FakeDocker()
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
            with patch.object(REHEARSAL, "run", docker.as_run):
                rehearsal.prepare_data_volume()
                rehearsal.create_volume(RUN_PROJECT + "_backup_previous")
        for name in (RUN_PROJECT + "_minio_data", RUN_PROJECT + "_backup_previous"):
            self.assertIn(["docker", "volume", "create", "--label", rehearsal.run_label, name], docker.commands)
        self.assertEqual(rehearsal.created_volumes, [RUN_PROJECT + "_minio_data", RUN_PROJECT + "_backup_previous"])

    def test_a_volume_that_appears_before_its_creation_is_refused(self):
        docker = FakeDocker(appears_on_create=[RUN_PROJECT + "_minio_data"])
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
            with patch.object(REHEARSAL, "run", docker.as_run), \
                    self.assertRaisesRegex(AssertionError, "^Rehearsal volume already exists$"):
                rehearsal.prepare_data_volume()
        self.assertEqual(rehearsal.created_volumes, [])
        self.assertEqual(docker.mutating_commands(), [])

    def test_cleanup_removes_only_resources_with_the_run_label(self):
        docker = FakeDocker()
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
            # A volume that appeared under a declared name after the preflight does not carry the run label.
            docker.volumes = ["vod-platform_minio_data", RUN_PROJECT + "_minio_data", RUN_PROJECT + "_postgres_data"]
            docker.owned = {
                "container": ["minio-container"],
                "network": ["internal-network"],
                "volume": [RUN_PROJECT + "_minio_data", RUN_PROJECT + "_backup_previous"],
            }
            with patch.object(REHEARSAL, "run", docker.as_run):
                rehearsal.cleanup()
        self.assertEqual(docker.mutating_commands(), [
            ["docker", "rm", "--force", "--volumes", "minio-container"],
            ["docker", "network", "rm", "internal-network"],
            ["docker", "volume", "rm", RUN_PROJECT + "_minio_data"],
            ["docker", "volume", "rm", RUN_PROJECT + "_backup_previous"],
        ])
        queries = [command for command in docker.commands if "--filter" in command]
        self.assertTrue(all(command[-1] == "label=" + rehearsal.run_label for command in queries[-3:]))

    def test_the_audit_fails_when_a_listing_fails(self):
        docker = FakeDocker()
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
        docker.listing_fails = True
        with patch.object(REHEARSAL, "run", docker.as_run), contextlib.redirect_stdout(io.StringIO()) as output, \
                self.assertRaises(REHEARSAL.SMOKE.SmokeCommandError):
            REHEARSAL.audit_cleanup(rehearsal, LOCK)
        self.assertNotIn("PASS", output.getvalue())

    def test_the_audit_fails_when_the_lock_listing_fails(self):
        docker = FakeDocker(lock_listing_fails=True)
        with tempfile.TemporaryDirectory() as directory:
            rehearsal = self.prepared(docker, directory)
        with patch.object(REHEARSAL, "run", docker.as_run), contextlib.redirect_stdout(io.StringIO()) as output, \
                self.assertRaises(REHEARSAL.SMOKE.SmokeCommandError):
            REHEARSAL.audit_cleanup(rehearsal, LOCK)
        self.assertNotIn("PASS", output.getvalue())

    def test_the_audit_reports_a_left_lock_or_owned_resource(self):
        cases = (
            ({"lock_left": True}, None, "^Rehearsal lock left behind$"),
            ({}, ("volume", RUN_PROJECT + "_minio_data"), "^Rehearsal volume left behind$"),
            ({}, ("container", "minio-container"), "^Rehearsal container left behind$"),
        )
        for options, leftover, message in cases:
            with self.subTest(message=message):
                docker = FakeDocker(**options)
                with tempfile.TemporaryDirectory() as directory:
                    rehearsal = self.prepared(docker, directory)
                if leftover is not None:
                    docker.owned[leftover[0]] = [leftover[1]]
                with patch.object(REHEARSAL, "run", docker.as_run), contextlib.redirect_stdout(io.StringIO()), \
                        self.assertRaisesRegex(AssertionError, message):
                    REHEARSAL.audit_cleanup(rehearsal, LOCK)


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
        self.data_volume = RUN_PROJECT + "_minio_data"
        self.base = ["base"]
        self.previous = ["previous"]
        self.restore = ["restore"]
        self.users = {}
        self.events = []

    def start(self, compose, expected_commit=None):
        self.events.append("start " + compose[0])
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

    def prepare_data_volume(self):
        self.events.append("prepare data volume")

    def owned(self, kind, check=False):
        return [kind + "-with-the-run-label"]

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


class UnlabelledStore(IdentityLosingStore):
    """A store whose Compose run did not apply the run label to its containers and networks."""

    def owned(self, kind, check=False):
        return []


class UpgradeRehearsalOrderTests(unittest.TestCase):
    def rehearsal_failure(self, store, message):
        with patch.object(REHEARSAL, "run", fake_compose), \
                patch.object(REHEARSAL.SMOKE, "validate_config"), \
                patch.object(REHEARSAL.SMOKE, "verify_artifacts"), \
                patch.object(REHEARSAL, "validate_seeded_iam"), \
                patch.dict(os.environ, {"REHEARSAL_RETIRED_KEY": "retired"}), \
                contextlib.redirect_stdout(io.StringIO()), \
                self.assertRaisesRegex(AssertionError, message):
            REHEARSAL.rehearse(store)

    def test_upgrade_state_is_compared_before_init_can_recreate_it(self):
        self.rehearsal_failure(IdentityLosingStore(), "^Upgrade changed the IAM state$")

    def test_the_run_creates_its_data_volume_before_compose_starts(self):
        store = IdentityLosingStore()
        self.rehearsal_failure(store, "^Upgrade changed the IAM state$")
        self.assertEqual(store.events[:2], ["prepare data volume", "start previous"])

    def test_unlabelled_compose_resources_stop_the_rehearsal(self):
        self.rehearsal_failure(UnlabelledStore(), "^Compose did not apply the run label$")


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
