#!/usr/bin/env python3
"""
PreToolUse safety hook: blocks foot-gun shell commands.

Currently blocks:
  * git push to main or master (force or not)
  * bare `git push` with no remote+branch — forces explicit branch name
  * a git push whose own arguments (remote, refspec, flags) hold a `$` or a
    backtick (`git push origin $B`, `git push origin HEAD:$B`), since a
    branch in a variable could be main
  Every git push in the command is checked, not only the first, as written,
  with line continuations joined, and with quotes and backslashes removed;
  git options such as `-C <dir>` may come before `push`. The main/master
  check reads each push up to the next `;`, `&` or `|`; the bare-push and
  variable checks stop at a newline too.
  * git reset --hard when there are uncommitted changes
  * rm -rf against /, ~, $HOME, or parent directories

CLAUDE_SKIP_SAFETY is honored only when set in the environment the session
was launched with (by Alexander, in his own shell). An inline prefix on the
command does NOT work - this hook reads os.environ before the shell that would
apply the assignment ever runs. The refusals do not suggest it: an agent fixes
the command instead.
"""
import json
import os
import re
import subprocess
import sys


def allow():
    print(json.dumps({"continue": True}))
    sys.exit(0)


def deny(reason):
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }))
    sys.exit(0)


PROTECTED_BRANCH = re.compile(r"\b(main|master)\b")
GIT_PUSH = re.compile(
    r"\bgit(?:\s+(?:-C|-c|--git-dir|--work-tree|--namespace)\s+\S+|\s+-{1,2}[\w-]+(?:=\S+)?)*\s+push\b"
)
BUILT_AT_RUN_TIME = re.compile(r"[$`]")
OPERATOR = re.compile(r"[;&|]")
OPERATOR_OR_NEWLINE = re.compile(r"[;&|\n]")
QUOTES_AND_ESCAPES = re.compile(r"[\"'\\]")
LINE_CONTINUATION = "\\\n"


def joined_readings(cmd):
    return (cmd, cmd.replace(LINE_CONTINUATION, ""))


def all_readings(cmd):
    as_written, joined = joined_readings(cmd)
    return (as_written, joined, QUOTES_AND_ESCAPES.sub("", joined))


def every_push_args(texts, end):
    found = []
    for text in texts:
        for match in GIT_PUSH.finditer(text):
            found.append(end.split(text[match.end():], 1)[0])
    return found


def is_push_to_protected(cmd):
    return any(PROTECTED_BRANCH.search(after) for after in every_push_args(all_readings(cmd), OPERATOR))


def is_push_target_built_at_run_time(cmd):
    if not BUILT_AT_RUN_TIME.search(cmd):
        return False
    return any(BUILT_AT_RUN_TIME.search(after) for after in every_push_args(all_readings(cmd), OPERATOR_OR_NEWLINE))


def is_bare_push(cmd):
    for after in every_push_args(joined_readings(cmd), OPERATOR_OR_NEWLINE):
        non_flags = [t for t in after.split() if not t.startswith("-")]
        if len(non_flags) < 2:
            return True
    return False


def has_uncommitted_changes():
    try:
        result = subprocess.run(
            ["git", "status", "--porcelain"],
            capture_output=True, text=True, timeout=5,
        )
        return bool(result.stdout.strip())
    except Exception:
        return False


def is_reset_hard_with_uncommitted(cmd):
    if "git reset --hard" not in cmd:
        return False
    return has_uncommitted_changes()


RM_FLAGS = re.compile(r"\brm\s+(?:-[rRfvi]+\s+)+")
DANGER_RM_PATTERNS = [
    re.compile(r"\brm\s+(?:-[rRfvi]+\s+)+/(?:\s|$)"),
    re.compile(r"\brm\s+(?:-[rRfvi]+\s+)+~(?:\s|/|$)"),
    re.compile(r"\brm\s+(?:-[rRfvi]+\s+)+\$HOME\b"),
    re.compile(r"\brm\s+(?:-[rRfvi]+\s+)+\.\.(?:\s|/|$)"),
]


def is_dangerous_rm(cmd):
    if not RM_FLAGS.search(cmd):
        return False
    return any(p.search(cmd) for p in DANGER_RM_PATTERNS)


def main():
    if os.environ.get("CLAUDE_SKIP_SAFETY"):
        allow()

    try:
        data = json.loads(sys.stdin.read())
    except json.JSONDecodeError:
        allow()

    if data.get("tool_name") != "Bash":
        allow()

    cmd = data.get("tool_input", {}).get("command", "")

    if is_push_to_protected(cmd):
        deny(
            "Refusing to push to main/master — push to a feature branch and open a PR."
        )

    if is_push_target_built_at_run_time(cmd):
        deny(
            "Refusing a `git push` with a `$` or a backtick in its remote, refspec or flags — this\n"
            "hook cannot see a push to main through a variable. Write the branch name literally\n"
            "(e.g. `git push -u origin <branch-name>`); read the branch in one call and type it\n"
            "into the next. A `$` after the push's `;`, `&&` or `|` is fine."
        )

    if is_bare_push(cmd):
        deny(
            "Refusing bare `git push` — always specify the remote and branch explicitly\n"
            "(e.g. `git push origin <branch-name>`) so we never push to main by accident."
        )

    if is_reset_hard_with_uncommitted(cmd):
        deny(
            "Refusing `git reset --hard` with uncommitted changes — would discard work.\n"
            "Commit or stash first."
        )

    if is_dangerous_rm(cmd):
        deny(
            "Refusing `rm -rf` against critical paths (/, ~, $HOME, parent dirs).\n"
            "Name the exact directory to remove instead."
        )

    allow()


if __name__ == "__main__":
    main()
