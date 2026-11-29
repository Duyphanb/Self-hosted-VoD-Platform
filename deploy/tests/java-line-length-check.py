#!/usr/bin/env python3
"""Fail when a change adds a Java line over 120 characters (Codex_Usage_Notes.md, #275).

Only lines the change adds are checked, so existing long lines are left alone. A line that holds part of a string
literal or text block, or a URL, is exempt: the rule allows long strings, URLs and test data. A small Java lexer
finds the literals, so quotes inside comments and character literals exempt nothing.

This is a style guard, not a Java parser. Java translates Unicode escapes before it finds comments and literals, so
a file that spells a quote, slash, star, backslash or line break as a Unicode escape is skipped with a notice
instead of being lexed wrongly. Other escapes do not change the structure and are read as they are.
"""
import argparse
import re
import subprocess
import sys

MAX_LENGTH = 120
SHA = re.compile(r"^[0-9a-f]{40}$")
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")
STRUCTURAL_ESCAPE = re.compile(r"\\u+00(?:22|27|2[fFaA]|5[cC]|0[aAdD])")
URL = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://\S")
TEXT_BLOCK_DELIMITER = '"""'


def run_git(args, cwd=None):
    # The user's diff settings must not change the output: no context between hunks and no bare blank lines.
    overrides = ["-c", "core.quotePath=false", "-c", "diff.interHunkContext=0", "-c", "diff.suppressBlankEmpty=false"]
    command = ["git", *overrides, *args]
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
    '+++ x') can never be taken for a file header. Inside a hunk only '+' lines count, so context that a user's
    diff.interHunkContext setting adds is never reported.
    """
    options = [
        "--text",  # a NUL byte would otherwise turn the file into a binary summary with no hunks
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",  # explicit prefixes override diff.noprefix and diff.mnemonicPrefix
        "--dst-prefix=b/",
        "--diff-filter=AMR",
    ]
    diff = run_git(["diff", *options, base, head, "--", "*.java"], cwd=cwd)
    added = {}
    path = None
    in_header = False
    new_line = 0
    for line in diff.split("\n"):
        if line.startswith("diff --git "):
            in_header = True
            path = None
            continue
        if in_header:
            if line.startswith("+++ "):
                path = header_path(line)
                added[path] = set()
                continue
            hunk = HUNK.match(line)
            if hunk is None:
                continue
            in_header = False
            new_line = int(hunk.group(1))
            continue
        hunk = HUNK.match(line)
        if hunk is not None:
            new_line = int(hunk.group(1))
            continue
        if path is None:
            continue
        if line.startswith("+"):
            added[path].add(new_line)
            new_line += 1
        elif line.startswith(" "):
            new_line += 1
    return added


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
            # Java strings, character literals and line comments end at the line; a mis-read quote cannot leak.
            if state in ("line_comment", "string", "char"):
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
    exempt_lines = literal_lines(content)
    violations = []
    for number, line in enumerate(content.split("\n"), start=1):
        line = line.rstrip("\r")
        if number not in line_numbers or len(line) <= MAX_LENGTH:
            continue
        if number in exempt_lines or URL.search(line):
            continue
        violations.append((number, len(line)))
    return violations


def find_violations(base, head="HEAD", cwd=None, skipped=None):
    """Return 'path:line: N characters' entries; paths skipped for escaped delimiters go to the skipped list."""
    violations = []
    for path, line_numbers in sorted(added_line_numbers(base, head, cwd).items()):
        if not line_numbers:
            continue
        content = run_git(["show", f"{head}:{path}"], cwd=cwd)
        if STRUCTURAL_ESCAPE.search(content):
            if skipped is not None:
                skipped.append(path)
            continue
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
    skipped = []
    violations = find_violations(base, args.head, skipped=skipped)
    for path in skipped:
        print(f"NOTICE: {path} spells a delimiter as a Unicode escape; its lines were not checked.")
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
