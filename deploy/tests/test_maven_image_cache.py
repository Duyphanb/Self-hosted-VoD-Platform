"""#323: the CI seed and export steps must use the same Maven cache mount as each image Dockerfile."""
import importlib.util
from pathlib import Path
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("maven_image_cache", HERE / "maven-image-cache.py")
CACHE = importlib.util.module_from_spec(spec)
spec.loader.exec_module(CACHE)

GO_OFFLINE = """FROM maven:3.9.9-eclipse-temurin-21 AS build
RUN --mount=type=cache,id=vod-test-maven,target=/maven-cache,sharing=locked \\
    mvn -B -ntp -Dmaven.repo.local=/maven-cache/repository dependency:go-offline
FROM eclipse-temurin:21-jre-jammy
"""


class DockerfileMountTests(unittest.TestCase):

    def test_reads_the_go_offline_mount_of_each_image_dockerfile(self):
        for module in CACHE.MODULES:
            with self.subTest(module=module):
                dockerfile = (CACHE.ROOT / module / "Dockerfile").read_text(encoding="utf-8")
                mount = CACHE.read_cache_mount(module)
                self.assertEqual(mount.cache_id, f"vod-{module}-maven")
                self.assertIn(mount.mount_option(), dockerfile)
                self.assertIn(f"FROM {mount.image} AS build", dockerfile)
                self.assertIn(f"-Dmaven.repo.local={mount.repository} ", dockerfile)

    def test_parses_the_build_image_mount_and_repository(self):
        mount = CACHE.parse_cache_mount("test", GO_OFFLINE)
        expected = CACHE.MavenCacheMount("maven:3.9.9-eclipse-temurin-21", "vod-test-maven", "/maven-cache",
                                         "/maven-cache/repository")
        self.assertEqual(mount, expected)

    def test_rejects_a_dockerfile_without_exactly_one_cache_mount(self):
        without_mount = GO_OFFLINE.replace("--mount=type=cache,id=vod-test-maven,target=/maven-cache,sharing=locked",
                                           "")
        second_mount = GO_OFFLINE + "RUN --mount=type=cache,id=other,target=/other,sharing=locked true\n"
        for dockerfile in (without_mount, second_mount):
            with self.assertRaises(SystemExit):
                CACHE.parse_cache_mount("test", dockerfile)

    def test_rejects_a_repository_outside_the_cache_mount(self):
        dockerfile = GO_OFFLINE.replace("-Dmaven.repo.local=/maven-cache/repository",
                                        "-Dmaven.repo.local=/root/.m2/repository")
        with self.assertRaises(SystemExit):
            CACHE.parse_cache_mount("test", dockerfile)


class CopyBuildTests(unittest.TestCase):

    def setUp(self):
        self.mount = CACHE.parse_cache_mount("test", GO_OFFLINE)

    def test_seed_and_export_use_the_dockerfile_mount_and_a_run_argument(self):
        for dockerfile in (CACHE.seed_dockerfile(self.mount), CACHE.export_dockerfile(self.mount)):
            with self.subTest(dockerfile=dockerfile):
                self.assertIn(f"FROM {self.mount.image}", dockerfile)
                self.assertIn(f"ARG {CACHE.RUN_ARGUMENT}\nRUN {self.mount.mount_option()}", dockerfile)
        self.assertIn("--mount=type=bind,target=/seed", CACHE.seed_dockerfile(self.mount))
        self.assertIn("cp -a /maven-cache/repository /export/repository", CACHE.export_dockerfile(self.mount))

    def test_each_build_gets_a_new_run_argument_and_keeps_its_cache_mount(self):
        with mock.patch.object(CACHE.subprocess, "run") as run:
            CACHE.docker_build("FROM scratch\n", "context", "type=cacheonly")
            CACHE.docker_build("FROM scratch\n", "context", "type=cacheonly")
        commands = [call.args[0] for call in run.call_args_list]
        run_arguments = [command[command.index("--build-arg") + 1] for command in commands]
        self.assertNotEqual(run_arguments[0], run_arguments[1])
        for command in commands:
            self.assertNotIn("--no-cache", command)
            self.assertEqual(command[-3:], ["--output", "type=cacheonly", "."])


if __name__ == "__main__":
    unittest.main()
