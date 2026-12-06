"""Check the upgrade rehearsal's guards and its runbook overlay without Docker or network access."""
import importlib.util
from pathlib import Path
import re
import runpy
import sys
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("storage-upgrade-rehearsal.py").resolve()
RUNBOOK = Path(__file__).resolve().parents[2] / "docs" / "deployment" / "README.md"
SPEC = importlib.util.spec_from_file_location("upgrade_rehearsal", SCRIPT)
REHEARSAL = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(REHEARSAL)
PREVIOUS = ("docker.io/pgsty/silo:RELEASE.2026-10-26T00-00-00Z"
            "@sha256:7bb2aff6b89efe1cb1303c10fc21d579447434ed06649ac9ec05a5e2dbf30ad7")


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
