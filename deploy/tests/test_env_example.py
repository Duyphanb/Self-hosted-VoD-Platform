"""`.env.example` is the template for the Compose `--env-file`; it lists only variables Compose reads (#234)."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
ENV_TEMPLATE = ROOT / ".env.example"
COMPOSE_FILES = (ROOT / "deploy/docker-compose.yml", ROOT / "deploy/docker-compose.prod.yml")
# Docker Compose reads these from the env file itself; no Compose file interpolates them.
COMPOSE_SETTINGS = {"COMPOSE_PROJECT_NAME"}
# An active assignment, or a commented-out override such as `# VOD_PROXY_SUBNET=...`.
ASSIGNMENT = re.compile(r"^(?:#[ \t]*)?([A-Z][A-Z0-9_]*)=", re.MULTILINE)


def template_names():
    return ASSIGNMENT.findall(ENV_TEMPLATE.read_text(encoding="utf-8"))


def interpolates(compose_text, name):
    # `$$NAME` is a literal `$NAME` for the container's shell, not a Compose interpolation.
    pattern = r"(?<!\$)\$\{" + re.escape(name) + r"(?=[}:?+-])"
    return re.search(pattern, compose_text) is not None


class EnvTemplateTests(unittest.TestCase):
    def test_every_variable_is_read_by_compose(self):
        compose_text = "\n".join(path.read_text(encoding="utf-8") for path in COMPOSE_FILES)
        names = template_names()
        self.assertTrue(names, "The template lists no variables")
        unread = [name for name in names if name not in COMPOSE_SETTINGS and not interpolates(compose_text, name)]
        self.assertEqual(unread, [], "Remove these from .env.example or wire them into a Compose file")

    def test_every_variable_is_listed_once(self):
        names = template_names()
        duplicates = sorted({name for name in names if names.count(name) > 1})
        self.assertEqual(duplicates, [])

    def test_compose_escapes_are_not_mistaken_for_reads(self):
        self.assertTrue(interpolates("value: ${JWT_SECRET:?required}", "JWT_SECRET"))
        self.assertTrue(interpolates("value: ${APP_ENV}", "APP_ENV"))
        self.assertFalse(interpolates('test: ["CMD-SHELL", "echo $${JWT_SECRET}"]', "JWT_SECRET"))
        self.assertFalse(interpolates("value: ${JWT_SECRET_FILE}", "JWT_SECRET"))


if __name__ == "__main__":
    unittest.main()
