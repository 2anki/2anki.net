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


def run_hook(command, launch_env=None):
    env = {key: value for key, value in os.environ.items() if key != "CLAUDE_SKIP_SAFETY"}
    env.update(launch_env or {})
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})
    result = subprocess.run([sys.executable, HOOK], input=payload, env=env, capture_output=True, text=True)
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
    def test_a_variable_or_substitution_in_the_push_target_is_refused(self):
        for command in (
            "B=main; git push origin $B",
            'git push origin "$BRANCH"',
            "git push -u origin ${BRANCH}",
            'git push -u origin "${BRANCH}"',
            "git push origin $(git branch --show-current)",
            "git push origin `git branch --show-current`",
            "git push origin HEAD:$B",
            "git push origin feat/x:$B",
            "git push $REMOTE feat/x",
            "git push --force-with-lease origin $B",
            "git push -u origin \\\n$B",
            "cd /tmp/x && git push -u origin $B 2>&1 | tail -3",
            "git push origin a; git push origin $B",
            "git push origin a && git push origin $B",
            "git push origin a || git push origin $B",
            "git push origin a\ngit push origin $B",
            "git push origin 'a;b' ; git push origin $B",
            'git push origin "a|b" && git push origin `cat branch.txt`',
            "git -C . push origin $B",
            "git -c push.default=current push origin $B",
            "git --no-pager push origin $B",
            'g"it" push origin $B',
            "g\\it push origin $B",
            "G=git; $G push origin feat/x",
            "B=main\ngit push origin feat/x:$B",
            "git push -u origin feat/x; echo $?",
            "git push -u origin feat/x && echo $HOME",
            "git push -u origin feat/x\necho $?",
        ):
            output = run_hook(command)
            self.assertEqual(decision(output), "deny", command)
            self.assertIn("Write the branch name literally", output["hookSpecificOutput"]["permissionDecisionReason"])

    def test_every_push_in_the_command_is_checked_for_main(self):
        for command in (
            "git push origin feat/x; git push origin main",
            "git push origin feat/x && git push origin HEAD:main",
            "git push origin feat/x\ngit push origin master",
            "git -C /tmp/other push origin main",
            'git push origin ma""in',
            "git push origin feat/x; git push",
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
        ):
            self.assertEqual(run_hook(command), {"continue": True}, command)

    def test_a_variable_outside_a_push_is_untouched(self):
        for command in ("echo $HOME", "git log -1 --format=%H $B", "git checkout -b $B"):
            self.assertEqual(run_hook(command), {"continue": True}, command)


if __name__ == "__main__":
    unittest.main()
