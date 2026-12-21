"""Tests for which stack frame scripts/prod-errors.sh keeps on a collapsed error line.

Run: python3 scripts/prod-errors-frames.test.py
"""

import importlib.util
import os
import unittest

_spec = importlib.util.spec_from_file_location(
    "prod_errors_test", os.path.join(os.path.dirname(os.path.abspath(__file__)), "prod-errors.test.py")
)
helpers = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(helpers)


def collapsed(errors):
    out = helpers.run("2026-01-31T10:05", out=[helpers.access(helpers.ts(5), "GET", "/", 200)], error=errors)
    assert out.returncode == 0, out.stderr
    return helpers.section(out.stdout, "error log, collapsed")


class FrameTest(unittest.TestCase):
    def test_a_masked_name_in_the_header_keeps_its_frame(self):
        errors = [
            f"{helpers.ts(5, 1)}: Error: Could not find deck: Biology 101",
            f"{helpers.ts(5, 1)}:     at loadDeck (/app/src/a.ts:10:5)",
            f"{helpers.ts(5, 2)}: Error: Could not find deck: Chem",
            f"{helpers.ts(5, 2)}:     at other (/app/src/b.ts:20:7)",
        ]

        self.assertCountEqual(
            collapsed(errors),
            [
                "1 Error: Could not find deck: <name> | at loadDeck (/app/src/a.ts:N:N)",
                "1 Error: Could not find deck: <name> | at other (/app/src/b.ts:N:N)",
            ],
        )

    def test_a_library_first_frame_gives_way_to_the_first_repo_frame(self):
        errors = [
            f"{helpers.ts(5, 1)}: AxiosError: Request failed with status code 500",
            f"{helpers.ts(5, 1)}:     at settle (/app/node_modules/axios/lib/core/settle.js:19:12)",
            f"{helpers.ts(5, 1)}:     at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
            f"{helpers.ts(5, 1)}:     at async notionSync (/app/src/lib/notion.ts:10:5)",
            f"{helpers.ts(5, 2)}: AxiosError: Request failed with status code 500",
            f"{helpers.ts(5, 2)}:     at settle (/app/node_modules/axios/lib/core/settle.js:19:12)",
            f"{helpers.ts(5, 2)}:     at async stripeSync (/app/src/lib/stripe.ts:20:7)",
        ]

        self.assertCountEqual(
            collapsed(errors),
            [
                "1 AxiosError: Request failed with status code N | at async notionSync (/app/src/lib/notion.ts:N:N)",
                "1 AxiosError: Request failed with status code N | at async stripeSync (/app/src/lib/stripe.ts:N:N)",
            ],
        )

    def test_only_library_frames_keep_the_first_one(self):
        errors = [
            f"{helpers.ts(5, 1)}: Error: write EPIPE",
            f"{helpers.ts(5, 1)}:     at afterWriteDispatched (node:internal/stream_base_commons:160:15)",
            f"{helpers.ts(5, 1)}:     at writeGeneric (node:internal/stream_base_commons:151:3)",
        ]

        self.assertEqual(
            collapsed(errors),
            ["1 Error: write EPIPE | at afterWriteDispatched (node:internal/stream_base_commons:N:N)"],
        )

    def test_built_in_frames_with_no_path_give_way_to_the_first_repo_frame(self):
        errors = []
        for second, (builtin, caller) in enumerate(
            [
                ("at JSON.parse (<anonymous>)", "at loadA (/app/src/a.ts:1:1)"),
                ("at JSON.parse (<anonymous>)", "at loadB (/app/src/b.ts:2:2)"),
                ("at async Promise.all (index 0)", "at async syncA (/app/src/c.ts:3:3)"),
            ],
            start=1,
        ):
            stamp = helpers.ts(5, second)
            errors += [f"{stamp}: SyntaxError: bad input", f"{stamp}:     {builtin}", f"{stamp}:     {caller}"]

        self.assertCountEqual(
            collapsed(errors),
            [
                "1 SyntaxError: bad input | at loadA (/app/src/a.ts:N:N)",
                "1 SyntaxError: bad input | at loadB (/app/src/b.ts:N:N)",
                "1 SyntaxError: bad input | at async syncA (/app/src/c.ts:N:N)",
            ],
        )

    def test_an_anonymous_function_in_a_repo_file_is_a_repo_frame(self):
        errors = [
            f"{helpers.ts(5, 1)}: Error: boot failed",
            f"{helpers.ts(5, 1)}:     at Object.<anonymous> (/app/src/x.ts:1:1)",
            f"{helpers.ts(5, 1)}:     at run (/app/src/y.ts:2:2)",
        ]

        self.assertEqual(collapsed(errors), ["1 Error: boot failed | at Object.<anonymous> (/app/src/x.ts:N:N)"])

    def test_the_frame_is_masked(self):
        errors = [
            f"{helpers.ts(5, 1)}: Error: sync failed",
            f"{helpers.ts(5, 1)}:     at sync (/app/src/x.ts:1:1) ada.lovelace@example.com token=abc123",
        ]

        line = " ".join(collapsed(errors))
        self.assertNotIn("ada.lovelace@example.com", line)
        self.assertNotIn("abc123", line)
        self.assertIn("| at sync (/app/src/x.ts:N:N) <email> token=<secret>", line)

    def test_a_header_that_starts_like_a_marker_stays_its_own_record(self):
        errors = [
            f"{helpers.ts(5, 1)}: Error: A",
            f"{helpers.ts(5, 1)}:     at a (/app/src/a.ts:1:1)",
            f"{helpers.ts(5, 2)}: >> weird line",
        ]

        self.assertCountEqual(collapsed(errors), ["1 Error: A | at a (/app/src/a.ts:N:N)", "1 >> weird line"])

    def test_a_header_whose_frames_carry_no_timestamp_prints_alone(self):
        errors = [
            f"{helpers.ts(5, 1)}: Error: X",
            "    at f (/app/src/a.ts:1:1)",
            "    at g (/app/src/b.ts:2:2)",
        ]

        self.assertEqual(collapsed(errors), ["1 Error: X"])

    def test_a_long_header_is_cut_before_the_frame_is_added(self):
        long_message = "Error: " + "x" * 300
        errors = [f"{helpers.ts(5, 1)}: {long_message}", f"{helpers.ts(5, 1)}:     at run (/app/src/run.ts:1:1)"]

        self.assertEqual(collapsed(errors), ["1 " + long_message[:140] + " | at run (/app/src/run.ts:N:N)"])


if __name__ == "__main__":
    unittest.main()
