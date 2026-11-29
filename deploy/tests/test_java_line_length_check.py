import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("java_line_length_check", HERE / "java-line-length-check.py")
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)
GIT_ENV = {**os.environ, "GIT_AUTHOR_NAME": "fixture", "GIT_AUTHOR_EMAIL": "fixture@example.test",
           "GIT_COMMITTER_NAME": "fixture", "GIT_COMMITTER_EMAIL": "fixture@example.test"}

LONG_CODE = "        int total = " + " + ".join(["firstValue"] * 12) + ";"
LONG_STRING = '        String message = "' + "x" * 120 + '";'
LONG_URL = "        // See https://example.test/" + "path/" * 25
TEXT_BLOCK = ['        String sql = """', "            SELECT " + "column_name, " * 12 + "last", '            """;']


class JavaLineLengthCheckTests(unittest.TestCase):

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name)
        self.git("init", "-q")
        self.write("src/Existing.java", ["class Existing {", LONG_CODE, "}"])
        self.base = self.commit()

    def tearDown(self):
        self.temp.cleanup()

    def git(self, *args):
        result = subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=self.repo, env=GIT_ENV,
                                check=True, capture_output=True, text=True)
        return result.stdout.strip()

    def write(self, path, lines):
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        # LF on every platform, so Windows runs see the same bytes as CI.
        target.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "fixture")
        return self.git("rev-parse", "HEAD")

    def violations(self):
        return CHECK.find_violations(self.base, "HEAD", cwd=self.repo)

    def test_reports_an_added_long_code_line(self):
        self.write("src/Added.java", ["class Added {", LONG_CODE, "}"])
        self.commit()
        self.assertEqual([f"src/Added.java:2: {len(LONG_CODE)} characters"], self.violations())

    def test_reports_a_long_line_added_to_an_existing_file(self):
        self.write("src/Existing.java", ["class Existing {", LONG_CODE, LONG_CODE + " ", "}"])
        self.commit()
        self.assertEqual([f"src/Existing.java:3: {len(LONG_CODE) + 1} characters"], self.violations())

    def test_ignores_an_unchanged_long_line(self):
        self.write("src/Existing.java", ["class Existing {", LONG_CODE, "    void run() {}", "}"])
        self.commit()
        self.assertEqual([], self.violations())

    def test_exempts_string_url_and_text_block_lines(self):
        self.write("src/Exempt.java", ["class Exempt {", LONG_STRING, LONG_URL, *TEXT_BLOCK, "}"])
        self.commit()
        self.assertEqual([], self.violations())

    def test_text_block_opened_before_the_change_still_exempts_its_lines(self):
        self.write("src/Block.java", ["class Block {", *TEXT_BLOCK[:1], "            SELECT 1", *TEXT_BLOCK[2:], "}"])
        self.base = self.commit()
        self.write("src/Block.java", ["class Block {", *TEXT_BLOCK, "}"])
        self.commit()
        self.assertEqual([], self.violations())

    def test_quotes_in_comments_and_char_literals_exempt_nothing(self):
        comment_quote = LONG_CODE + ' // the "total"'
        char_quote = "        char quote = '\"'; " + LONG_CODE.strip()
        self.write("src/Quotes.java", ["class Quotes {", comment_quote, char_quote, "}"])
        self.commit()
        expected = [
            f"src/Quotes.java:2: {len(comment_quote)} characters",
            f"src/Quotes.java:3: {len(char_quote)} characters",
        ]
        self.assertEqual(expected, self.violations())

    def test_text_block_delimiter_in_a_comment_opens_no_block(self):
        self.write("src/Comment.java", ["class Comment {", '    // a """ sample', LONG_CODE, "}"])
        self.commit()
        self.assertEqual([f"src/Comment.java:3: {len(LONG_CODE)} characters"], self.violations())

    def test_escaped_delimiter_keeps_the_text_block_open(self):
        escaped = '            say \\""" here'
        lines = ["class Escaped {", *TEXT_BLOCK[:1], escaped, TEXT_BLOCK[1], *TEXT_BLOCK[2:], "}"]
        self.write("src/Escaped.java", lines)
        self.commit()
        self.assertEqual([], self.violations())

    def test_line_continuation_in_a_text_block_keeps_line_numbers(self):
        continued = '            first part \\'
        long_closing_line = "            " + "word " * 25 + '""";'
        lines = ["class Continued {", *TEXT_BLOCK[:1], continued, long_closing_line, LONG_CODE, "}"]
        self.write("src/Continued.java", lines)
        self.commit()
        self.assertEqual([f"src/Continued.java:5: {len(LONG_CODE)} characters"], self.violations())

    def test_added_text_that_looks_like_a_file_header_is_not_one(self):
        lines = ["class Header {", *TEXT_BLOCK[:1], "            SELECT 1", *TEXT_BLOCK[2:]]
        lines += ["    void a() {}"] * 5 + ["}"]
        self.write("src/Header.java", lines)
        self.base = self.commit()
        changed = ["class Header {", *TEXT_BLOCK[:1], "++ marker", *TEXT_BLOCK[2:]]
        changed += ["    void a() {}"] * 4 + [LONG_CODE, "}"]
        self.write("src/Header.java", changed)
        self.commit()
        self.assertEqual([f"src/Header.java:9: {len(LONG_CODE)} characters"], self.violations())

    def test_handles_a_path_with_a_space(self):
        self.write("src/with space/Spaced.java", ["class Spaced {", LONG_CODE, "}"])
        self.commit()
        self.assertEqual([f"src/with space/Spaced.java:2: {len(LONG_CODE)} characters"], self.violations())

    def test_form_feed_in_a_comment_does_not_shift_lines(self):
        self.write("src/Feed.java", ["class Feed {", "    // page\fbreak", LONG_CODE, "}"])
        self.commit()
        self.assertEqual([f"src/Feed.java:3: {len(LONG_CODE)} characters"], self.violations())

    def test_a_file_that_escapes_a_delimiter_is_skipped_with_a_notice(self):
        escaped_delimiter = "        String sql = \\u0022\\u0022\\u0022"
        lines = ["class Escapes {", escaped_delimiter, "            SELECT 1", '            """;', LONG_CODE, "}"]
        self.write("src/Escapes.java", lines)
        self.commit()
        skipped = []
        self.assertEqual([], CHECK.find_violations(self.base, "HEAD", cwd=self.repo, skipped=skipped))
        self.assertEqual(["src/Escapes.java"], skipped)

    def test_other_unicode_escapes_are_read_as_code(self):
        accented = LONG_CODE + " char letter = '\\u00e9';"
        self.write("src/Accent.java", ["class Accent {", accented, "}"])
        self.commit()
        self.assertEqual([f"src/Accent.java:2: {len(accented)} characters"], self.violations())

    def test_blank_context_lines_do_not_shift_line_numbers(self):
        self.git("config", "diff.interHunkContext", "8")
        self.git("config", "diff.suppressBlankEmpty", "true")
        self.write("src/Blank.java", ["class Blank {", "    void a() {}", "", "    void b() {}", "}"])
        self.base = self.commit()
        self.write("src/Blank.java", ["class Blank {", "    void a2() {}", "", "    void b2() {}", LONG_CODE, "}"])
        self.commit()
        self.assertEqual([f"src/Blank.java:5: {len(LONG_CODE)} characters"], self.violations())

    def test_user_diff_settings_change_nothing(self):
        self.git("config", "diff.noprefix", "true")
        self.git("config", "diff.interHunkContext", "8")
        self.write("src/Settings.java", ["class Settings {", "    void a() {}", LONG_CODE, "    void b() {}", "}"])
        self.base = self.commit()
        self.write("src/Settings.java", ["class Settings {", "    void a2() {}", LONG_CODE, "    void b2() {}", "}"])
        self.commit()
        self.assertEqual([], self.violations())

    def test_a_bare_scheme_separator_is_not_a_url(self):
        divided = LONG_CODE + " // divider :// end"
        self.write("src/Divider.java", ["class Divider {", divided, "}"])
        self.commit()
        self.assertEqual([f"src/Divider.java:2: {len(divided)} characters"], self.violations())

    def test_a_nul_byte_does_not_hide_added_lines(self):
        # Not "Nul.java": NUL is a reserved device name on Windows.
        self.write("src/ZeroByte.java", ["class ZeroByte {", "    // marker\x00byte", LONG_CODE, "}"])
        self.commit()
        self.assertEqual([f"src/ZeroByte.java:3: {len(LONG_CODE)} characters"], self.violations())

    def test_ignores_long_lines_in_other_languages(self):
        self.write("scripts/tool.py", ["value = 1  # " + "x" * 130])
        self.commit()
        self.assertEqual([], self.violations())

    def test_main_exits_one_on_a_violation(self):
        self.write("src/Added.java", ["class Added {", LONG_CODE, "}"])
        self.commit()
        working_directory = os.getcwd()
        os.chdir(self.repo)
        try:
            exit_code = CHECK.main(["--base", self.base])
        finally:
            os.chdir(working_directory)
        self.assertEqual(1, exit_code)

    def test_rejects_a_missing_or_unknown_base(self):
        with self.assertRaises(ValueError):
            CHECK.resolve_base("", cwd=self.repo)
        with self.assertRaises(ValueError):
            CHECK.resolve_base("0" * 40, cwd=self.repo)
        with self.assertRaises(ValueError):
            CHECK.resolve_base("a" * 40, cwd=self.repo)


if __name__ == "__main__":
    unittest.main()
