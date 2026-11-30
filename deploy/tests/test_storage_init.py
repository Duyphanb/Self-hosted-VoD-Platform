"""Exercise init's real shell/stdin protocol without Docker or storage access."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


REPOSITORY = Path(__file__).resolve().parents[2]
SHELL = shutil.which("sh")
if SHELL is None:
    git_shell = Path("C:/Program Files/Git/bin/sh.exe")
    SHELL = str(git_shell) if git_shell.exists() else None


@unittest.skipUnless(SHELL, "POSIX shell is required for init protocol tests")
class StorageInitProtocolTests(unittest.TestCase):
    def execute(self, failed_step="", root_input_mutation=None, auth_attempts=None):
        with tempfile.TemporaryDirectory(prefix=".storage-init-test-", dir=REPOSITORY / "deploy/tests") as directory:
            temporary = Path(directory)
            # Keep all files created by the real script inside this test fixture.
            source = (REPOSITORY / "deploy/minio-init.sh").read_text(encoding="utf-8")
            if root_input_mutation is not None:
                original = 'until printf \'%s\\n%s\\n\' "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" |'
                mutations = {
                    "wrong-access": 'printf \'%s\\n%s\\n\' "fixture-wrong-root" "$MINIO_SECRET_KEY"',
                    "swapped": 'printf \'%s\\n%s\\n\' "$MINIO_SECRET_KEY" "$MINIO_ACCESS_KEY"',
                    "missing-secret": 'printf \'%s\\n\' "$MINIO_ACCESS_KEY"',
                    "extra-line": 'printf \'%s\\n%s\\n%s\\n\' "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" "extra"',
                    "extra-unterminated": 'printf \'%s\\n%s\\n%s\' "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" "extra"',
                }
                self.assertEqual(source.count(original), 1, "Root stdin mutation target changed")
                source = source.replace(original, "until " + mutations[root_input_mutation] + " |")
            script = temporary / "init.sh"
            script.write_text(source.replace("/tmp/", temporary.as_posix() + "/"), encoding="utf-8", newline="\n")
            executable = temporary / "mc"
            executable.write_text('''#!/bin/sh
set -eu
for argument in "$@"; do
 case "$argument" in "$MINIO_SECRET_KEY"|"$MINIO_BACKEND_SECRET_KEY"|"$MINIO_WORKER_SECRET_KEY") exit 70;; esac
done
case "$1 $2 $3" in
 'alias set local')
  printf . >> "$AUDIT/alias-attempts"
  [ "$#" = 4 ] || exit 72
  IFS= read -r access || exit 73
  IFS= read -r secret || exit 74
  extra=''
  if IFS= read -r extra || [ -n "$extra" ]; then exit 75; fi
  [ "$access" = "$MINIO_ACCESS_KEY" ] || exit 76
  [ "$secret" = "$MINIO_SECRET_KEY" ] || exit 77
  printf alias >> "$AUDIT/protocol"
  ;;
 'admin user add')
  [ "$#" = 5 ]
  IFS= read -r secret
  case "$5" in
   "$MINIO_BACKEND_ACCESS_KEY") [ "$secret" = "$MINIO_BACKEND_SECRET_KEY" ]; [ "$FAIL_STEP" != backend ];;
   "$MINIO_WORKER_ACCESS_KEY") [ "$secret" = "$MINIO_WORKER_SECRET_KEY" ]; [ "$FAIL_STEP" != worker ];;
   *) exit 71;;
  esac
  printf user >> "$AUDIT/protocol"
  ;;
 'admin policy create') cp "$6" "$AUDIT/$5.json" ;;
esac
''', encoding="utf-8", newline="\n")
            executable.chmod(0o755)
            # A recording sleep keeps the real retry loop fast and counts its waits.
            sleeper = temporary / "sleep"
            sleeper.write_text('#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$AUDIT/sleeps"\n', encoding="utf-8", newline="\n")
            sleeper.chmod(0o755)
            environment = dict(os.environ, PATH=str(temporary) + os.pathsep + os.environ["PATH"],
                               AUDIT=temporary.as_posix(), FAIL_STEP=failed_step,
                               MINIO_ACCESS_KEY="fixture-root", MINIO_SECRET_KEY="fixture-root-secret",
                               MINIO_BACKEND_ACCESS_KEY="fixture-backend", MINIO_BACKEND_SECRET_KEY="fixture-backend-secret",
                               MINIO_WORKER_ACCESS_KEY="fixture-worker", MINIO_WORKER_SECRET_KEY="fixture-worker-secret",
                               MINIO_BUCKET_RAW="vod-raw", MINIO_BUCKET_HLS="vod-hls", MINIO_BUCKET_THUMBNAILS="vod-thumbnails")
            environment.pop("MINIO_INIT_AUTH_ATTEMPTS", None)
            if auth_attempts is not None:
                environment["MINIO_INIT_AUTH_ATTEMPTS"] = auth_attempts
            result = subprocess.run([SHELL, str(script)], env=environment, capture_output=True, text=True,
                                    encoding="utf-8", timeout=60)
            policies = {name: json.loads((temporary / (name + ".json")).read_text())
                        for name in ("vod-backend", "vod-worker") if (temporary / (name + ".json")).exists()}
            protocol = (temporary / "protocol").read_text() if (temporary / "protocol").exists() else ""
            attempts_file = temporary / "alias-attempts"
            sleeps_file = temporary / "sleeps"
            self.alias_attempts = len(attempts_file.read_text()) if attempts_file.exists() else 0
            self.sleeps = sleeps_file.read_text().splitlines() if sleeps_file.exists() else []
            for name in ("MINIO_SECRET_KEY", "MINIO_BACKEND_SECRET_KEY", "MINIO_WORKER_SECRET_KEY"):
                self.assertNotIn(environment[name], result.stdout + result.stderr)
            return result, protocol, policies

    def test_init_uses_stdin_for_all_secrets_and_installs_scoped_policies(self):
        result, protocol, policies = self.execute()
        self.assertEqual(result.returncode, 0, "Init protocol fixture failed")
        self.assertEqual(protocol, "aliasuseruser")
        self.assertEqual(set(policies), {"vod-backend", "vod-worker"})
        for policy in policies.values():
            deny = [statement for statement in policy["Statement"] if statement["Effect"] == "Deny"]
            self.assertEqual(deny, [{"Effect": "Deny", "Action": ["admin:CreateServiceAccount", "admin:ChangeMyPassword"]}])
            for statement in policy["Statement"]:
                for resource in statement.get("Resource", []):
                    self.assertIn("/", resource, "Bare bucket ARN must not be granted")
                self.assertNotIn("s3:ListBucket", statement["Action"])

    def test_provisioning_failure_names_the_step_without_secrets(self):
        result, _, _ = self.execute("backend")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Storage initialization failed: backend user provisioning", result.stderr)

    # A protocol failure needs one attempt; the retry budget has its own tests below.
    def test_wrong_root_access_key_is_rejected(self):
        result, protocol, policies = self.execute(root_input_mutation="wrong-access", auth_attempts="1")
        self.assertNotEqual(result.returncode, 0, "Wrong root access key must fail the stdin protocol")
        self.assertEqual(protocol, "")
        self.assertEqual(policies, {})
        self.assertIn("Storage initialization failed: authentication or endpoint unavailable", result.stderr)

    def test_swapped_root_access_and_secret_are_rejected(self):
        result, protocol, _ = self.execute(root_input_mutation="swapped", auth_attempts="1")
        self.assertNotEqual(result.returncode, 0, "Swapped root credentials must fail the stdin protocol")
        self.assertEqual(protocol, "")

    def test_root_alias_stdin_requires_exactly_two_complete_lines(self):
        for mutation in ("missing-secret", "extra-line", "extra-unterminated"):
            with self.subTest(mutation=mutation):
                result, protocol, _ = self.execute(root_input_mutation=mutation, auth_attempts="1")
                self.assertNotEqual(result.returncode, 0, "Root alias stdin must contain exactly two lines")
                self.assertEqual(protocol, "")

    # ADR-004 bounds authentication at 60 attempts, two seconds apart; #285 lets a check only lower it.
    def test_rejected_credentials_stop_after_sixty_attempts_two_seconds_apart(self):
        result, protocol, _ = self.execute(root_input_mutation="wrong-access")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Storage initialization failed: authentication or endpoint unavailable", result.stderr)
        self.assertEqual(protocol, "")
        self.assertEqual(self.alias_attempts, 60)
        self.assertEqual(self.sleeps, ["2"] * 59)

    def test_a_lower_budget_shortens_the_same_bounded_failure(self):
        result, protocol, _ = self.execute(root_input_mutation="wrong-access", auth_attempts="2")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Storage initialization failed: authentication or endpoint unavailable", result.stderr)
        self.assertEqual(protocol, "")
        self.assertEqual(self.alias_attempts, 2)
        self.assertEqual(self.sleeps, ["2"])

    def test_budgets_from_one_to_sixty_and_an_empty_value_are_accepted(self):
        for value in ("1", "60", ""):
            with self.subTest(value=value):
                result, protocol, _ = self.execute(auth_attempts=value)
                self.assertEqual(result.returncode, 0, "Init protocol fixture failed")
                self.assertEqual(protocol, "aliasuseruser")

    def test_an_invalid_or_raised_budget_fails_before_authentication(self):
        for value in ("0", "61", "600", "-1", "1.5", " 2", "2 ", "abc", "99999999999999999999"):
            with self.subTest(value=value):
                result, protocol, _ = self.execute(auth_attempts=value)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Storage initialization failed: configuration validation", result.stderr)
                self.assertEqual(self.alias_attempts, 0)
                self.assertEqual(protocol, "")


if __name__ == "__main__":
    unittest.main()
