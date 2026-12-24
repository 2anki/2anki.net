#!/usr/bin/env python3
import importlib.util
import json
import pathlib
import subprocess
import sys
import unittest

spec = importlib.util.spec_from_file_location(
    "follow_up", pathlib.Path(__file__).parent / "check-follow-up-issue.py"
)
follow_up = importlib.util.module_from_spec(spec)
spec.loader.exec_module(follow_up)


class TestBlockedTitles(unittest.TestCase):
    def test_titles_moved_on_2026_10_27_are_blocked(self):
        for title in [
            "Read (by 2026-10-30): zip over the monthly limit for signed-in free users",
            'Review: home "Try a sample" adoption (by 2026-11-03)',
            "Adoption review: deck distribution fake-door (keep/remove by 2026-11-04)",
            "Search Console read (2026-11-08): do the German landing pages pick up the German click share",
            "T+30 adoption review: PDF Pages option (review 2026-11-19)",
            "Adoption review (next read 2026-12-14): AI credit packs, keep or remove",
            "Needs you: verify Google OAuth branding in Cloud Console (deadline 2026-12-21)",
            "Decide: branch protection strict=false on main now the merge queue is off",
            "Pro price on the limit wall, keep or revert",
            "chore: run the pause-offer adoption review that #3529 skipped",
        ]:
            with self.subTest(title=title):
                self.assertIsNotNone(follow_up.blocked_reason(title))

    def test_work_titles_pass(self):
        for title in [
            "fix: subscription checkouts from the limit wall rarely complete, while pass checkouts do",
            "Notion pages with no toggles end as an empty deck with no way forward",
            "feat: add a review step before export",
            "Cherry-pick silently drops most cards: explain it on the result",
            "Production deploy failed",
            "Upload: read the file before the review screen",
            "docs: T+30 review rules must name the reachable denominator",
            "fix(mcp): keep or remove the stale tool annotation",
        ]:
            with self.subTest(title=title):
                self.assertIsNone(follow_up.blocked_reason(title))


class TestTitleExtraction(unittest.TestCase):
    def test_reads_long_flag(self):
        self.assertEqual(
            follow_up.title_from('gh issue create --repo 2anki/server --title "Needs you: x" --body y'),
            "Needs you: x",
        )

    def test_reads_short_flag(self):
        self.assertEqual(follow_up.title_from("gh issue create -t 'Review: x (by 2026-11-03)'"), "Review: x (by 2026-11-03)")

    def test_reads_equals_form(self):
        self.assertEqual(follow_up.title_from('gh issue create --title="Adoption review: x"'), "Adoption review: x")

    def test_reads_gh_api_field(self):
        self.assertEqual(
            follow_up.title_from("gh api repos/2anki/server/issues -f title='Needs you: x' -f body=y"),
            "Needs you: x",
        )

    def test_reads_gh_api_long_field_flags(self):
        for command in [
            "gh api repos/2anki/server/issues --field title='Needs you: x'",
            "gh api repos/2anki/server/issues --raw-field 'title=Needs you: x'",
        ]:
            with self.subTest(command=command):
                self.assertEqual(follow_up.title_from(command), "Needs you: x")

    def test_other_commands_have_no_title(self):
        for command in [
            'gh pr create --title "Adoption review: x"',
            'gh issue edit 12 --title "Adoption review: x"',
            'git commit -m "Adoption review: x"',
            "gh issue list --search 'Needs you'",
        ]:
            with self.subTest(command=command):
                self.assertIsNone(follow_up.title_from(command))



TITLE = '--title "Adoption review (by 2027-01-20): x, keep or remove"'
PRIVATE = "--repo Laer-Smart/follow-ups"


