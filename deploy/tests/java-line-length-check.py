#!/usr/bin/env python3
"""Fail when a change adds a Java line over 120 characters (Codex_Usage_Notes.md, #275).

Only lines the change adds are checked, so existing long lines are left alone. A line that holds part of a string
literal or text block, or a URL, is exempt: the rule allows long strings, URLs and test data. A small Java lexer
finds the literals, so quotes inside comments and character literals exempt nothing.
"""
import argparse
import re
import subprocess
import sys

MAX_LENGTH = 120
SHA = re.compile(r"^[0-9a-f]{40}$")
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")
UNICODE_ESCAPE = re.compile(r"(\\+)u+([0-9a-fA-F]{4})")
TEXT_BLOCK_DELIMITER = '"""'


def run_git(args, cwd=None):
    command = ["git", "-c", "core.quotePath=false", *args]
    result = subprocess.run(command, cwd=cwd, check=True, capture_output=True)
    return result.stdout.decode("utf-8", errors="replace")


def resolve_base(base, cwd=None):
    if not SHA.match(base or "") or set(base) == {"0"}:
        raise ValueError(f"no comparison base commit was given (got {base!r})")
    found = subprocess.run(["git", "cat-file", "-e", f"{base}^{{commit}}"], cwd=cwd, capture_output=True)
    if found.returncode != 0:
        raise ValueError(f"comparison base {base} is not in this clone; check out with full history")
    return base


def header_path(line):
    """Return the new path of a '+++ b/<path>' header; Git appends a tab when the path has a space."""
    path = line[len("+++ "):].rstrip("\t")
    if path.startswith('"') and path.endswith('"'):
        path = path[1:-1].encode("latin-1", errors="backslashreplace").decode("unicode_escape")
    return path[len("b/"):]


def added_line_numbers(base, head, cwd=None):
    """Return {path: set of line numbers in head} for Java lines the change adds or modifies.

    Header lines are read only between 'diff --git' and the first hunk, so added text such as '++ x' (shown as
    '+++ x') can never be taken for a file header.
    """
    # --text: a NUL byte would otherwise turn the file into a binary summary with no hunks.
    diff = run_git(["diff", "--text", "--unified=0", "--diff-filter=AMR", base, head, "--", "*.java"], cwd=cwd)
    added = {}
    path = None
    in_header = False
    for line in diff.split("\n"):
        if line.startswith("diff --git "):
            in_header = True
            path = None
            continue
        if in_header and line.startswith("+++ "):
            path = header_path(line)
            added[path] = set()
            continue
        hunk = HUNK.match(line)
        if hunk is None:
            continue
        in_header = False
        if path is None:
            continue
        start = int(hunk.group(1))
        count = int(hunk.group(2) or "1")
        added[path].update(range(start, start + count))
    return added


def translate_unicode_escapes(content):
    """Translate Java Unicode escapes, which the compiler does before it finds comments and literals (JLS 3.3).

    A backslash starts an escape only when an odd-length run of backslashes ends in it. A translated line
    terminator becomes a space, so the lines keep Git's numbering.
    """
    def translate(match):
        backslashes = match.group(1)
        if len(backslashes) % 2 == 0:
            return match.group(0)
        character = chr(int(match.group(2), 16))
        if character in "\r\n":
            character = " "
        return backslashes[:-1] + character

    return UNICODE_ESCAPE.sub(translate, content)


def literal_lines(content):
    """Return the 1-based numbers of lines that hold part of a string literal or text block.

    Lines are split on newline only, as Git counts them. Comments and character literals are skipped, and a
    backslash escapes the next character inside every literal, so an escaped delimiter does not close a text block.
    """
    lines_with_literals = set()
    state = "code"
    line_number = 1
    position = 0
    length = len(content)
    while position < length:
        character = content[position]
        following = content[position:position + 3]
        if character == "\n":
            line_number += 1
            if state == "line_comment":
                state = "code"
            if state == "text_block":
                lines_with_literals.add(line_number)
            position += 1
            continue
        if state == "code":
            if following.startswith("//"):
                state = "line_comment"
                position += 2
                continue
            if following.startswith("/*"):
                state = "block_comment"
                position += 2
                continue
            if following == TEXT_BLOCK_DELIMITER:
                state = "text_block"
                lines_with_literals.add(line_number)
                position += 3
                continue
            if character == '"':
                state = "string"
                lines_with_literals.add(line_number)
            elif character == "'":
                state = "char"
            position += 1
            continue
        if state == "block_comment":
            if following.startswith("*/"):
                state = "code"
                position += 2
                continue
            position += 1
            continue
        if state == "line_comment":
            position += 1
            continue
        if character == "\\":
            # A text block may end a line with '\' (line continuation); the newline must still be counted.
            escaped = content[position + 1:position + 2]
            position += 1 if escaped == "\n" else 2
            continue
        if state == "text_block" and following == TEXT_BLOCK_DELIMITER:
            state = "code"
            position += 3
            continue
        if state == "string" and character == '"':
            state = "code"
        elif state == "char" and character == "'":
            state = "code"
        position += 1
    return lines_with_literals


def long_lines(content, line_numbers):
    """Return (line number, length) for checked lines over the limit that are not exempt."""
    exempt_lines = literal_lines(translate_unicode_escapes(content))
    violations = []
    for number, line in enumerate(content.split("\n"), start=1):
        line = line.rstrip("\r")
        if number not in line_numbers or len(line) <= MAX_LENGTH:
            continue
        if number in exempt_lines or "://" in line:
            continue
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
