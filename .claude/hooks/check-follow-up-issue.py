#!/usr/bin/env python3
"""
Blocks a GitHub issue whose title is a read or an owner step.

Adoption reviews, metric reads and steps only Alexander can do are issues in the
private repo Laer-Smart/follow-ups, not in this one (CLAUDE.md > Git, and
.claude/docs/follow-ups-project.md). This repo is public and those issues carry
business numbers. The prose rule alone did not hold: `Needs you` issues were
banned on 2026-10-05 and three were still open on 2026-10-27, next to 15
review and read issues, all moved to the project that day.

Matching is on the title only, against the shapes those 18 issues used. Real
work (a bug, a feature, a code change a read decided on) passes, and so does
any title with a code-work prefix (`fix:`, `docs:`, ...), so an issue about
the review rules themselves can still be filed. `chore:` gets no pass: an
agent once filed "chore: run the pause-offer adoption review" as a chore.

An issue for the private repo passes with any title, but only as one
`gh issue create` alone in the call whose own repo flag names that repo, read
the way gh parses flags. The name in a title, a body or a second command does
not count. Bash and shlex read some characters differently (expansions, a
backslash, a tab, a carriage return, `#`), so the pass takes only a command made
of letters, digits, spaces, newlines and the characters in PLAIN_COMMAND. The
pass relies on Laer-Smart/follow-ups staying private.
"""
import json
import re
import shlex
import sys

BLOCKED_TITLES = [
    (re.compile(r"^\s*needs you\b", re.IGNORECASE), "an owner step (`Needs you`)"),
    (re.compile(r"^\s*decide\s*:", re.IGNORECASE), "an owner decision"),
    (re.compile(r"\badoption review\b", re.IGNORECASE), "an adoption review"),
    (re.compile(r"\bT\+\d+", re.IGNORECASE), "a T+N review"),
    (re.compile(r"^\s*review\s*:", re.IGNORECASE), "a review"),
    (re.compile(r"\bread\s*\((by\s+|next read\s+)?\d{4}-\d{2}-\d{2}", re.IGNORECASE), "a dated metric read"),
    (re.compile(r"\bkeep\s*(or|/)\s*(remove|revert|kill)\b", re.IGNORECASE), "a keep-or-remove verdict"),
]

CODE_WORK_PREFIX = re.compile(r"^\s*(feat|fix|docs|refactor|perf|test|ci|build|revert)(\([^)]*\))?!?\s*:", re.IGNORECASE)

FIELD_FLAG = r"(?:-[fF]|--field|--raw-field)(?:=|\s+)"

PRIVATE_REPO = "laer-smart/follow-ups"

ISSUE_CREATION = re.compile(r"\bgh\s+issue\s+create\b|/issues(?=\s|$|['\"])")

QUOTED = r"(['\"])(.*?)\1"


def title_from(command):
    if re.search(r"\bgh\s+issue\s+create\b", command):
        match = re.search(r"(?:--title|-t)(?:=|\s+)" + QUOTED, command, re.DOTALL)
        return match.group(2) if match else None
    if re.search(r"\bgh\s+api\b.*\brepos/[^/\s]+/[^/\s]+/issues(?:\s|$|['\"])", command):
        quoted_value = re.search(FIELD_FLAG + r"title=" + QUOTED, command, re.DOTALL)
        if quoted_value:
            return quoted_value.group(2)
        quoted_field = re.search(FIELD_FLAG + r"(['\"])title=(.*?)\1", command, re.DOTALL)
        if quoted_field:
            return quoted_field.group(2)
        bare = re.search(FIELD_FLAG + r"title=(\S+)", command)
        return bare.group(1) if bare else None
    return None


def simple_commands(command):
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";|&()<>\n")
    lexer.whitespace = " "
    lexer.whitespace_split = True
    lexer.commenters = ""
    words = []
    for token in lexer:
        if set(token) <= set(";|&()<>\n"):
            yield words
            words = []
        else:
            words.append(token)
    yield words


