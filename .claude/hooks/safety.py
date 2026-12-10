#!/usr/bin/env python3
"""
PreToolUse safety hook: blocks foot-gun shell commands.

Currently blocks:
  * git push to main or master (force or not)
  * bare `git push` with no remote+branch — forces explicit branch name
  * a git push whose own arguments (remote, refspec, flags) hold a `$` or a
    backtick (`git push origin $B`, `git push origin HEAD:$B`), since a
    branch in a variable could be main
  Every git push in the command is checked, not only the first. A `git`
  counts wherever main's pattern (a word boundary, `git`, whitespace) would
  see one (`-git` and `/usr/bin/git` too). Flags may come before `push`, and so may the git
  options that take a separate argument (GIT_OPTIONS_WITH_ARGUMENT: `-C`,
  `-c`, `--git-dir`, `--work-tree`, `--namespace`, `--config-env`,
  `--attr-source`, and `--super-prefix` for older git) with that argument.
  A flag holding `;`, `&`, `|`, `(` or `)` fails closed: the first later
  `push` word counts as the push. The words are resolved once, right to
  left, so the cost is linear and a command with no `push` word returns at
  once. Pushes that end at the same `;`, `&`, `|` (or newline) share their
  tail, so the main/master and variable checks read only the earliest
  push's arguments there (they contain every later one's) and the bare-push
  check reads only the last push's (the fewest words). The main/master and
  variable checks read the command as written, with line continuations
  joined, and with quotes and backslashes removed; the bare-push check reads
  only the first two, so `grep -n "git push" notes.md` (allowed on main) is
  not read as a bare push. The main/master check reads each push up to the
  next `;`, `&` or `|`; the bare-push and variable checks stop at a newline
  too.
  * git reset --hard when there are uncommitted changes
  * rm -rf against /, ~, $HOME, or parent directories

CLAUDE_SKIP_SAFETY is honored only when set in the environment the session
was launched with (by Alexander, in his own shell). An inline prefix on the
command does NOT work - this hook reads os.environ before the shell that would
apply the assignment ever runs. The refusals do not suggest it: an agent fixes
the command instead.
"""
import bisect
import functools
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
GIT_WORD = re.compile(r"\bgit(?=\s)")
TOKEN = re.compile(r"\S+")
PUSH_TOKEN = re.compile(r"push\b")
PUSH_WORD = re.compile(r"\bpush\b")
GIT_OPTIONS_WITH_ARGUMENT = frozenset({
    "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source", "--super-prefix",
})
ENDS_A_COMMAND = re.compile(r"[;&|()]")
BUILT_AT_RUN_TIME = re.compile(r"[$`]")
OPERATOR = re.compile(r"[;&|]")
OPERATOR_OR_NEWLINE = re.compile(r"[;&|\n]")
QUOTES_AND_ESCAPES = re.compile(r"[\"'\\]")
LINE_CONTINUATION = "\\\n"


def joined_readings(cmd):
    as_written = cmd
    joined = cmd.replace(LINE_CONTINUATION, "")
    return (as_written,) if joined == as_written else (as_written, joined)


def all_readings(cmd):
    joined = cmd.replace(LINE_CONTINUATION, "")
    unquoted = QUOTES_AND_ESCAPES.sub("", joined)
    return tuple(dict.fromkeys((cmd, joined, unquoted)))


def first_push_word_from(push_starts, position):
    index = bisect.bisect_left(push_starts, position)
    return push_starts[index] + len("push") if index < len(push_starts) else None


def push_end_from_each_word(text, push_starts):
    tokens = [(match.start(), match.group()) for match in TOKEN.finditer(text)]
    resolved = [None] * (len(tokens) + 2)
    for index in range(len(tokens) - 1, -1, -1):
        start, word = tokens[index]
        if PUSH_TOKEN.match(word):
            resolved[index] = start + len("push")
        elif not word.startswith("-"):
            resolved[index] = None
        elif ENDS_A_COMMAND.search(word):
            resolved[index] = first_push_word_from(push_starts, start)
        elif word in GIT_OPTIONS_WITH_ARGUMENT:
            resolved[index] = resolved[index + 2]
        else:
            resolved[index] = resolved[index + 1]
    return [start for start, _ in tokens], resolved


@functools.lru_cache(maxsize=16)
def push_ends(text):
    push_starts = [match.start() for match in PUSH_WORD.finditer(text)]
    if not push_starts:
        return ()
    token_starts, resolved = push_end_from_each_word(text, push_starts)
    ends = set()
    for git in GIT_WORD.finditer(text):
        end = resolved[bisect.bisect_left(token_starts, git.end())]
        if end is not None:
            ends.add(end)
    return tuple(sorted(ends))


@functools.lru_cache(maxsize=16)
def pushes_by_command_end(text, end):
    found = push_ends(text)
    if not found:
        return {}
    stops = [match.start() for match in end.finditer(text)]
    pushes = {}
    for push_end in found:
        index = bisect.bisect_left(stops, push_end)
        stop = stops[index] if index < len(stops) else len(text)
        pushes.setdefault(stop, []).append(push_end)
    return pushes


def widest_push_args(texts, end):
    return [text[min(starts):stop] for text in texts for stop, starts in pushes_by_command_end(text, end).items()]


def narrowest_push_args(texts, end):
    return [text[max(starts):stop] for text in texts for stop, starts in pushes_by_command_end(text, end).items()]


def is_push_to_protected(cmd):
    return any(PROTECTED_BRANCH.search(after) for after in widest_push_args(all_readings(cmd), OPERATOR))


def is_push_target_built_at_run_time(cmd):
    if not BUILT_AT_RUN_TIME.search(cmd):
        return False
    return any(BUILT_AT_RUN_TIME.search(after) for after in widest_push_args(all_readings(cmd), OPERATOR_OR_NEWLINE))


CURRENT_BRANCH_REFSPEC = re.compile(r"\+?(?:HEAD|@)")
SHELL_WORD_BREAK = re.compile(r"[\s()<>;&|\"'`]+")


def is_push_of_current_branch(cmd):
    return any(
        CURRENT_BRANCH_REFSPEC.fullmatch(word)
        for after in widest_push_args(all_readings(cmd), OPERATOR_OR_NEWLINE)
        for word in SHELL_WORD_BREAK.split(after)
    )


def is_bare_push(cmd):
    for after in narrowest_push_args(joined_readings(cmd), OPERATOR_OR_NEWLINE):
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

    if is_push_of_current_branch(cmd):
        deny(
            "Refusing a `git push` of `HEAD` or `@` without a destination — on main that is a\n"
            "push to main, and the command doesn't say which branch it is. Write the branch name\n"
            "literally (e.g. `git push -u origin <branch-name>` or `git push origin HEAD:<branch-name>`)."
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
