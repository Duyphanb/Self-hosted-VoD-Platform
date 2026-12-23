#!/usr/bin/env python3
"""Run pinned Newman and emit only names independently allowlisted by the collection source."""
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile

TEST_NAME = re.compile(r"""pm\.test\(\s*(['"])([^'"\\\r\n]{1,160})\1\s*,""")
SAFE_NAME = re.compile(r"[\w .,:;()/+'!#=<>?%-]{1,160}\Z")


def static_names(collection):
    """Map collection item names to literal assertion names in their scripts and ancestors."""
    names = {}

    def visit(node, inherited):
        scripts = ["\n".join(event.get("script", {}).get("exec", [])) for event in node.get("event", [])]
        allowed = inherited | {match.group(2) for script in scripts for match in TEST_NAME.finditer(script)
                               if SAFE_NAME.fullmatch(match.group(2))}
        if "request" in node:
            name = node.get("name", "")
            if SAFE_NAME.fullmatch(name):
                names.setdefault(name, set()).update(allowed)
        for child in node.get("item", []):
            visit(child, allowed)

    visit(collection, set())
    return names


def diagnostics(report, allowed):
    for failure in report.get("run", {}).get("failures", []):
        item = (failure.get("source") or {}).get("name")
        assertion = (failure.get("error") or {}).get("test")
        if not isinstance(item, str) or item not in allowed:
            yield "Newman failure (unknown item)"
        elif not isinstance(assertion, str) or assertion not in allowed[item]:
            yield f"Item: {item}"
        else:
            yield f"Item: {item} | Assertion: {assertion}"


def prepare_uploads(collection, arguments, directory):
    """Only the two tracked catalog suites can request an isolated, synthetic release review."""
    path = Path(collection).resolve()
    tests = Path(__file__).resolve().parent
    catalog = tests.parents[1] / "docs/testing/postman"
    expected = {"vod-platform-sprint-3-catalog.postman_collection.json": 4,
                "vod-platform-sprint-7-catalog-search.postman_collection.json": 2}
    if path.parent != catalog or path.name not in expected:
        return collection, arguments
    project = os.environ["COMPOSE_PROJECT_NAME"]
    urls = [value[8:] for value in arguments if value.startswith("baseUrl=")]
    if project == "vod-platform" or len(urls) != 1 or not re.fullmatch(r"http://127[.]0[.]0[.]1:[0-9]+", urls[0]):
        raise ValueError("Dedicated Compose project and loopback baseUrl required")
    worker = runpy.run_path(str(tests / "worker-stack-smoke.py"))
    stack = worker["Stack"](project, urls[0])
    port = stack.run(["docker", "port", stack.container("nginx"), "80/tcp"], "edge port").strip()
    if urls[0] != "http://" + port:
        raise ValueError("Use the edge of the disposable project")
    image = stack.run(["docker", "inspect", "--format", "{{.Image}}", stack.worker], "worker image").strip()
    media = Path(directory) / "media"
    media.mkdir()
    media.chmod(0o777)  # Docker Desktop or the mapped Linux user writes the generated MP4 here.
    worker["generate_clip"](image, media.resolve())
    hook = (tests / "newman-vietsub.js").read_text(encoding="utf-8").splitlines()
    data = json.loads(path.read_text(encoding="utf-8"))

    def uploads(node):
        if node["name"].startswith("Upload generated clip for "):
            yield node
        for child in node.get("item", []):
            yield from uploads(child)

    marked = [item for root in data["item"] for item in uploads(root)]
    if len(marked) != expected[path.name]:
        raise ValueError("Missing generated fixture upload")
    for item in marked:
        item["event"][0]["script"]["exec"].extend(hook)
    prepared = Path(directory) / path.name
    prepared.write_text(json.dumps(data), encoding="utf-8")
    return str(prepared), [*arguments, "--working-dir", str(media), "--no-insecure-file-read"]


def run(collection, arguments):
    path = Path(collection).resolve()
    tests = Path(__file__).resolve().parent
    if path.parent != tests.parents[1] / "docs/testing/postman":
        return execute(collection, arguments)
    from newman_upgrade import CASES, split_cases, upgraded_edge
    if path.name not in CASES:
        return execute(collection, arguments)
    with tempfile.TemporaryDirectory(prefix="vod-upgrade-") as directory:
        current, args = prepare_uploads(collection, arguments, directory)
        data = json.loads(Path(current).read_text(encoding="utf-8"))
        legacy = split_cases(data, path.name)
        suite = Path(directory) / "current.json"
        suite.write_text(json.dumps(data), encoding="utf-8")
        if execute(str(suite), args):
            return 1
        suite.write_text(json.dumps(legacy), encoding="utf-8")
        with upgraded_edge(directory, arguments) as values:
            args = [values[0] if arg.startswith("baseUrl=") else arg for arg in arguments]
            for value in values[1:]:
                args.extend(["--env-var", value])
            return execute(str(suite), args)


def execute(collection, arguments):
    allowed = static_names(json.loads(Path(collection).read_text(encoding="utf-8")))
    npx = shutil.which("npx.cmd" if sys.platform == "win32" else "npx")
    if not npx:
        return 1
    with tempfile.TemporaryDirectory(prefix="vod-newman-") as directory:
        collection, arguments = prepare_uploads(collection, arguments, directory)
        report = Path(directory) / "report.json"
        result = subprocess.run([npx, "--yes", "newman@6.2.2", "run", collection, *arguments,
                                 "--reporters", "json", "--reporter-json-export", str(report)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=240)
        if not result.returncode and not report.is_file():
            return 1
        if not result.returncode:
            stats = json.loads(report.read_text(encoding="utf-8"))["run"]["stats"]
            print("PASS Newman", stats["requests"]["total"], "requests,", stats["assertions"]["total"], "assertions")
        if result.returncode and report.is_file():
            for line in diagnostics(json.loads(report.read_text(encoding="utf-8")), allowed):
                print(line)
        return result.returncode


if __name__ == "__main__":
    try:
        sys.exit(run(sys.argv[1], sys.argv[2:]))
    except Exception:
        print("Newman failure (details withheld)")
        sys.exit(1)
