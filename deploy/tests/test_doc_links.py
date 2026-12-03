"""Guards for the frozen documents (#283): relative links resolve, and every ADR has a status and an index row."""
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unicodedata
import unittest
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
ADR_DIRECTORY = ROOT / "docs/architecture/adr"
ADR_INDEX = ROOT / "docs/architecture/README.md"
# `[text](target)` or `[text](target "title")`, but not an image.
LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
HTML_ANCHOR = re.compile(r"<a\s+(?:id|name)=\"([^\"]+)\"")
EXTERNAL = re.compile(r"^[a-z][a-z0-9+.-]*:")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
INLINE_CODE = re.compile(r"(?<![`\\])(`+)(?!`).*?(?<!`)\1(?!`)", re.DOTALL)
CODE_SPAN_BOUNDARY = re.compile(
    r"(\n[ \t]*\n|^ {0,3}#{1,6}(?:[ \t]+[^\n]*|$)|\n(?=[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]))",
    re.MULTILINE,
)


def heading_slug(heading):
    """GitHub's anchor for a heading: no code marks or link targets, lower case, punctuation dropped, spaces as `-`."""
    text = heading.replace("`", "")
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    kept = []
    for character in text.strip().lower():
        category = unicodedata.category(character)
        if character in " -_" or category[0] in "LN" or category == "Mn":
            kept.append(character)
    return "".join(kept).replace(" ", "-")


def outside_code_fences(text):
    """Yield (line number, line) for every line that is not inside a fenced code block."""
    opening = None
    for number, line in enumerate(text.splitlines(), 1):
        match = FENCE.match(line)
        if opening is not None:
            if match:
                marker, suffix = match.groups()
                if marker.startswith(opening) and not suffix.strip(" \t"):
                    opening = None
            continue
        if match:
            marker, suffix = match.groups()
            if marker[0] == "~" or "`" not in suffix:
                opening = marker
                continue
        yield number, line


def anchors_of(path):
    anchors = set()
    repeats = {}
    for _, line in outside_code_fences(path.read_text(encoding="utf-8")):
        anchors.update(HTML_ANCHOR.findall(line))
        match = HEADING.match(line)
        if match is None:
            continue
        slug = heading_slug(match.group(2))
        seen = repeats.get(slug, 0)
        repeats[slug] = seen + 1
        anchors.add(slug if seen == 0 else f"{slug}-{seen}")
    return anchors


def markdown_files():
    listing = subprocess.run(["git", "ls-files", "-z", "--", "*.md"], cwd=ROOT, capture_output=True, check=True)
    names = listing.stdout.decode("utf-8").split("\0")
    return [ROOT / name for name in names if name]


def broken_links(source, anchor_cache):
    problems = []
    text = source.read_text(encoding="utf-8")
    lines = [""] * len(text.splitlines())
    for number, line in outside_code_fences(text):
        lines[number - 1] = line
    # Headings and list items can interrupt a paragraph without a blank line.
    blocks = CODE_SPAN_BOUNDARY.split("\n".join(lines))
    prose = "".join(INLINE_CODE.sub(lambda span: re.sub(r"[^\n]+", " ", span[0]), block) for block in blocks)
    for number, line in enumerate(prose.splitlines(), 1):
        for target in LINK.findall(line):
            if EXTERNAL.match(target) or target.startswith("//"):
                continue
            path_text, _, anchor = target.partition("#")
            path = source if not path_text else (source.parent / unquote(path_text)).resolve()
            location = f"{source.relative_to(ROOT).as_posix()}:{number}: {target}"
            if not path.exists():
                problems.append(location + " (no such file)")
                continue
            if not anchor or path.suffix != ".md":
                continue
            if path not in anchor_cache:
                anchor_cache[path] = anchors_of(path)
            if unquote(anchor).lower() not in anchor_cache[path]:
                problems.append(location + " (no such heading)")
    return problems


@unittest.skipUnless(shutil.which("git"), "git lists the tracked Markdown files")
class MarkdownLinkTests(unittest.TestCase):
    def test_relative_links_reach_an_existing_file_and_heading(self):
        anchor_cache = {}
        problems = []
        for source in markdown_files():
            problems.extend(broken_links(source, anchor_cache))
        self.assertEqual(problems, [], "Fix the link or the heading it points to")

    def test_ignores_links_in_inline_code_but_preserves_links_with_code_labels(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            path = Path(directory) / "fixture.md"
            path.write_text("`[literal](missing.md)` `` `[nested](missing.md)` `` "
                            "[`real`](also-missing.md) and `another example\n"
                            "[wrapped](missing.md)` [real](wrapped-missing.md)\n"
                            "\nUnmatched marker `\n## [Heading](heading-missing.md) `\n"
                            "\n- Unmatched marker `\n- [Item](list-missing.md) `\n", encoding="utf-8")
            self.assertEqual(broken_links(path, {}), [
                f"{path.relative_to(ROOT).as_posix()}:1: also-missing.md (no such file)",
                f"{path.relative_to(ROOT).as_posix()}:2: wrapped-missing.md (no such file)",
                f"{path.relative_to(ROOT).as_posix()}:5: heading-missing.md (no such file)",
                f"{path.relative_to(ROOT).as_posix()}:8: list-missing.md (no such file)",
            ])


class HeadingSlugTests(unittest.TestCase):
    def test_matches_github_anchors_used_in_the_documents(self):
        cases = {
            "Search API Upgrade (Flyway V10)": "search-api-upgrade-flyway-v10",
            "Redis Removal Upgrade (#234)": "redis-removal-upgrade-234",
            "D16 Extensions and deployment": "d16-extensions-and-deployment",
            "Addendum (2026-11-26): content model (ADR-013)": "addendum-2026-11-26-content-model-adr-013",
            "Browser session — HttpOnly refresh cookie": "browser-session--httponly-refresh-cookie",
            "`worker_temp` and `/tmp`": "worker_temp-and-tmp",
        }
        for heading, slug in cases.items():
            with self.subTest(heading=heading):
                self.assertEqual(heading_slug(heading), slug)

    def test_repeated_headings_get_numbered_anchors_and_fenced_lines_are_ignored(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.md"
            path.write_text("## Steps\n```\n## Not a heading\n```\n## Steps\n", encoding="utf-8")
            self.assertEqual(anchors_of(path), {"steps", "steps-1"})

    def test_only_a_matching_fence_of_sufficient_length_closes_a_block(self):
        text = "\n".join((
            "Before", " ````markdown", "```sh", "[example](missing.md)", "```", "~~~~",
            "````literal suffix", "[example](also-missing.md)", " ````` ", "After",
        ))
        self.assertEqual(list(outside_code_fences(text)), [(1, "Before"), (10, "After")])


class AdrIndexTests(unittest.TestCase):
    def test_every_adr_has_a_status_line_and_an_index_row(self):
        index = ADR_INDEX.read_text(encoding="utf-8")
        indexed = set(re.findall(r"^\| \[(ADR-\d+)\]\(adr/\1\.md\) \|", index, re.MULTILINE))
        adr_files = sorted(ADR_DIRECTORY.glob("ADR-*.md"))
        self.assertTrue(adr_files)
        for adr in adr_files:
            with self.subTest(adr=adr.name):
                opening_lines = adr.read_text(encoding="utf-8").splitlines()[:5]
                self.assertTrue(any(line.startswith("Status: ") for line in opening_lines), "Missing status line")
                self.assertIn(adr.stem, indexed, "Missing ADR index row")


if __name__ == "__main__":
    unittest.main()
