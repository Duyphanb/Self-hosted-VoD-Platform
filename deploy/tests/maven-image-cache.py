#!/usr/bin/env python3
"""#323: carry the backend and worker image Maven repositories between CI runs.

A fresh runner starts with empty BuildKit cache mounts, so each image build downloaded its whole Maven tree
from Maven Central, which sometimes answered 429. The Skeleton job restores the copies that an earlier run
saved with actions/cache. `seed` copies each one into the go-offline cache mount of its Dockerfile before the
image builds, and `export` copies the mounts back out after them for actions/cache to save. BuildKit finds a
cache mount by its id, so the Dockerfiles do not change: without a saved copy, a build resolves from Maven
Central as before.

Usage: maven-image-cache.py {seed,export} --dir DIRECTORY MODULE...
DIRECTORY/MODULE/repository holds a module's copy, for example $RUNNER_TEMP/image-maven/backend/repository.
"""

import argparse
from dataclasses import dataclass
from pathlib import Path
import re
import subprocess
import tempfile
import uuid


ROOT = Path(__file__).resolve().parents[2]
MODULES = ("backend", "worker")
BUILD_STAGE = re.compile(r"^FROM\s+(?P<image>\S+)\s+AS\s+build\s*$", re.MULTILINE | re.IGNORECASE)
CACHE_MOUNT = re.compile(r"--mount=type=cache,id=(?P<id>[\w.-]+),target=(?P<target>/[\w./-]+),sharing=locked")
LOCAL_REPOSITORY = re.compile(r"-Dmaven\.repo\.local=(?P<path>/[\w./-]+)")
ARTIFACT_SUFFIXES = (".jar", ".pom")
# BuildKit does not key a RUN step on the contents of its cache mount, so a reused copy step would skip the
# copy. This build argument changes on every call and keeps the copy steps from being reused. --no-cache
# cannot do that job: it gives the step a new, empty cache mount.
RUN_ARGUMENT = "MAVEN_IMAGE_CACHE_RUN"


@dataclass(frozen=True)
class MavenCacheMount:
    """The go-offline cache mount of one Dockerfile and the image that its build stage starts from."""

    image: str
    cache_id: str
    target: str
    repository: str

    def mount_option(self):
        return f"--mount=type=cache,id={self.cache_id},target={self.target},sharing=locked"


def parse_cache_mount(module, dockerfile):
    build_stages = BUILD_STAGE.findall(dockerfile)
    cache_mounts = list(CACHE_MOUNT.finditer(dockerfile))
    repositories = LOCAL_REPOSITORY.findall(dockerfile)
    if len(build_stages) != 1 or len(cache_mounts) != 1 or len(repositories) != 1:
        raise SystemExit(f"{module}/Dockerfile no longer has the one build stage and Maven cache mount "
                         "that deploy/tests/maven-image-cache.py seeds")
    cache_mount = cache_mounts[0]
    target = cache_mount.group("target")
    repository = repositories[0]
    if not repository.startswith(target.rstrip("/") + "/"):
        raise SystemExit(f"{module}/Dockerfile keeps its Maven repository outside the cache mount {target}")
    return MavenCacheMount(build_stages[0], cache_mount.group("id"), target, repository)


def read_cache_mount(module):
    dockerfile = (ROOT / module / "Dockerfile").read_text(encoding="utf-8")
    return parse_cache_mount(module, dockerfile)


def seed_dockerfile(mount):
    return (
        f"FROM {mount.image}\n"
        f"ARG {RUN_ARGUMENT}\n"
        f"RUN {mount.mount_option()} --mount=type=bind,target=/seed \\\n"
        f"    mkdir -p {mount.repository} \\\n"
        f"    && cp -a /seed/repository/. {mount.repository}/\n"
    )


def export_dockerfile(mount):
    return (
        f"FROM {mount.image} AS export\n"
        f"ARG {RUN_ARGUMENT}\n"
        f"RUN {mount.mount_option()} \\\n"
        f"    test -d {mount.repository} \\\n"
        f"    && mkdir /export \\\n"
        f"    && cp -a {mount.repository} /export/repository\n"
        "FROM scratch\n"
        "COPY --from=export /export/ /\n"
    )


def docker_build(dockerfile, context, output):
    run_argument = f"{RUN_ARGUMENT}={uuid.uuid4().hex}"
    command = ["docker", "build", "--build-arg", run_argument, "--provenance=false",
               "--file", "-", "--output", output, "."]
    subprocess.run(command, cwd=context, input=dockerfile, text=True, check=True)


def count_artifacts(repository):
    if not repository.is_dir():
        return 0
    artifacts = [path for path in repository.rglob("*") if path.suffix in ARTIFACT_SUFFIXES]
    return len(artifacts)


def seed(module, directory):
    mount = read_cache_mount(module)
    saved_copy = directory / module
    repository = saved_copy / "repository"
    if not repository.is_dir():
        print(f"{module}: no saved Maven repository; the image build resolves from Maven Central", flush=True)
        return
    artifacts = count_artifacts(repository)
    print(f"{module}: seeding cache mount {mount.cache_id} with {artifacts} saved artifact files", flush=True)
    docker_build(seed_dockerfile(mount), saved_copy, "type=cacheonly")


def export(module, directory):
    mount = read_cache_mount(module)
    saved_copy = directory / module
    saved_copy.mkdir(parents=True, exist_ok=True)
    before = count_artifacts(saved_copy / "repository")
    with tempfile.TemporaryDirectory(prefix="vod-maven-export-") as empty_context:
        docker_build(export_dockerfile(mount), empty_context, f"type=local,dest={saved_copy.resolve()}")
    after = count_artifacts(saved_copy / "repository")
    print(f"{module}: cache mount {mount.cache_id} holds {after} artifact files; "
          f"the image build added {after - before} to the {before} restored", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Seed or export the image Maven cache mounts.")
    parser.add_argument("action", choices=("seed", "export"))
    parser.add_argument("--dir", required=True, type=Path, help="holds MODULE/repository for each module")
    parser.add_argument("modules", nargs="+", choices=MODULES)
    arguments = parser.parse_args()
    for module in arguments.modules:
        if arguments.action == "seed":
            seed(module, arguments.dir)
        else:
            export(module, arguments.dir)


if __name__ == "__main__":
    main()
