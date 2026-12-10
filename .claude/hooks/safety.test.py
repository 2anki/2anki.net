#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import unittest

HOOKS_DIR = os.path.dirname(os.path.abspath(__file__))
HOOK = os.path.join(HOOKS_DIR, "safety.py")

REFUSED = (
    "git push origin main",
    "git push",
    "rm -rf ~",
)


FLAG_WALK_SECONDS = 5


def run_hook(command, launch_env=None, timeout=None):
    env = {key: value for key, value in os.environ.items() if key != "CLAUDE_SKIP_SAFETY"}
    env.update(launch_env or {})
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})
    result = subprocess.run(
        [sys.executable, HOOK], input=payload, env=env, capture_output=True, text=True, timeout=timeout
    )
    return json.loads(result.stdout)


def decision(output):
    return output.get("hookSpecificOutput", {}).get("permissionDecision", "allow")


class InlinePrefixTest(unittest.TestCase):
    def test_an_inline_skip_safety_prefix_does_not_bypass(self):
        for command in REFUSED:
            output = run_hook("CLAUDE_SKIP_SAFETY=1 " + command)
            self.assertEqual(decision(output), "deny", command)

    def test_the_launch_time_env_still_bypasses(self):
        for command in REFUSED:
            self.assertEqual(run_hook(command, {"CLAUDE_SKIP_SAFETY": "1"}), {"continue": True}, command)


class RefusalTextTest(unittest.TestCase):
    def test_no_refusal_tells_the_agent_to_bypass(self):
        for command in REFUSED:
            output = run_hook(command)
            self.assertEqual(decision(output), "deny", command)
            refusal = output["hookSpecificOutput"]["permissionDecisionReason"]
            self.assertNotIn("CLAUDE_SKIP_SAFETY", refusal)
            self.assertNotIn("relaunch", refusal.lower())
            self.assertNotIn("bypass", refusal.lower())


class PushTargetWrittenLiterallyTest(unittest.TestCase):
    def assertTargetRefused(self, command):
        output = run_hook(command)
        self.assertEqual(decision(output), "deny", command)
        self.assertIn("Write the branch name literally", output["hookSpecificOutput"]["permissionDecisionReason"])

    def test_a_variable_or_substitution_in_the_push_target_is_refused(self):
        for command in (
            "B=main; git push origin $B",
            'git push origin "$BRANCH"',
            "git push -u origin ${BRANCH}",
            'git push -u origin "${BRANCH}"',
            "git push origin $(git branch --show-current)",
            "git push origin `git branch --show-current`",
            "git push $REMOTE feat/x",
            "git push --force-with-lease origin $B",
            "git push --force-with-lease=$B origin feat/x",
            "cd /tmp/x && git push -u origin $B 2>&1 | tail -3",
            "B=main\ngit push origin feat/x:$B",
        ):
            self.assertTargetRefused(command)

    def test_a_variable_in_a_head_refspec_is_refused(self):
        for command in (
            "git push origin HEAD:$B",
            'git push origin HEAD:"$B"',
            "git push origin HEAD:refs/heads/${B}",
            "git push origin feat/x:$B",
            "git push origin +HEAD:$(cat branch.txt)",
        ):
            self.assertTargetRefused(command)

    def test_a_quoted_prefixed_or_continued_push_is_still_read(self):
        for command in (
            'g"it" push origin $B',
            "g\\it push origin $B",
            '"git" "push" origin "$B"',
            "env git push origin $B",
            "env -u X git push origin $B",
            "command git push origin $B",
            "nohup git push origin $B",
            "/usr/bin/git push origin $B",
            "git push -u origin \\\n$B",
            "git push \\\n  origin \\\n  $B",
            "git -C . push origin $B",
            "git -c push.default=current push origin $B",
            "git --no-pager push origin $B",
        ):
            self.assertTargetRefused(command)

    def test_a_second_push_with_a_variable_is_refused(self):
        for command in (
            "git push origin a; git push origin $B",
            "git push origin a && git push origin $B",
            "git push origin a || git push origin $B",
            "git push origin a\ngit push origin $B",
            "git push origin 'a;b' ; git push origin $B",
            'git push origin "a|b" && git push origin `cat branch.txt`',
        ):
            self.assertTargetRefused(command)

    def test_every_push_in_the_command_is_checked_for_main(self):
        for command in (
            "git push origin feat/x; git push origin main",
            "git push origin feat/x && git push origin HEAD:main",
            "git push origin feat/x\ngit push origin master",
            "git -C /tmp/other push origin main",
            'git push origin ma""in',
            "env git push origin feat/x && command git push origin main",
            "git push origin feat/x; git push",
            "git push origin feat/x && git push origin",
        ):
            self.assertEqual(decision(run_hook(command)), "deny", command)

    def test_what_main_refused_stays_refused(self):
        for command in (
            "git push -u origin feat/x\necho main",
            "git push origin main",
            "git push",
            "git push origin",
            "git push origin \\\nmain",
        ):
            self.assertEqual(decision(run_hook(command)), "deny", command)

    def test_the_documented_push_forms_pass(self):
        for command in (
            "git push -u origin feat/x",
            "git push -u origin chore/tighten-ledger-and-push-hooks --no-verify",
            "git push --force-with-lease origin fix/merge-hooks-full-file-list",
            "git push origin -u feat/spec-slug",
            "git push -u origin revert/slug",
            "git push -u origin feat/x 2>&1 | tail -3",
            "cd /home/a/checkout && git push -u origin feat/x 2>&1 | tail -5",
            "git -C /home/a/checkout push -u origin feat/x",
        ):
            self.assertEqual(run_hook(command), {"continue": True}, command)

    def test_a_commit_message_naming_a_push_with_a_variable_is_refused(self):
        self.assertTargetRefused('git commit -m "docs: explain git push origin $B" -m "body text here"')
        self.assertEqual(run_hook("git commit -F /tmp/scratchpad/commit-msg.txt"), {"continue": True})

    def test_a_variable_after_the_push_ends_is_untouched(self):
        for command in (
            "git push -u origin feat/x; echo $?",
            "git push -u origin feat/x && echo $HOME",
            "git push -u origin feat/x\necho $?",
            "git push -u origin feat/x 2>&1 | tail -3; echo $?",
        ):
            self.assertEqual(run_hook(command), {"continue": True}, command)

    def test_many_flags_before_a_push_to_main_are_refused_quickly(self):
        flags = " ".join(["--a"] * 40)
        for command in (
            f"git {flags}; git push origin main",
            f"git {flags} push origin main",
            f"git {flags} push origin $B",
            "git " + " ".join(["-C x"] * 40) + " push origin main",
            "git " + " ".join(["--a"] * 2000) + " push origin main",
        ):
            self.assertEqual(decision(run_hook(command, timeout=FLAG_WALK_SECONDS)), "deny", command)

    def test_a_long_run_of_git_words_is_read_quickly(self):
        many = "-git " * 60000
        for command in (many + "push origin main", many + "; git push origin main", "git " + many + "push origin $B"):
            self.assertEqual(decision(run_hook(command, timeout=FLAG_WALK_SECONDS)), "deny", command[-40:])
        for command in (many + "$", many, "git push -u origin feat/x; " + many + "$"):
            self.assertEqual(run_hook(command, timeout=FLAG_WALK_SECONDS), {"continue": True}, command[-40:])

    def test_a_git_option_that_takes_an_argument_is_skipped_with_it(self):
        for command in (
            "git --attr-source HEAD push origin main",
            "git --config-env X=HOME push origin main",
            "git --super-prefix x/ push origin main",
            "git --namespace ns --work-tree . push origin $B",
        ):
            self.assertEqual(decision(run_hook(command)), "deny", command)

    def test_a_flag_holding_a_shell_operator_fails_closed(self):
        for command in (
            'git --git-dir="a;b" push origin main',
            "git --git-dir=a;b push origin $B",
            "git --x(y) push",
            "git --help|grep push",
        ):
            self.assertEqual(decision(run_hook(command)), "deny", command)

    def test_many_flags_on_a_harmless_command_are_allowed_quickly(self):
        for command in (
            "git " + " ".join(["--a"] * 40) + " log",
            "git log " + " ".join(["--a"] * 40),
            "grep -rn git " + " ".join(["--include=*.md"] * 40) + " docs",
        ):
            self.assertEqual(run_hook(command, timeout=FLAG_WALK_SECONDS), {"continue": True}, command)

    def test_a_variable_outside_a_push_is_untouched(self):
        for command in (
            "echo $HOME",
            "git log -1 --format=%H $B",
            "git checkout -b $B",
            'grep -n "git push" notes.md',
            "git stash push -m $MSG",
        ):
            self.assertEqual(run_hook(command), {"continue": True}, command)


