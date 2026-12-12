"""Tests for scripts/rules-enforcers.py. Run: python3 scripts/rules-enforcers.test.py"""

import importlib.util
import os
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("rules_enforcers", os.path.join(HERE, "rules-enforcers.py"))
rules = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rules)

REPO = rules.Repo(rules.REPO_ROOT)
HEADER = "| Requirement | Do instead | CWE | Enforced by |\n| --- | --- | --- | --- |\n"


def problems_in(markdown):
    return rules.find_problems(rules.parse_tables("fixture.md", markdown), REPO)


def one_row(value):
    return problems_in(f"{HEADER}| Do x. | Do y. | — | {value} |\n")


class RealRulesTest(unittest.TestCase):
    def test_every_rule_file_has_a_table(self):
        files = rules.rule_files(rules.REPO_ROOT)
        self.assertGreaterEqual(len(files), 5)
        for file_name in files:
            self.assertGreater(len(rules.tables_of(rules.REPO_ROOT, file_name)), 0, file_name)

    def test_rule_files_include_subfolders(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, ".claude", "rules", "web"))
            for name in ("top.md", os.path.join("web", "nested.md"), "notes.txt"):
                with open(os.path.join(root, ".claude", "rules", name), "w", encoding="utf-8") as handle:
                    handle.write("# x\n")
            self.assertEqual(
                rules.rule_files(root),
                [os.path.join(".claude", "rules", "top.md"), os.path.join(".claude", "rules", "web", "nested.md")],
            )

    def test_every_row_names_an_enforcer_that_exists(self):
        problems = []
        for file_name in rules.rule_files(rules.REPO_ROOT):
            problems.extend(rules.find_problems(rules.tables_of(rules.REPO_ROOT, file_name), REPO))
        self.assertEqual(problems, [])


class SplitRowTest(unittest.TestCase):
    def test_keeps_an_escaped_pipe_inside_its_cell(self):
        self.assertEqual(rules.split_row("| a `x \\| y` | b |"), ["a `x \\| y`", "b"])

    def test_splits_on_a_pipe_inside_a_code_span_as_github_does(self):
        self.assertEqual(rules.split_row("| `curl ... | sh` | b |"), ["`curl ...", "sh`", "b"])


