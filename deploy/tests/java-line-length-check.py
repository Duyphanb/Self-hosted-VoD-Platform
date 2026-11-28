#!/usr/bin/env python3
"""Fail when a change adds a Java line over 120 characters (Codex_Usage_Notes.md, #275).

Only lines the change adds are checked, so existing long lines are left alone. Lines that contain a string
literal or a URL, and lines inside a text block, are exempt: the rule allows long strings, URLs and test data.
"""
import argparse
import re
import subprocess
import sys

MAX_LENGTH = 120
SHA = re.compile(r"^[0-9a-f]{40}$")
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")
TEXT_BLOCK_DELIMITER = '"""'


def run_git(args, cwd=None):
    result = subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)
    return result.stdout.decode("utf-8", errors="replace")


def resolve_base(base, cwd=None):
    if not SHA.match(base or "") or set(base) == {"0"}:
        raise ValueError(f"no comparison base commit was given (got {base!r})")
    found = subprocess.run(["git", "cat-file", "-e", f"{base}^{{commit}}"], cwd=cwd, capture_output=True)
    if found.returncode != 0:
        raise ValueError(f"comparison base {base} is not in this clone; check out with full history")
    return base


def added_line_numbers(base, head, cwd=None):
    """Return {path: set of line numbers in head} for Java lines the change adds or modifies."""
    diff = run_git(["diff", "--unified=0", "--diff-filter=AMR", base, head, "--", "*.java"], cwd=cwd)
    added = {}
    path = None
    for line in diff.splitlines():
        if line.startswith("+++ "):
            path = line[len("+++ b/"):]
            added[path] = set()
            continue
        hunk = HUNK.match(line)
        if hunk is None or path is None:
            continue
        start = int(hunk.group(1))
        count = int(hunk.group(2) or "1")
        added[path].update(range(start, start + count))
    return added


def is_exempt(line, inside_text_block):
    if inside_text_block:
        return True
    return '"' in line or "://" in line


def long_lines(content, line_numbers):
    """Return (line number, length) for checked lines over the limit; text-block state spans the whole file."""
    violations = []
    inside_text_block = False
    for number, line in enumerate(content.splitlines(), start=1):
        line = line.rstrip("\r")
        exempt = is_exempt(line, inside_text_block)
        if line.count(TEXT_BLOCK_DELIMITER) % 2 == 1:
            inside_text_block = not inside_text_block
        if number in line_numbers and not exempt and len(line) > MAX_LENGTH:
            violations.append((number, len(line)))
    return violations


def find_violations(base, head="HEAD", cwd=None):
    violations = []
    for path, line_numbers in sorted(added_line_numbers(base, head, cwd).items()):
        if not line_numbers:
            continue
        content = run_git(["show", f"{head}:{path}"], cwd=cwd)
        for number, length in long_lines(content, line_numbers):
            violations.append(f"{path}:{number}: {length} characters")
    return violations


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, help="full SHA of the commit the change is compared with")
    parser.add_argument("--head", default="HEAD")
    args = parser.parse_args(argv)
    try:
        base = resolve_base(args.base)
    except ValueError as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 2
    violations = find_violations(base, args.head)
    if violations:
        print(f"FAIL: added Java lines must be at most {MAX_LENGTH} characters (Codex_Usage_Notes.md):",
              file=sys.stderr)
        for violation in violations:
            print(f"  {violation}", file=sys.stderr)
        return 1
    print(f"No added Java line is over {MAX_LENGTH} characters since {base[:12]}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
