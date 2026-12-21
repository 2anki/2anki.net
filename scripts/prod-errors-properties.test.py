"""Tests for how scripts/prod-errors.sh groups an error printed with its properties.

Run: python3 scripts/prod-errors-properties.test.py

Node's console.error(err) prints an error that carries properties as the
message, the stack, then `{`, indented `key: value` lines and a closing `}`.
The indented lines are continuation lines and never count as a record. The
closing `}` starts at column one after the stamp, so the header rule counts it
as a record of its own; the old script counted it too. These tests pin both.
"""

import importlib.util
import os
import unittest

_spec = importlib.util.spec_from_file_location(
    "prod_errors_test", os.path.join(os.path.dirname(os.path.abspath(__file__)), "prod-errors.test.py")
)
helpers = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(helpers)


def error_with_properties(minute, message):
    stamp = helpers.ts(minute, 1)
    return [
        f"{stamp}: Error: {message}",
        f"{stamp}:     at runJob (/app/job.js:10:5) {{",
        f"{stamp}:   code: 'ECONNRESET',",
        f"{stamp}:   errno: -104",
        f"{stamp}: }}",
    ]


class ErrorWithPropertiesTest(unittest.TestCase):
    def collapsed(self):
        errors = error_with_properties(5, "upstream reset") + error_with_properties(6, "upstream reset")
        out = helpers.run(
            "2026-01-31T10:05", out=[helpers.access(helpers.ts(5), "GET", "/", 200)], error=errors
        )
        self.assertEqual(out.returncode, 0, out.stderr)
        return helpers.section(out.stdout, "error log, collapsed")

    def test_indented_property_lines_are_not_records(self):
        collapsed = self.collapsed()

        self.assertFalse(any("code:" in line or "errno:" in line for line in collapsed), collapsed)

    def test_the_closing_brace_counts_as_its_own_record(self):
        self.assertCountEqual(
            self.collapsed(), ["2 Error: upstream reset | at runJob (/app/job.js:N:N) {", "2 }"]
        )


class CrashSectionTest(unittest.TestCase):
    def test_an_indented_frame_that_matches_the_crash_pattern_still_shows_under_crashes(self):
        stamp = helpers.ts(5, 1)
        errors = [
            f"{stamp}: Error: worker died",
            f"{stamp}:     at process.<anonymous> (/app/index.js:3:1) uncaught",
        ]
        out = helpers.run("2026-01-31T10:05", out=[helpers.access(helpers.ts(5), "GET", "/", 200)], error=errors)

        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("== crashes: 1", out.stdout)
        crashes = helpers.section(out.stdout, "crashes")
        self.assertEqual(len(crashes), 1, crashes)
        self.assertIn("uncaught", crashes[0])
        self.assertEqual(
            helpers.section(out.stdout, "error log, collapsed"),
            ["1 Error: worker died | at process.<anonymous> (/app/index.js:N:N) uncaught"],
        )


if __name__ == "__main__":
    unittest.main()
