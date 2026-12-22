"""Tests for scripts/prod-lane-read.sh. Run: python3 scripts/prod-lane-read.test.py

Every log line here is invented."""

import datetime
import os
import re
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "prod-lane-read.sh")
WATCH = os.path.join(HERE, "..", "src", "lib", "observability", "jobs", "conversionLongTaskWatch.ts")


def stamp(hours_ago, minute=0):
    t = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours_ago)
    return t.replace(minute=minute, second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:%S.000+00:00")


def memory(ts):
    return f"{ts}: [memory] rss_mb=400 pool_queue=0 pool_utilization=0 pool_queue_interactive=0"


def task(ts, lane, outcome, run_ms, wait_ms=0):
    return f"{ts}: [conversion-pool] task lane={lane} outcome={outcome} run_ms={run_ms} wait_ms={wait_ms}"


def tool(ts, name, outcome, run_ms, lane=None):
    lane_part = "" if lane is None else f" lane={lane}"
    return f"{ts}: [tool] name={name}{lane_part} outcome={outcome} run_ms={run_ms} exit_ms={run_ms}"


def long_task(ts, lane):
    return f"{ts}: [conversion-pool] long-task lane={lane} tasks=1 longest_min=31"


def run(out_lines, error_lines=(), *args, extra_files=()):
    with tempfile.TemporaryDirectory() as logs:
        files = (
            ("server-blue-out.log", out_lines),
            ("server-blue-error.log", error_lines),
            *extra_files,
        )
        for name, lines in files:
            with open(os.path.join(logs, name), "w") as f:
                f.write("\n".join(lines) + "\n")
        with open(SCRIPT) as script:
            return subprocess.run(
                ["bash", "-s", "--", *args],
                stdin=script,
                capture_output=True,
                text=True,
                env={**os.environ, "PROD_CHECK_LOG_DIR": logs},
            )


def section(output, title):
    lines = output.splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith(f"== {title}"))
    body = []
    for line in lines[start + 1 :]:
        if line.startswith("== "):
            break
        body.append(line.strip())
    return body