class FindProblemsTest(unittest.TestCase):
    def test_a_table_with_no_enforced_by_column(self):
        markdown = "| Requirement | Do instead | CWE |\n| --- | --- | --- |\n| Do x. | Do y. | — |\n"
        self.assertEqual(
            problems_in(markdown),
            ['fixture.md:1: the table has no "Enforced by" column (its last header cell is "CWE")'],
        )

    def test_an_empty_cell(self):
        self.assertEqual(
            problems_in(f"{HEADER}| Do x. | Do y. | — |  |\n"),
            ['fixture.md:3: the "Enforced by" cell is empty; name the check or write `none`'],
        )

    def test_an_unescaped_pipe_shifts_the_row(self):
        row = "| Do not pipe `curl ... | sh` in scripts. | Pin a release. | CWE-494 | none |\n"
        self.assertEqual(
            problems_in(HEADER + row),
            ["fixture.md:3: the row has 5 cells and the header 4; escape a literal pipe as \\|"],
        )

    def test_the_deleted_auto_merge_workflow_dependencies_md_named_from_may_to_august_2026(self):
        self.assertEqual(
            one_row("the `dependabot-auto-merge.yml` workflow handles the safe ones"),
            ["fixture.md:3: names `dependabot-auto-merge.yml`, which does not exist in the repo"],
        )

    def test_the_nested_ternary_claim_code_quality_md_made_until_august_2026(self):
        self.assertEqual(
            one_row("oxlint's `no-nested-ternary` will fail the web lint anyway"),
            [
                "fixture.md:3: \"oxlint's `no-nested-ternary` will fail the web lint anyway\" names no check; "
                "name a repo path or `pnpm <script>`, or write `none`, `warn only: …` or `review only: …`",
                "fixture.md:3: `.oxlintrc.json` does not set `no-nested-ternary` to error, "
                "so it never fails; write `warn only: …`",
            ],
        )

    def test_an_oxlint_rule_that_only_warns_is_not_a_failing_check(self):
        warns = (
            "fixture.md:3: `.oxlintrc.json` does not set `no-nested-ternary` to error, "
            "so it never fails; write `warn only: …`"
        )
        for value in (
            "`no-nested-ternary` (`.oxlintrc.json`)",
            "`no-nested-ternary` (`pnpm lint`)",
            "`no-nested-ternary` (`pnpm --filter 2anki-web lint`)",
        ):
            self.assertEqual(one_row(value), [warns], value)

    def test_a_prefixed_oxlint_rule_that_only_warns_is_not_a_failing_check(self):
        self.assertEqual(
            one_row("`eslint/no-nested-ternary` (`pnpm lint`)"),
            [
                "fixture.md:3: `.oxlintrc.json` does not set `eslint/no-nested-ternary` to error, "
                "so it never fails; write `warn only: …`"
            ],
        )

    def test_a_rule_only_a_warn_category_turns_on_is_not_a_failing_check(self):
        warns = (
            "fixture.md:3: `.oxlintrc.json` does not set `no-useless-catch` to error, "
            "so it never fails; write `warn only: …`"
        )
        for value in (
            "`no-useless-catch` (`.oxlintrc.json`)",
            "`no-useless-catch` (`pnpm --filter 2anki-web lint`)",
        ):
            self.assertEqual(one_row(value), [warns], value)

    def test_a_debt_ratchet_rule_named_with_the_root_lint_is_a_failing_check(self):
        self.assertEqual(one_row("`string-replacement` (`pnpm lint`)"), [])

    def test_an_oxlint_rule_set_to_error_is_a_failing_check(self):
        self.assertEqual(one_row("`no-restricted-imports` (`pnpm --filter 2anki-web lint`)"), [])

    def test_an_absolute_or_escaping_path_is_not_a_repo_path(self):
        for token in ("/etc/passwd", "../outside/file.sh"):
            self.assertEqual(
                one_row(f"`{token}`"),
                [f"fixture.md:3: names `{token}`, which is not a path inside the repo"],
                token,
            )

    def test_an_extensionless_folder_path_is_checked(self):
        self.assertEqual(
            one_row("`scripts/gone-ratchet`"),
            ["fixture.md:3: names `scripts/gone-ratchet`, which does not exist in the repo"],
        )

    def test_a_table_without_leading_pipes(self):
        markdown = "Requirement | Do instead\n--- | ---\nDo x. | Do y.\n"
        self.assertEqual(
            problems_in(markdown),
            ["fixture.md:2: a table without leading pipes; start every row with `|` so this check can read it"],
        )

    def test_a_deleted_hook_path(self):
        self.assertEqual(
            one_row("`.claude/hooks/sonar_gate.py`"),
            ["fixture.md:3: names `.claude/hooks/sonar_gate.py`, which does not exist in the repo"],
        )

    def test_a_script_package_json_does_not_define(self):
        self.assertEqual(
            one_row("`pnpm lint:rules`"),
            ["fixture.md:3: names `pnpm lint:rules`, which is not a script in package.json"],
        )

    def test_a_pnpm_builtin_is_not_a_check(self):
        self.assertEqual(
            one_row("`pnpm why`"),
            ["fixture.md:3: names `pnpm why`, which is not a script in package.json"],
        )

    def test_pnpm_test_with_a_missing_path(self):
        self.assertEqual(
            one_row("`pnpm test src/gone.test.ts`"),
            ["fixture.md:3: names `pnpm test src/gone.test.ts`, whose path `src/gone.test.ts` does not exist"],
        )

    def test_a_value_that_names_no_check(self):
        self.assertEqual(
            one_row("the CI job"),
            [
                'fixture.md:3: "the CI job" names no check; name a repo path or `pnpm <script>`, '
                "or write `none`, `warn only: …` or `review only: …`"
            ],
        )

    def test_accepts_paths_scripts_web_scripts_and_lint_rule_names(self):
        rows = "\n".join(
            f"| a | b | — | {value} |"
            for value in (
                "`pnpm debt` (`scripts/debt-ratchet/`)",
                "`pnpm test scripts/rules-enforcers.py`",
                "`pnpm --filter 2anki-web lint`",
                "warn only: `unicorn/no-negated-condition` (`.oxlintrc.json`)",
                "`pre-bash-curl-pipe.py` (partial: agent Bash commands)",
                "review only: security reviewer (`.claude/commands/review-pr.md`)",
                "none",
            )
        )
        self.assertEqual(problems_in(f"{HEADER}{rows}\n"), [])


class ClassifyTest(unittest.TestCase):
    def test_reads_each_kind(self):
        cases = {
            "none": "none",
            "review only: security reviewer (`.claude/commands/review-pr.md`)": "review only",
            "warn only: `no-nested-ternary` (`.oxlintrc.json`)": "warn only",
            "`pre-write-secret-scan.py` (partial: template strings)": "partial",
            "`pnpm arch`": "enforced",
        }
        for value, kind in cases.items():
            self.assertEqual(rules.classify(value), kind, value)


class SummarizeTest(unittest.TestCase):
    def test_counts_rows_by_kind(self):
        values = ("`pnpm arch`", "`pnpm debt` (partial: x)", "none", "none", "warn only: y", "review only: z")
        rows = "\n".join(f"| a | b | — | {value} |" for value in values)
        self.assertEqual(
            rules.summarize(rules.parse_tables("fixture.md", f"{HEADER}{rows}\n")),
            {"rows": 6, "enforced": 1, "partial": 1, "warn only": 1, "review only": 1, "none": 2},
        )


if __name__ == "__main__":
    unittest.main()
