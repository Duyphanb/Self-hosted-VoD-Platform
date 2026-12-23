import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("newman_safe", Path(__file__).with_name("newman-safe.py"))
safe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(safe)


class SafeNewmanTest(unittest.TestCase):
    def test_failure_emits_only_static_names_and_removes_raw_report(self):
        collection = {
            "item": [{
                "name": "Login",
                "request": {},
                "event": [{
                    "script": {
                        "exec": [
                            "pm.test('Status is 200', () => {});",
                            "pm.test('dynamic ' + cookie, () => {});",
                        ],
                    },
                }],
            }],
        }
        private = "token-or-cookie-fixture"
        failures = [
            {"source": {"name": "Login"}, "error": {"test": "Status is 200", "message": private}},
            {"source": {"name": "Login"}, "error": {"test": private}},
            {"source": {"name": private}, "error": {"test": "Status is 200"}},
        ]
        written = []

        def fake_newman(arguments, **_options):
            report = Path(arguments[-1])
            report.write_text(json.dumps({"run": {"failures": failures}, "environment": private}), encoding="utf-8")
            written.append(report)
            return type("Result", (), {"returncode": 1})()

        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "collection.json"
            source.write_text(json.dumps(collection), encoding="utf-8")
            output = io.StringIO()
            with patch.object(safe.shutil, "which", return_value="npx"), \
                    patch.object(safe.subprocess, "run", side_effect=fake_newman), redirect_stdout(output):
                self.assertEqual(safe.run(str(source), []), 1)

        self.assertEqual(output.getvalue().splitlines(), [
            "Item: Login | Assertion: Status is 200", "Item: Login", "Newman failure (unknown item)"
        ])
        self.assertFalse(written[0].parent.exists())

    def test_upgraded_cases_preserve_every_original_request_and_replay_only_viewer_setup(self):
        from newman_upgrade import CASES, split_cases
        catalog = Path(__file__).resolve().parents[2] / "docs/testing/postman"

        def requests(node):
            if "request" in node:
                yield node
            for child in node.get("item", []):
                yield from requests(child)

        for name, (setup, cases) in CASES.items():
            with self.subTest(name=name):
                current = json.loads((catalog / name).read_text(encoding="utf-8"))
                original = list(requests(current))
                upgraded = split_cases(current, name)
                remaining = list(requests(current))
                isolated = list(requests(upgraded))
                self.assertEqual([item["name"] for item in isolated[:2]], list(setup))
                self.assertEqual([item["name"] for item in isolated[-2:]], list(cases))
                for item in original:
                    self.assertEqual(remaining.count(item), int(item["name"] not in cases))
                    self.assertEqual(isolated.count(item), int(item["name"] in setup + cases))
                with self.assertRaises(KeyError):
                    split_cases(current, name)

    def test_catalog_review_refuses_default_project_and_remote_edge(self):
        catalog = Path(__file__).resolve().parents[2] / "docs/testing/postman"
        source = catalog / "vod-platform-sprint-3-catalog.postman_collection.json"
        for project, url in (("vod-platform", "http://127.0.0.1:18087"), ("fixture", "https://example.test")):
            with patch.dict(safe.os.environ, COMPOSE_PROJECT_NAME=project), self.assertRaises(ValueError):
                safe.prepare_uploads(source, ["--env-var", "baseUrl=" + url], ".")