class CurrentBranchPushTest(unittest.TestCase):
    def test_a_push_of_head_without_a_destination_is_refused(self):
        for command in (
            "git push -u origin HEAD",
            "git push origin HEAD",
            "git push origin +HEAD",
            "git push origin @",
            "git push origin feat/x; git push -u origin HEAD",
        ):
            output = run_hook(command)
            self.assertEqual(decision(output), "deny", command)
            self.assertIn("Write the branch name", output["hookSpecificOutput"]["permissionDecisionReason"])

    def test_a_head_refspec_with_a_literal_destination_passes(self):
        for command in (
            "git push origin HEAD:feat/x",
            "git push -u origin feat/x && git log HEAD",
        ):
            self.assertEqual(run_hook(command), {"continue": True}, command)

    def test_head_or_at_next_to_shell_punctuation_is_refused(self):
        for command in (
            "(git push -u origin HEAD)",
            "(cd /tmp/x && git push -u origin HEAD)",
            "git push -u origin HEAD>/dev/null 2>&1",
            "git push -u origin HEAD>push.log",
            "git push origin HEAD<x",
            "git push origin HEAD;ls",
            "git push origin HEAD&&ls",
            "git push origin HEAD|tail -1",
            'git push origin "HEAD"',
            "git push origin 'HEAD'",
            "(git push -u origin @)",
            "git push origin @>/dev/null",
            "git push origin @<x",
            "git push origin @;ls",
            "git push origin @&&ls",
            "git push origin @|tail -1",
            'git push origin "@"',
            "git push origin '@'",
        ):
            output = run_hook(command)
            self.assertEqual(decision(output), "deny", command)
            self.assertIn(
                "of `HEAD` or `@` without a destination",
                output["hookSpecificOutput"]["permissionDecisionReason"],
                command,
            )

    def test_a_destination_or_branch_name_next_to_shell_punctuation_passes(self):
        for command in (
            "(git push -u origin HEAD:feat/x)",
            "git push origin HEAD:feat/x>/dev/null 2>&1",
            'git push origin "HEAD:feat/x"',
            "(git push -u origin feat/x)",
            "git push -u origin feat/x>push.log",
            "git push origin feat/x;git log HEAD",
            "git push origin feat/x|grep @",
        ):
            self.assertEqual(run_hook(command), {"continue": True}, command)


if __name__ == "__main__":
    unittest.main()
