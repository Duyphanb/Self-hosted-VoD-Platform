#!/usr/bin/env python3
"""#133: check that Docker's filtered backend and worker contexts leave out host build output.

Each module's tracked files are copied to a temporary context with host build output, IDE files and logs
added. Docker exports what its .dockerignore lets through, and the check requires the fixtures to be absent
and the POMs, Maven configuration and sources to be present.
"""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
MODULES = {
    "backend": "common/src/main/java/com/vodplatform/common/VodBackendApplication.java",
    "worker": "queue/src/main/java/com/vodplatform/worker/queue/VodWorkerApplication.java",
}
EXCLUDED_FIXTURES = [
    "target/fixture.jar",
    "common/target/classes/Fixture.class",
    "queue/target/queue-0.1.0-SNAPSHOT.jar",
    ".idea/workspace.xml",
    "common/common.iml",
    ".vscode/settings.json",
    ".classpath",
    "queue/.project",
    "queue/.settings/org.eclipse.jdt.core.prefs",
    ".factorypath",
    "build.log",
    "common/surefire.log",
]
EXPECTED_FILES = ["pom.xml", ".mvn/maven.config"]
FILTERED_EXPORT = "FROM scratch\nCOPY . /\n"


def copy_tracked(module, destination):
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", module], cwd=ROOT)
    for entry in filter(None, tracked.split(b"\0")):
        relative = Path(os.fsdecode(entry)).relative_to(module)
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / module / relative, target)


def export_filtered_context(context, destination):
    subprocess.run(
        ["docker", "build", "--file", "-", "--output", f"type=local,dest={destination}", "."],
        cwd=context,
        input=FILTERED_EXPORT,
        text=True,
        check=True,
    )


def check_module(module, workspace):
    context = workspace / module
    copy_tracked(module, context)
    for name in EXCLUDED_FIXTURES:
        fixture = context / name
        fixture.parent.mkdir(parents=True, exist_ok=True)
        fixture.write_text("host build output fixture\n", encoding="utf-8")

    exported = workspace / (module + "-filtered")
    export_filtered_context(context, exported)
    for name in EXCLUDED_FIXTURES + ["Dockerfile", ".dockerignore"]:
        if (exported / name).exists():
            raise RuntimeError(f"Docker included {module}/{name} in its build context")
    for name in EXPECTED_FILES + [MODULES[module]]:
        if not (exported / name).is_file():
            raise RuntimeError(f"Docker omitted expected context file {module}/{name}")
    print(f"PASS {module} context excludes host build output, IDE files and logs", flush=True)


def main():
    with tempfile.TemporaryDirectory(prefix="vod-maven-context-") as temp:
        for module in MODULES:
            check_module(module, Path(temp))


if __name__ == "__main__":
    main()
