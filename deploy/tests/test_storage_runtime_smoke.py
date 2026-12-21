"""Exercise the real smoke entrypoint's safe failure diagnostics, without Docker/network."""
import ast
import json
import importlib.util
import os
from pathlib import Path
import runpy
import subprocess
import sys
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("storage-runtime-smoke.py").resolve()
SENSITIVE = "fixture-sensitive-command-output"
SPEC = importlib.util.spec_from_file_location("runtime_smoke", SCRIPT)
SMOKE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SMOKE)
# Runs a script under `python -O` with every subprocess call refused, then prints the exit message and call count.
OPTIMIZED_RUNNER = """
import runpy
import subprocess
import sys

calls = []


def refuse(args, **kwargs):
    calls.append(args)
    raise RuntimeError("Docker must not be called")


subprocess.run = refuse
sys.argv = sys.argv[1:]
try:
    runpy.run_path(sys.argv[0], run_name="__main__")
except SystemExit as error:
    print(error)
print("calls", len(calls))
"""


class StorageFailureDiagnosticsTests(unittest.TestCase):
    def failure(self, **mock_options):
        original_directory = Path.cwd()
        try:
            with patch.object(sys, "argv", [str(SCRIPT), "--project", "vod-auth-audit-unit"]), \
                    patch("subprocess.run", **mock_options), self.assertRaises(SystemExit) as caught:
                runpy.run_path(str(SCRIPT), run_name="__main__")
            result = str(caught.exception)
            self.assertNotIn(SENSITIVE, result)
            return result
        finally:
            os.chdir(original_directory)

    def test_assertion_names_the_failed_check_without_dumping_config(self):
        config = {"services": {"minio": {"image": "untrusted", "environment": {"MINIO_ROOT_PASSWORD": SENSITIVE}},
                               "minio-init": {"image": "another-image"}}}
        result = subprocess.CompletedProcess(["docker"], 0, stdout=json.dumps(config), stderr="")
        self.assertEqual(self.failure(return_value=result), "FAIL storage smoke: Storage image pin mismatch")

    def test_own_command_error_names_tool_but_withholds_its_output(self):
        result = subprocess.CompletedProcess(["docker"], 1, stdout=SENSITIVE, stderr=SENSITIVE)
        self.assertEqual(self.failure(return_value=result),
                         "FAIL storage smoke: Storage smoke command failed (output withheld): docker")

    def test_refuses_optimized_python_before_any_docker_command(self):
        arguments = [sys.executable, "-O", "-c", OPTIMIZED_RUNNER, str(SCRIPT), "--project", "vod-platform"]
        result = subprocess.run(arguments, capture_output=True, text=True, timeout=120)
        expected = ("FAIL storage smoke: Run without python -O: the guards and checks are assert statements\n"
                    "calls 0\n")
        self.assertEqual(result.stdout, expected)

    def test_unexpected_exceptions_withhold_payload_and_command(self):
        for error in (ValueError(SENSITIVE), RuntimeError(SENSITIVE),
                      subprocess.TimeoutExpired(["docker", SENSITIVE], 1)):
            with self.subTest(kind=type(error).__name__):
                self.assertEqual(self.failure(side_effect=error), "FAIL storage smoke: " + type(error).__name__)

    def test_every_assertion_message_is_a_fixed_string(self):
        for node in ast.walk(ast.parse(SCRIPT.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Assert):
                self.assertIsInstance(node.msg, ast.Constant)
                self.assertIsInstance(node.msg.value, str)

    def test_script_failure_relays_only_known_fixed_check_labels(self):
        result = subprocess.CompletedProcess(["docker"], 1, stdout=SENSITIVE,
                                             stderr="SMOKE_CHECK:force-delete-exact-attempt\n" + SENSITIVE)
        with self.assertRaisesRegex(SMOKE.SmokeCommandError, "Storage check failed: force-delete-exact-attempt"):
            SMOKE.require_script_success(result)
        result.stderr = "SMOKE_CHECK:" + SENSITIVE + "\n"
        with self.assertRaises(SMOKE.SmokeCommandError) as caught:
            SMOKE.require_script_success(result)
        self.assertEqual(str(caught.exception), "Storage smoke script failed (output withheld)")
        self.assertNotIn(SENSITIVE, str(caught.exception))


INIT_ENVIRONMENT = {
    "MINIO_BUCKET_RAW": "vod-raw",
    "MINIO_BUCKET_THUMBNAILS": "vod-thumbnails",
    "MINIO_BUCKET_HLS": "vod-hls",
    "MINIO_BACKEND_ACCESS_KEY": "fixture-backend",
    "MINIO_WORKER_ACCESS_KEY": "fixture-worker",
}
ART = ["arn:aws:s3:::vod-thumbnails/" + prefix + variant + ".webp"
       for prefix, variants in [
           ("titles/*/poster/*/", ["p192", "p384", "p576"]),
           ("titles/*/backdrop/*/", ["w320", "w640", "w960", "w1440", "w1920"]),
           ("video-assets/*/attempt-*/frames/*/", ["w320", "w640", "w960"])]
       for variant in variants]
STAGING = "arn:aws:s3:::vod-thumbnails/staging/title-images/*/source"
ORIGINALS = ["arn:aws:s3:::vod-thumbnails/sources/title-images/*/" + kind + "/*/source"
             for kind in ("poster", "backdrop")]
HLS_ATTEMPTS = "arn:aws:s3:::vod-hls/video-assets/*/attempt-*/*"
SELF_CREDENTIAL_DENY = {"Effect": "Deny", "Action": ["admin:CreateServiceAccount", "admin:ChangeMyPassword"]}


def policy_document(name, statements):
    # Shape of `mc --json admin policy info` on the pinned Silo image.
    policy = {"Version": "2012-10-17", "Statement": statements}
    return {"status": "success", "policy": name, "isGroup": False,
            "policyInfo": {"PolicyName": name, "Policy": policy, "CreateDate": "x", "UpdateDate": "y"}}


def backend_statements():
    return [
        dict(SELF_CREDENTIAL_DENY),
        {"Effect": "Allow", "Action": ["s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
         "Resource": ["arn:aws:s3:::vod-raw/*", STAGING]},
        {"Effect": "Allow", "Action": ["s3:GetObject"], "Resource": [HLS_ATTEMPTS, *ART]},
    ]


def worker_statements():
    return [
        dict(SELF_CREDENTIAL_DENY),
        {"Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::vod-raw/*"},
        {"Effect": "Allow", "Action": ["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:PutObject"],
         "Resource": [HLS_ATTEMPTS]},
        {"Effect": "Allow", "Action": ["s3:PutObject", "s3:DeleteObject"], "Resource": ART},
        {"Effect": "Allow", "Action": ["s3:GetObject", "s3:DeleteObject"], "Resource": [STAGING]},
        {"Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
         "Resource": ORIGINALS},
    ]


def user_document(access_key, policy, status="enabled"):
    return {"status": "success", "accessKey": access_key, "policyName": policy, "userStatus": status}


def inventory(backend=None, worker=None, mappings=None, users=None):
    if mappings is None:
        mappings = [{"policy": "vod-backend", "users": ["fixture-backend"], "groups": None},
                    {"policy": "vod-worker", "users": ["fixture-worker"], "groups": None}]
    if users is None:
        users = [user_document("fixture-backend", "vod-backend"), user_document("fixture-worker", "vod-worker")]
    documents = [
        policy_document("vod-backend", backend if backend is not None else backend_statements()),
        policy_document("vod-worker", worker if worker is not None else worker_statements()),
        {"status": "success", "result": {"timestamp": "z", "policyMappings": mappings}},
        *users,
    ]
    return "\n".join(json.dumps(document) for document in documents) + "\n"


class StorageIamInventoryTests(unittest.TestCase):
    def assert_rejected(self, output, message):
        with self.assertRaisesRegex(AssertionError, message):
            SMOKE.validate_iam_state(SMOKE.iam_state(output), INIT_ENVIRONMENT)

    def test_accepts_the_init_policies_whatever_the_action_order_or_value_shape(self):
        state = SMOKE.iam_state(inventory())
        SMOKE.validate_iam_state(state, INIT_ENVIRONMENT)
        self.assertEqual(state, SMOKE.iam_state(inventory()))

    def test_rejects_a_broadened_policy(self):
        broader_action = backend_statements()
        broader_action[1]["Action"].append("s3:ListBucket")
        self.assert_rejected(inventory(backend=broader_action), "Scoped policy documents changed")
        broader_resource = worker_statements()
        broader_resource[2]["Resource"] = ["arn:aws:s3:::vod-hls/*"]
        self.assert_rejected(inventory(worker=broader_resource), "Scoped policy documents changed")
        extra_statement = backend_statements() + [{"Effect": "Allow", "Action": ["s3:*"], "Resource": ["*"]}]
        self.assert_rejected(inventory(backend=extra_statement), "Scoped policy documents changed")

    def test_rejects_a_conditioned_or_missing_deny(self):
        conditioned = worker_statements()
        conditioned[0]["Condition"] = {"Bool": {"aws:SecureTransport": "true"}}
        self.assert_rejected(inventory(worker=conditioned), "Scoped policy documents changed")
        self.assert_rejected(inventory(backend=backend_statements()[1:]), "Scoped policy documents changed")

    def test_rejects_an_extra_attachment_or_group(self):
        shared = [{"policy": "vod-backend", "users": ["fixture-backend", "fixture-other"], "groups": None},
                  {"policy": "vod-worker", "users": ["fixture-worker"], "groups": None}]
        self.assert_rejected(inventory(mappings=shared), "Scoped policy attachments changed")
        grouped = [{"policy": "vod-backend", "users": ["fixture-backend"], "groups": ["fixture-group"]},
                   {"policy": "vod-worker", "users": ["fixture-worker"], "groups": None}]
        self.assert_rejected(inventory(mappings=grouped), "Scoped policy attachments changed")

    def test_rejects_an_extra_disabled_or_regrouped_identity(self):
        extra = [user_document("fixture-backend", "vod-backend"), user_document("fixture-worker", "vod-worker"),
                 user_document("fixture-other", "readwrite")]
        self.assert_rejected(inventory(users=extra), "Unexpected storage identity inventory")
        disabled = [user_document("fixture-backend", "vod-backend"),
                    user_document("fixture-worker", "vod-worker", status="disabled")]
        self.assert_rejected(inventory(users=disabled), "Unexpected storage identity inventory")
        member = user_document("fixture-worker", "vod-worker")
        member["memberOf"] = [{"name": "fixture-group", "policies": ["readwrite"]}]
        regrouped = [user_document("fixture-backend", "vod-backend"), member]
        self.assert_rejected(inventory(users=regrouped), "Unexpected storage identity inventory")

    def test_rejects_failed_or_unknown_inventory_output(self):
        failed = json.dumps({"status": "error", "error": {"message": SENSITIVE}})
        with self.assertRaisesRegex(AssertionError, "IAM inventory command failed"):
            SMOKE.iam_state(failed)
        unknown = json.dumps({"status": "success", "unexpected": SENSITIVE})
        with self.assertRaisesRegex(AssertionError, "Unexpected IAM inventory output"):
            SMOKE.iam_state(unknown)

    def test_a_changed_second_init_is_visible_to_the_comparison(self):
        first = SMOKE.iam_state(inventory())
        changed = backend_statements()
        changed[2]["Resource"] = ["arn:aws:s3:::vod-hls/video-assets/*"]
        second = SMOKE.iam_state(inventory(backend=changed))
        self.assertNotEqual(first, second)


if __name__ == "__main__":
    unittest.main()