class TestPrivateRepo(unittest.TestCase):
    def exit_code(self, command):
        return subprocess.run(
            [sys.executable, follow_up.__file__],
            input=json.dumps({"tool_input": {"command": command}}),
            capture_output=True,
            text=True,
        ).returncode

    def test_a_read_in_the_private_repo_passes(self):
        for command in [
            f"gh issue create {PRIVATE} {TITLE} --body-file b.md",
            f"gh issue create {TITLE} --repo=Laer-Smart/follow-ups --body-file b.md",
            f'gh issue create -R "laer-smart/Follow-Ups" {TITLE}',
            f"gh issue create --repo https://github.com/Laer-Smart/follow-ups {TITLE}",
            f"gh issue create -wRLaer-Smart/follow-ups {TITLE}",
            f"gh issue create {PRIVATE} --title 'Needs you: x' --body 'line one\nline two'",
            f"gh issue create {PRIVATE} --title 'Needs you: Ankify — oppfølging' --body-file b.md",
            f"gh issue create {TITLE} -l review -b x {PRIVATE}",
        ]:
            with self.subTest(command=command):
                self.assertEqual(self.exit_code(command), 0)

    def test_a_read_anywhere_else_is_blocked(self):
        for command in [
            f"gh issue create {TITLE}",
            f"gh issue create --repo 2anki/server {TITLE}",
            f"gh issue create --repo 2anki/2anki.net {TITLE}",
            f"gh issue create --repo Laer-Smart/follow-ups-public {TITLE}",
            f"gh issue create {PRIVATE} --repo 2anki/server {TITLE}",
            f'gh issue create {TITLE} --body "see {PRIVATE}"',
            f"gh issue create {TITLE} --body x{PRIVATE}",
            f"gh issue create {TITLE} && gh issue list {PRIVATE}",
            f"gh issue create {TITLE}\ngh issue list {PRIVATE}",
            f"gh issue create {TITLE} && gh issue create {PRIVATE} --title y",
            f"gh issue create {TITLE} && gh api repos/Laer-Smart/follow-ups/issues",
            f"bash -c 'gh issue create {TITLE}' {PRIVATE}",
            f"gh issue create {TITLE} --body 'unclosed {PRIVATE}",
            "gh api repos/2anki/server/issues -f title='Needs you: x'",
            "gh api repos/2anki/server/issues -f title='Needs you: x' -f body=repos/Laer-Smart/follow-ups/issues",
            'gh issue create --title "Needs you: x" --body "-RLaer-Smart/follow-ups"',
            'gh issue create --title "Needs you: x" --body --repo=Laer-Smart/follow-ups',
            'gh issue create --title "Needs you: x" -b -RLaer-Smart/follow-ups',
            'gh issue create --title "Needs you: x" -l -R Laer-Smart/follow-ups',
            'gh issue create --title "Needs you: see Laer-Smart/follow-ups"',
            f"gh issue create {TITLE} Laer-Smart/follow-ups",
            f"gh issue create {TITLE} -R",
            f"gh issue create {PRIVATE} -wR2anki/server {TITLE}",
            f"cd /tmp && gh issue create {PRIVATE} {TITLE}",
            f"gh issue create {PRIVATE} --title y && gh issue new {TITLE}",
            f'gh issue create {PRIVATE} --title y | gh issue "create" {TITLE}',
            "gh api repos/Laer-Smart/follow-ups/issues -f title='Needs you: x' -f body=y",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -b {{x,-R2anki/server}}",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -l {{review,--repo=2anki/server}}",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -b *",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -b ~/-R2anki",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -b \"`gh issue new -R 2anki/server -t 'Needs you: y'`\"",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -by\\\n-b -R2anki/server",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -b y -l a\\\n-b -R2anki/server",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -by\r-b -R2anki/server",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -by\t-b -R2anki/server",
            f"gh issue create {PRIVATE} -t 'Needs you: x' -b y #-R2anki/server",
            f"gh issue create \\\n  {PRIVATE} \\\n  {TITLE}",
            f"gh issue create {PRIVATE} --title 'Needs you: approve plan?' --body-file b.md",
            "gh api repos/2anki/server/issues?x=1 -f title='Needs you: x' -t repos/Laer-Smart/follow-ups/issues",
        ]:
            with self.subTest(command=command):
                self.assertEqual(self.exit_code(command), 2)


if __name__ == "__main__":
    unittest.main()
