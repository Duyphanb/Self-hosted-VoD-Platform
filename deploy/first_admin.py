"""Read the canonical first-administrator procedure from the deployment guide."""

from pathlib import Path
import re


def documented_first_admin_procedure():
    readme = Path(__file__).resolve().parents[1] / "docs" / "deployment" / "README.md"
    text = readme.read_text(encoding="utf-8")
    section = text.partition("\n## First Administrator\n")[2].partition("\n## ")[0]
    match = re.search(
        r"""exec -T postgres \\\n\s*sh -c '([^']*)' sh "\$ADMIN_EMAIL" <<'SQL'\n(.*?)\nSQL\n""",
        section, re.S,
    )
    if not match:
        raise ValueError("First Administrator procedure not found in the deployment guide")
    return match.group(1), match.group(2)