LONG_VALUE_FLAGS = {"--repo", "--title", "--body", "--body-file", "--label", "--assignee", "--milestone", "--project", "--template", "--recover"}
LONG_SWITCHES = {"--web", "--editor"}
SHORT_VALUE_FLAGS = {"R": "--repo", "t": "--title", "b": "--body", "F": "--body-file", "l": "--label", "a": "--assignee", "m": "--milestone", "p": "--project", "T": "--template"}
SHORT_SWITCHES = {"w", "e"}


def parsed_flags(words):
    flags = []
    index = 0
    while index < len(words):
        word = words[index]
        index += 1
        if word.startswith("--"):
            name, has_value, value = word.partition("=")
            if name in LONG_SWITCHES and not has_value:
                continue
            if name not in LONG_VALUE_FLAGS:
                return None
            if not has_value:
                if index >= len(words):
                    return None
                value = words[index]
                index += 1
            flags.append((name, value))
        elif word.startswith("-") and len(word) > 1:
            letters = word[1:]
            while letters:
                letter, letters = letters[0], letters[1:]
                if letter in SHORT_SWITCHES:
                    continue
                if letter not in SHORT_VALUE_FLAGS:
                    return None
                value = letters.removeprefix("=")
                if not letters:
                    if index >= len(words):
                        return None
                    value = words[index]
                    index += 1
                flags.append((SHORT_VALUE_FLAGS[letter], value))
                break
        else:
            return None
    return flags


def repos_named(words):
    flags = parsed_flags(words)
    if flags is None:
        return None
    repos = [value for name, value in flags if name == "--repo"]
    return [repo.lower().removeprefix("https://").removeprefix("github.com/") for repo in repos]


PLAIN_COMMAND = re.compile(r"[\w\u0080-\U0010ffff \n'\".:/=,+@%()&;|<>!-]*")


def only_creates_private_issue(command):
    if not PLAIN_COMMAND.fullmatch(command) or len(ISSUE_CREATION.findall(command)) != 1:
        return False
    try:
        commands = [words for words in simple_commands(command) if words]
    except ValueError:
        return False
    if len(commands) != 1 or commands[0][:3] != ["gh", "issue", "create"]:
        return False
    repos = repos_named(commands[0][3:])
    return bool(repos) and all(repo == PRIVATE_REPO for repo in repos)


def blocked_reason(title):
    if CODE_WORK_PREFIX.search(title):
        return None
    for pattern, kind in BLOCKED_TITLES:
        if pattern.search(title):
            return kind
    return None


def main():
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        sys.exit(0)
    tool_input = payload.get("tool_input") if isinstance(payload, dict) else None
    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if not isinstance(command, str):
        sys.exit(0)
    title = title_from(command)
    if title is None or only_creates_private_issue(command):
        sys.exit(0)
    kind = blocked_reason(title)
    if kind is None:
        sys.exit(0)

    print(
        f'Issue title "{title}" reads as {kind}. Reads, reviews and owner-only '
        "steps are never public GitHub issues: the repo is public and they "
        "carry business numbers.\n\n"
        "File it in the private repo instead, with `gh issue create --repo "
        "Laer-Smart/follow-ups`, alone in the call on one line, with the body in "
        "`--body-file` and none of `{ } * ? [ ] ~ $ # \\`, a backtick or a tab "
        "anywhere in the command, title included, then add it to the Follow-ups "
        "project (https://github.com/orgs/Laer-Smart/projects/4) with Status, Area, "
        "Owner and, when dated, Due. Recipe: .claude/docs/follow-ups-project.md.\n\n"
        "If this really is code work (a bug, a feature, a change a read decided "
        "on), retitle it as the work with a code-work prefix, e.g. `fix: ...` or `feat: ...` (`chore:` does not pass).",
        file=sys.stderr,
    )
    sys.exit(2)


if __name__ == "__main__":
    main()
