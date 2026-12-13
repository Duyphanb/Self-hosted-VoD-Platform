
#!/usr/bin/env python3
"""Verify that the backend image ships the libraries in its original Boot JAR."""
import argparse
from contextlib import contextmanager
from hashlib import file_digest
from io import BytesIO
from pathlib import Path, PurePosixPath
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile


LAUNCHER = PurePosixPath("opt/app/backend.jar")
RUNTIME_LIB = PurePosixPath("opt/app/lib")
JAVA_HOME = PurePosixPath("opt/java/openjdk")
BUILD_ARCHIVE = "/workspace/common/target/common-0.1.0-SNAPSHOT.jar"


@contextmanager
def stopped_container(image):
    container = subprocess.check_output(["docker", "create", image], text=True).strip()
    try:
        yield container
    finally:
        subprocess.run(["docker", "rm", "-v", container], check=True, stdout=subprocess.DEVNULL)


def manifest_libraries(launcher):
    with ZipFile(BytesIO(launcher)) as archive:
        lines = archive.read("META-INF/MANIFEST.MF").decode("utf-8").splitlines()
    attributes = []
    for line in lines:
        if not line:
            break
        if line.startswith(" "):
            attributes[-1] += line[1:]
        else:
            attributes.append(line)
    paths = next((line.removeprefix("Class-Path: ").split() for line in attributes
                  if line.startswith("Class-Path: ")), [])
    if not paths or len(paths) != len(set(paths)):
        raise ValueError("Expected a non-empty Class-Path with unique entries in the launcher manifest")
    return set(paths)


def runtime_files(container):
    launcher = None
    hashes = {}
    unexpected = set()
    # Inspect the exported filesystem without starting the image or unpacking it on the host.
    with subprocess.Popen(["docker", "export", container], stdout=subprocess.PIPE) as export:
        with tarfile.open(fileobj=export.stdout, mode="r|") as archive:
            for member in archive:
                path = PurePosixPath(member.name)
                if path.suffix.lower() != ".jar" or path.is_relative_to(JAVA_HOME):
                    continue
                if path == LAUNCHER and member.isfile():
                    with archive.extractfile(member) as jar:
                        launcher = jar.read()
                elif path.parent == RUNTIME_LIB and member.isfile():
                    with archive.extractfile(member) as jar:
                        hashes[path.name] = file_digest(jar, "sha256").hexdigest()
                else:
                    unexpected.add(str(path))
        if export.wait() != 0:
            raise ValueError("Could not export the backend image filesystem")
    if unexpected:
        raise ValueError(f"Unexpected JAR paths: {', '.join(sorted(unexpected))}")
    if launcher is None:
        raise ValueError(f"Missing launcher JAR at /{LAUNCHER}")
    return launcher, hashes


def build_libraries(container, destination):
    subprocess.run(["docker", "cp", f"{container}:{BUILD_ARCHIVE}", str(destination)], check=True)
    with ZipFile(destination) as archive:
        libraries = {}
        for member in archive.infolist():
            path = PurePosixPath(member.filename)
            if path.parent == PurePosixPath("BOOT-INF/lib") and path.suffix == ".jar":
                with archive.open(member) as jar:
                    libraries[path.name] = file_digest(jar, "sha256").hexdigest()
        return libraries


def verify(runtime_image, build_image):
    with stopped_container(runtime_image) as container:
        launcher, runtime = runtime_files(container)
    if manifest_libraries(launcher) != {f"lib/{name}" for name in runtime}:
        raise ValueError("Launcher manifest Class-Path and runtime lib/*.jar differ")

    with stopped_container(build_image) as container, TemporaryDirectory() as folder:
        expected = build_libraries(container, Path(folder) / "backend.jar")
    missing = sorted(expected.keys() - runtime.keys())
    extra = sorted(runtime.keys() - expected.keys())
    changed = sorted(name for name in expected.keys() & runtime.keys() if expected[name] != runtime[name])
    if missing or extra or changed:
        raise ValueError(f"Build and runtime libraries differ: missing={missing}, extra={extra}, changed={changed}")
    print(f"Backend launcher and all {len(runtime)} runtime libraries match the build-stage archive")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime_image")
    parser.add_argument("build_image")
    arguments = parser.parse_args()
    try:
        verify(arguments.runtime_image, arguments.build_image)
    except (OSError, subprocess.SubprocessError, tarfile.TarError, ValueError) as failure:
        parser.exit(1, f"Backend image verification failed: {failure}\n")


if __name__ == "__main__":
    main()