class ProdLaneReadTest(unittest.TestCase):
    def test_counts_pool_tasks_by_lane_and_outcome(self):
        out = run(
            [
                memory(stamp(1)),
                task(stamp(1, 1), "upload", "ok", 100),
                task(stamp(1, 2), "upload", "ok", 200),
                task(stamp(1, 3), "upload", "terminated", 3_840_000),
                task(stamp(1, 4), "background", "error", 50),
            ]
        )

        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(
            section(out.stdout, "pool tasks by lane and outcome"),
            ["background error 1", "upload ok 2", "upload terminated 1"],
        )

    def test_prints_nearest_rank_percentiles_per_lane(self):
        uploads = [task(stamp(1, i % 60), "upload", "ok", (i + 1) * 10) for i in range(100)]
        background = [task(stamp(1, 5), "background", "ok", 7)]
        out = run([memory(stamp(1)), *reversed(uploads), *background])

        self.assertEqual(
            section(out.stdout, "pool run_ms by lane"),
            [
                "background n=1 p50=7 p90=7 p99=7 max=7",
                "upload n=100 p50=500 p90=900 p99=990 max=1000",
            ],
        )

    def test_sorts_run_ms_as_numbers_not_text(self):
        out = run(
            [
                memory(stamp(1)),
                task(stamp(1, 1), "upload", "ok", 9),
                task(stamp(1, 2), "upload", "ok", 10),
                task(stamp(1, 3), "upload", "ok", 100),
            ]
        )

        self.assertEqual(section(out.stdout, "pool run_ms by lane"), ["upload n=3 p50=10 p90=100 p99=100 max=100"])

    def test_counts_long_task_alerts_from_the_error_log_and_tasks_past_each_threshold(self):
        out_lines = [
            memory(stamp(1)),
            task(stamp(1, 1), "upload", "terminated", 3_840_000),
            task(stamp(1, 2), "upload", "ok", 1_799_999),
            task(stamp(1, 3), "upload", "ok", 1_800_000),
            task(stamp(1, 4), "background", "ok", 3_840_000),
            task(stamp(1, 5), "background", "ok", 14_400_000),
        ]
        errors = [long_task(stamp(1, 6), "upload"), long_task(stamp(1, 7), "upload"), long_task(stamp(1, 8), "background")]
        out = run(out_lines, errors)

        self.assertEqual(section(out.stdout, "long-task alert lines by lane"), ["background 1", "upload 2"])
        self.assertEqual(
            section(out.stdout, "pool tasks past the long-task threshold"),
            ["upload 2", "background 1"],
        )

    def test_reports_zero_past_threshold_when_no_task_ran_long(self):
        out = run([memory(stamp(1)), task(stamp(1, 1), "upload", "ok", 5)])

        self.assertEqual(section(out.stdout, "long-task alert lines by lane"), [])
        self.assertEqual(section(out.stdout, "pool tasks past the long-task threshold"), ["upload 0", "background 0"])

    def test_groups_tool_runs_by_lane_and_reads_lines_without_a_lane_as_unknown(self):
        out = run(
            [
                memory(stamp(1)),
                tool(stamp(1, 1), "pdftoppm", "ok", 30, lane="upload"),
                tool(stamp(1, 2), "pdftoppm", "ok", 10, lane="upload"),
                tool(stamp(1, 3), "pdftoppm", "timeout", 20, lane="upload"),
                tool(stamp(1, 4), "python_deck", "ok", 400, lane="background"),
                tool(stamp(1, 5), "soffice", "failed", 900, lane="none"),
                tool(stamp(1, 6), "python_deck", "ok", 700),
            ]
        )

        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(
            section(out.stdout, "tool runs by lane, tool and outcome"),
            [
                "background python_deck ok 1",
                "none soffice failed 1",
                "unknown python_deck ok 1",
                "upload pdftoppm ok 2",
                "upload pdftoppm timeout 1",
            ],
        )
        self.assertEqual(
            section(out.stdout, "tool run_ms by lane and tool"),
            [
                "background python_deck n=1 p50=400 p90=400 p99=400 max=400",
                "none soffice n=1 p50=900 p90=900 p99=900 max=900",
                "unknown python_deck n=1 p50=700 p90=700 p99=700 max=700",
                "upload pdftoppm n=3 p50=20 p90=30 p99=30 max=30",
            ],
        )

    def test_ignores_a_marker_that_only_appears_mid_line(self):
        embedded = f"{stamp(1, 20)}: [upload] note [conversion-pool] task lane=upload outcome=ok run_ms=5 wait_ms=0"
        embedded_tool = f"{stamp(1, 21)}: [upload] note [tool] name=tar lane=upload outcome=ok run_ms=3 exit_ms=3"
        embedded_long = f"{stamp(1, 22)}: [upload] note [conversion-pool] long-task lane=upload tasks=1 longest_min=31"
        out = run([memory(stamp(1)), embedded, embedded_tool, task(stamp(1, 1), "upload", "ok", 5)], [embedded_long])

        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(section(out.stdout, "pool tasks by lane and outcome"), ["upload ok 1"])
        self.assertEqual(section(out.stdout, "tool runs by lane, tool and outcome"), [])
        self.assertEqual(section(out.stdout, "long-task alert lines by lane"), [])
        self.assertIn("1 pool task lines, 0 tool lines", out.stdout.splitlines()[0])

    def test_header_counts_the_lines_it_read(self):
        out = run([memory(stamp(1)), task(stamp(1, 1), "upload", "ok", 5), tool(stamp(1, 2), "tar", "ok", 3, lane="upload")])

        self.assertIn("3 lines, 1 memory samples, 1 pool task lines, 1 tool lines", out.stdout.splitlines()[0])

    def test_prints_only_lane_tool_outcome_words_and_numbers(self):
        noisy = f"{stamp(1, 9)}: [upload] name=SENTINEL_7c1.pdf user=42 path=/tmp/SENTINEL_7c1"
        out = run(
            [
                memory(stamp(1)),
                noisy,
                task(stamp(1, 1), "upload", "ok", 5) + " SENTINEL_7c1",
                tool(stamp(1, 2), "pdftoppm", "ok", 3, lane="upload") + " SENTINEL_7c1",
            ],
            [noisy],
        )

        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn("SENTINEL", out.stdout + out.stderr)
        for line in out.stdout.splitlines()[1:]:
            if line.startswith("== "):
                continue
            self.assertRegex(line, r"^[a-z_ ]+( [0-9]+| n=[0-9]+ p50=[0-9]+ p90=[0-9]+ p99=[0-9]+ max=[0-9]+)$")

    def test_ignores_lines_older_than_the_window(self):
        out = run([memory(stamp(1)), task(stamp(30), "upload", "ok", 5), tool(stamp(30), "tar", "ok", 3, lane="upload")])

        self.assertEqual(section(out.stdout, "pool tasks by lane and outcome"), [])
        self.assertEqual(section(out.stdout, "tool runs by lane, tool and outcome"), [])

    def test_start_argument_counts_only_lines_after_it(self):
        out_lines = [
            memory("2026-01-31T09:31:00.000+00:00"),
            task("2026-01-31T09:10:00.000+00:00", "upload", "ok", 5),
            task("2026-01-31T09:40:00.000+00:00", "upload", "error", 6),
        ]
        out = run(out_lines, [], "2026-01-31T09:30:12Z")

        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("from 2026-01-31T09:30 UTC", out.stdout)
        self.assertEqual(section(out.stdout, "pool tasks by lane and outcome"), ["upload error 1"])

    def test_reads_rotated_files(self):
        rotated = ("server-green-out__2026-01-31_10-00-30.log", [task(stamp(1, 1), "background", "ok", 8)])
        out = run([memory(stamp(1))], [], extra_files=(rotated,))

        self.assertEqual(section(out.stdout, "pool tasks by lane and outcome"), ["background ok 1"])

    def test_keeps_its_sections_in_order(self):
        out = run([memory(stamp(1))])

        headers = [line.split(" (")[0] for line in out.stdout.splitlines() if line.startswith("== ")]
        self.assertEqual(
            headers,
            [
                "== window: last 24h",
                "== pool tasks by lane and outcome",
                "== pool run_ms by lane",
                "== long-task alert lines by lane",
                "== pool tasks past the long-task threshold by lane",
                "== tool runs by lane, tool and outcome",
                "== tool run_ms by lane and tool",
            ],
        )

    def test_fails_loudly_when_the_window_is_empty(self):
        out = run([memory(stamp(30))])

        self.assertEqual(out.returncode, 3)
        self.assertIn("no log lines in the window", out.stderr)
        self.assertNotIn("== pool tasks", out.stdout)

    def test_fails_loudly_when_the_out_logs_were_not_read(self):
        out = run([], [long_task(stamp(1, 5), "upload")])

        self.assertEqual(out.returncode, 4)
        self.assertIn("out logs were not read", out.stderr)
        self.assertNotIn("== pool tasks", out.stdout)

    def test_rejects_a_window_that_is_not_hours_or_a_start(self):
        for bad in ("24h", ""):
            out = run([memory(stamp(1))], [], bad)
            self.assertEqual(out.returncode, 2, bad)
            self.assertEqual(out.stdout, "")

    def test_thresholds_match_the_long_task_watch(self):
        with open(WATCH) as f:
            source = f.read()
        with open(SCRIPT) as f:
            script = f.read()

        def watch_ms(name):
            expr = re.search(rf"export const {name} = ([0-9 *]+);", source).group(1)
            value = 1
            for factor in expr.split("*"):
                value *= int(factor.strip())
            return value

        def script_ms(name):
            return int(re.search(rf"^{name}=([0-9]+)$", script, re.M).group(1))

        self.assertEqual(script_ms("UPLOAD_LONG_MS"), watch_ms("LONG_UPLOAD_TASK_THRESHOLD_MS"))
        self.assertEqual(script_ms("BACKGROUND_LONG_MS"), watch_ms("LONG_BACKGROUND_TASK_THRESHOLD_MS"))


if __name__ == "__main__":
    unittest.main()
