#!/usr/bin/env python3
"""
Threat model: these hooks guard against an agent merging a PR by accident or
without a review. They do not guard against a determined adversary who already
has a shell, who could call the GitHub merge API with curl and a token; no
string scan stops that. The deny-by-default allowlist (`allowed_merge`) is the
control. Obfuscation detection is best effort on top of it; every form the
#5193 security reviews flagged is denied and tested, and further
string-obfuscation findings are accepted residuals, not fixed here.

Shared code for the four merge-gate hooks. Only one exact merge form passes
(#5193): rounds of shell-parsing fixes kept finding forms where the PR the gate
read was not the PR that merged, so the gate does not parse merges; it
recognises the one `/ship` runs and denies every other merge attempt.

`is_gh_pr_merge` decides what counts as a merge attempt (`MERGE_RULES`; the
first rule that fires is named in the deny). Narrowed on 2026-10-31 at
Alexander's ask: the #5193 rule (`gh` or `github` anywhere plus `merge`
anywhere, or either one with any `$`) refused `--state merged`, `--json
mergeable` and commit bodies with a URL. The rules match words, not shell
syntax, so there is no wrapper list to keep complete (`trap`, `python -c`,
`git -c alias` are caught by position-free matching); in exchange they deny a
few harmless commands, such as `gh pr create --body "$(cat f.md)"`.
Backslash-newlines are removed first. Most rules then read that command and
again with quotes and backslashes removed, so `"g"h pr "mer"ge` counts; the
`$'` rule reads only the command, and the escape rule reads it with only
quotes removed, since stripping backslashes would erase the escape:

- `gh` as a word (a path ending in `/gh` counts) and `merge` as a whole word,
  anywhere. `merged`, `mergeable`, `mergeStateStatus` and `merge-base` are not
  the word (gh has no `merge-` subcommand).
- A merge mutation (`mergePullRequest`, `enablePullRequestAutoMerge`,
  `enqueuePullRequest`, `mergeBranch`) or the `/merges` endpoint anywhere;
  a `pulls/` path with `gh api`; `pulls/` or
  `graphql` with the word `merge`, so an API merge sent without `gh` stays
  caught.
- Any `$` or backtick with the word `merge`.
- Any `$` or backtick after a `gh` word (`gh pr edit "$B"` is denied; write
  the value literally), and the word `pr` or `api` (not in a URL path) after
  any `$` or backtick, so a program name in a variable (`$G pr view 1`)
  counts.
- `$(`, `${` or a backtick with `github`, an `api` word (not a URL path
  segment such as `/api/version`) or `pulls/`. A bare `$VAR` there does not
  count. This checkout's own path does not count as `github` (2026-12-12, at
  Alexander's ask: 897 of 936 refusals by this rule in five days were only
  that path): `<home>/src/github.com/2anki` written as an absolute or `~`
  path, and the `-src-github-com-2anki` scratchpad folder name. A URL, another
  owner's folder and every other `github` still count.
- The two bullets above, on a `$`, `$(`, `${` or a backtick next to `gh`,
  `pr`, `api`, `github` or `pulls/`, skip plain reads (2026-12-08, at
  Alexander's ask): when every `gh` in the command is one of `READ_ONLY_GH`
  written out literally where a command starts, those words are blanked
  before those rules read the text, so `for n in 1 2; do gh pr view $n;
  done` passes. A variable cannot change a subcommand that is already written
  out. One other `gh` anywhere (`gh api` included), or one of the words `eval`,
  `source`, `xargs`, `sh`, `bash`, `zsh`, `dash` or `ksh`, and nothing is
  blanked. Only the read's own words are blanked: a later `pr` or `api` word
  (`gh pr view $N > pr.md`) still counts. Every other rule still reads the
  whole command. Where a command starts is judged by the text before it, so a
  line of a heredoc or of a multi-line array counts too.
- Any `$'` at all, since an ANSI-C quote can encode either word; `$'` almost
  never appears in gh or git work (write `grep -vx main`, not `'^main$'`).
- A character escape (`\\x`, `\\u`, `\\U`, `\\c`, `\\0`-`\\7`) with `echo`,
  `printf`, `eval`, `$(`, a backtick, or a pipe into a shell or `xargs`.

`allowed_merge`: the only command that passes is the one `/ship` runs, the
whole trimmed command matching `gh pr merge <n> --repo 2anki/server --squash`
(or `--repo 2anki/2anki.net`), optionally followed by ` 2>&1`. Nothing may
precede or follow it. The number and repo come only from that match; the
hooks pass that repo literal to `gh pr view -R`, deny when `gh pr view` fails,
deny when its `url` is not `https://github.com/2anki/2anki.net/pull/<n>` for
that number, and (`deny_on_error`) deny when anything after detection raises,
because a hook that crashes lets the merge through.

There is no decoder; a false positive is denied with a message naming the rule
that fired and its fix (`trigger_reason`). Known limitation: a merge run from a
script file, another language, a gh alias defined earlier, a word rebuilt by a
pipe (`echo egrem | rev | xargs ...`), a glob (`gh pr m[e]rge`, `/usr/bin/g[h]`)
or a brace expansion (`gh pr m{e,}rge`)
is not seen.
That is a policy violation, like `CLAUDE_SKIP_SAFETY`, not a hook gap.

`changed_files` is the file list all four hooks gate on. `gh pr view --json
files` stops at a PR's first 100 files (#5172), so the list comes from the
paginated REST endpoint for 2anki/2anki.net: exact names, up to the 3000 files
GitHub returns, no diff-size limit. It is merged with the view's files, so it
never holds less than the view did, and it is complete only when it covers
every view file and is under GitHub's 3000-file cap; when the REST call fails
the view's files are returned and each hook falls back to what it checked
before.
"""
import json
import re
import subprocess
import sys

LINE_CONTINUATION = "\\\n"
OBFUSCATION = re.compile(r"[\"'\\]")
QUOTES = re.compile(r"[\"']")
GH_WORD = re.compile(r"\bgh\b", re.I)
MERGE_WORD = re.compile(r"\bmerge\b(?!-)", re.I)
GH_API = re.compile(r"\bgh\s+api\b", re.I)
BUILT_AT_RUN_TIME = re.compile(r"\$['({]|`")
ANSI_C_QUOTE = "$'"
CHARACTER_ESCAPE = re.compile(r"\\[xuUc0-7]")
DECODER = re.compile(
    r"\becho\b|\bprintf\b|\beval\b|\$\(|`|\|\s*(?:[^\s|]*/)?(?:sh|bash|zsh|dash|ksh|xargs)\b", re.I
)
RUNTIME_TERMS = ("github", "pulls/")
OWN_CHECKOUT = re.compile(
    r"(?<![^\s=:'\"(<>\[{,;|&`])(?:~|\$home|/home/[\w.-]+|/users/[\w.-]+)/src/github\.com/2anki(?![\w.-])"
    r"|-src-github-com-2anki(?![a-z0-9]*\.)",
    re.I,
)
MERGE_MUTATIONS = ("mergepullrequest", "enablepullrequestautomerge", "enqueuepullrequest", "mergebranch")
API_WORD = re.compile(r"(?<![/.\w-])api\b", re.I)
SUBCOMMAND_WORD = re.compile(r"(?<![/.\w-])(?:pr|api)\b", re.I)
FIRST_DOLLAR_OR_BACKTICK = re.compile(r"[$`]")
READ_ONLY_GH = (
    "pr view", "pr list", "pr checks", "pr diff",
    "issue view", "issue list",
    "run view", "run list", "run watch",
    "release view", "release list",
)
READ_CALL = re.compile(
    r"(^|[\n;&|]|(?<!=)\(|(?<![^\s;])(?:do|then|else|if|while|until|!)(?=[ \t]))[ \t]*"
    r"gh (?:" + "|".join(READ_ONLY_GH) + r")(?=[\s;&|)]|\Z)"
)
RUNS_TEXT_AGAIN = re.compile(r"\b(?:eval|source|xargs)\b|(?<![.\w-])(?:sh|bash|zsh|dash|ksh)\b", re.I)
CANONICAL_REPO = "2anki/2anki.net"
# `gh pr view --json author` reports the bot as `app/dependabot`; the GitHub UI
# and the REST API spell it `dependabot[bot]` (#4555, #5200).
DEPENDABOT_LOGINS = frozenset({"dependabot[bot]", "app/dependabot"})
ALLOWED_MERGE = re.compile(r"gh pr merge ([1-9][0-9]{0,8}) --repo (2anki/server|2anki/2anki\.net) --squash(?: 2>&1)?")
ALLOWED_FORM = "gh pr merge <n> --repo 2anki/server --squash"
VIEW_URL = re.compile(r"https://github\.com/([^/\s]+)/([^/\s]+)/pull/([0-9]+)")
REST_FILES_TIMEOUT_SECONDS = 20
REST_FILES_CAP = 3000
REST_FILES_JQ = ".[] | [.filename, .status, .additions, .deletions] | @json"
REST_STATUS_TO_CHANGE_TYPE = {
    "added": "ADDED",
    "removed": "DELETED",
    "modified": "MODIFIED",
    "renamed": "RENAMED",
    "copied": "COPIED",
    "changed": "CHANGED",
    "unchanged": "UNCHANGED",
}


def either(pattern, cmd, normalized):
    return bool(pattern.search(cmd) or pattern.search(normalized))


def names_gh_and_merge(cmd, normalized):
    return either(GH_WORD, cmd, normalized) and either(MERGE_WORD, cmd, normalized)


def names_merge_mutation(cmd, normalized):
    lowered = normalized.lower()
    return any(mutation in lowered for mutation in MERGE_MUTATIONS) or "/merges" in lowered


def calls_the_merge_api(cmd, normalized):
    lowered = normalized.lower()
    if "pulls/" in lowered and either(GH_API, cmd, normalized):
        return True
    return ("pulls/" in lowered or "graphql" in lowered) and either(MERGE_WORD, cmd, normalized)


def names_merge_with_a_dollar(cmd, normalized):
    return ("$" in cmd or "`" in cmd) and either(MERGE_WORD, cmd, normalized)


def is_built_at_run_time(cmd, normalized):
    if not either(BUILT_AT_RUN_TIME, cmd, normalized):
        return False
    lowered = normalized.lower()
    if either(GH_WORD, cmd, normalized) or either(API_WORD, cmd, normalized):
        return True
    lowered = OWN_CHECKOUT.sub("", lowered)
    return any(term in lowered for term in RUNTIME_TERMS)


def has_ansi_c_quote(cmd, normalized):
    return ANSI_C_QUOTE in cmd


def decodes_escapes(cmd, normalized):
    unquoted = QUOTES.sub("", cmd)
    return either(CHARACTER_ESCAPE, cmd, unquoted) and either(DECODER, cmd, normalized)


def has_a_dollar_after_gh(text):
    match = GH_WORD.search(text)
    if match is None:
        return False
    rest = text[match.start():]
    return "$" in rest or "`" in rest


def builds_text_after_gh(cmd, normalized):
    return has_a_dollar_after_gh(cmd) or has_a_dollar_after_gh(normalized)


def has_a_subcommand_after_a_dollar(text):
    match = FIRST_DOLLAR_OR_BACKTICK.search(text)
    return match is not None and SUBCOMMAND_WORD.search(text, match.start()) is not None


def builds_the_program_at_run_time(cmd, normalized):
    return has_a_subcommand_after_a_dollar(cmd) or has_a_subcommand_after_a_dollar(normalized)


MERGE_RULES = (
    (
        names_gh_and_merge,
        "it contains `gh` and the word `merge`",
        "keep the two out of one command: write a commit message with `git commit -F <file>` and "
        "pass a PR body with `--body-file`",
    ),
    (
        names_merge_mutation,
        "it names a merge mutation (`mergePullRequest`, `enablePullRequestAutoMerge`, "
        "`enqueuePullRequest`, `mergeBranch`) or the `/merges` endpoint",
        "keep it out of the command (search for it with a pattern such as `mergePull`)",
    ),
    (
        calls_the_merge_api,
        "it names a `pulls/` path with `gh api`, or `pulls/` or `graphql` with the word `merge`",
        "read PR data with `gh pr view --json` instead of `gh api` on `pulls/`, and keep `merge` out of a "
        "command that names an API path",
    ),
    (
        names_merge_with_a_dollar,
        "it pairs the word `merge` with a `$` or a backtick",
        "write the value literally; pass text that names `merge` with `--body-file`, or a commit "
        "message with `git commit -F <file>`",
    ),
    (
        has_ansi_c_quote,
        "it contains `$'` (an ANSI-C quote, or a `$` just before a single quote)",
        "drop the `$` before the quote; for a regex end anchor use a fixed match such as `grep -vx main`",
    ),
    (
        is_built_at_run_time,
        "it pairs `$(`, `${` or a backtick with `gh`, `github`, an `api` word or `pulls/`",
        "copy the value in literally or pass it with `--body-file`",
    ),
    (
        decodes_escapes,
        "it pairs a character escape (`\\x`, `\\u`, `\\U`, `\\c`, `\\0`-`\\7`) with `echo`, `printf`, "
        "`eval`, `$(`, a backtick, or a pipe into a shell or `xargs`",
        "write the characters literally",
    ),
    (
        builds_text_after_gh,
        "it has a `$` or a backtick after `gh`",
        "write values literally and pass a PR body with `--body-file`; only plain reads such as "
        "`gh pr view` may take a variable, with no other `gh` call, shell, `eval`, `source` or "
        "`xargs` in the command",
    ),
    (
        builds_the_program_at_run_time,
        "it has the word `pr` or `api` after a `$` or a backtick",
        "write the program name and values literally",
    ),
)


VARIABLE_RULES = frozenset({is_built_at_run_time, builds_text_after_gh, builds_the_program_at_run_time})


def without_reads(cmd, normalized):
    """The command with its literal gh reads blanked, or unchanged when it does more than read."""
    if either(RUNS_TEXT_AGAIN, cmd, normalized):
        return cmd, normalized
    blanked = READ_CALL.sub(r"\1 read", cmd)
    blanked_normalized = OBFUSCATION.sub("", blanked)
    if either(GH_WORD, blanked, blanked_normalized):
        return cmd, normalized
    return blanked, blanked_normalized


def fired_rule(cmd):
    cmd = cmd.replace(LINE_CONTINUATION, "")
    normalized = OBFUSCATION.sub("", cmd)
    blanked = without_reads(cmd, normalized)
    for rule in MERGE_RULES:
        detects, _, _ = rule
        texts = blanked if detects in VARIABLE_RULES else (cmd, normalized)
        if detects(*texts):
            return rule
    return None


def is_gh_pr_merge(cmd):
    if not isinstance(cmd, str):
        return False
    return fired_rule(cmd) is not None


def allowed_merge(cmd):
    """(number, repo) when the command is exactly the merge /ship runs, else None."""
    if not isinstance(cmd, str):
        return None
    match = ALLOWED_MERGE.fullmatch(cmd.strip(" \n"))
    return (match.group(1), match.group(2)) if match else None


def trigger_reason(cmd):
    rule = fired_rule(cmd)
    if rule is None:
        return ("it is not the merge /ship runs", "run that merge exactly as written")
    return rule[1], rule[2]


def merge_form_violation(cmd):
    if allowed_merge(cmd) is not None:
        return None
    reason, fix = trigger_reason(cmd)
    return (
        f"Refusing this command: {reason}, so the merge hooks treat it as a merge attempt, and "
        f"they accept only the merge /ship runs, exactly `{ALLOWED_FORM}` (or `--repo "
        f"{CANONICAL_REPO}`), alone in the Bash call. If this is not a merge, {fix}."
    )


def deny_on_error(gate, cmd, deny):
    """Run a hook's gate for a detected merge; an exception denies instead of crashing open."""
    try:
        gate(cmd)
    except Exception as exc:
        deny(
            f"Refusing this merge: the merge gate failed ({type(exc).__name__}) before it could "
            "check the PR, and a failed gate does not let a merge through. Run the merge again."
        )


def view_failed_violation(number):
    return (
        f"Refusing this merge: gh pr view could not read PR {number}, so the gate cannot check it. "
        "Fix gh (auth, network) and run the merge again."
    )


def pr_number(pr_data):
    candidate = pr_data.get("number")
    if isinstance(candidate, bool) or not isinstance(candidate, (int, str)):
        return None
    text = str(candidate)
    return text if text.isdigit() else None


def view_repo_reason(pr_data, number):
    url = pr_data.get("url")
    match = VIEW_URL.fullmatch(url) if isinstance(url, str) else None
    if match is None:
        return "gh pr view returned no readable PR url"
    owner, repo, viewed = match.groups()
    if f"{owner}/{repo}" != CANONICAL_REPO:
        return f"gh pr view resolved a PR in {owner[:80]}/{repo[:80]}"
    if viewed != number:
        return f"gh pr view resolved PR {viewed}, not PR {number}"
    if pr_number(pr_data) != number:
        return "gh pr view's number and url disagree"
    return None


def view_repo_violation(pr_data, number):
    reason = view_repo_reason(pr_data, number)
    if reason is None:
        return None
    return (
        f"Refusing this merge: {reason}, so the gate cannot be sure it read the PR being "
        f"merged. Merge with `{ALLOWED_FORM}`."
    )


def rest_files_args(number):
    return [
        "gh", "api", "--paginate",
        f"repos/{CANONICAL_REPO}/pulls/{number}/files?per_page=100",
        "--jq", REST_FILES_JQ,
    ]


def parse_rest_line(line):
    row = json.loads(line)
    if not (isinstance(row, list) and len(row) == 4 and isinstance(row[0], str) and isinstance(row[1], str)):
        raise ValueError("unexpected REST file row")
    path, status, additions, deletions = row
    return {
        "path": path,
        "changeType": REST_STATUS_TO_CHANGE_TYPE.get(status, status.upper()),
        "additions": additions,
        "deletions": deletions,
    }


def fetch_rest_files(number, tag):
    try:
        result = subprocess.run(
            rest_files_args(number),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=REST_FILES_TIMEOUT_SECONDS,
        )
    except (subprocess.TimeoutExpired, OSError) as exc:
        sys.stderr.write(f"{tag} could not list the PR's files over REST ({exc}); using gh pr view's.\n")
        return None
    if result.returncode != 0:
        sys.stderr.write(
            f"{tag} REST file list failed; using gh pr view's. "
            f"stderr: {result.stderr.strip()[:300]}\n"
        )
        return None
    try:
        return [parse_rest_line(line) for line in result.stdout.split("\n") if line.strip()]
    except ValueError:
        sys.stderr.write(f"{tag} could not parse the REST file list; using gh pr view's.\n")
        return None


def view_files(pr_data):
    files = pr_data.get("files")
    if not isinstance(files, list):
        return []
    return [entry for entry in files if isinstance(entry, dict)]


def changed_files(pr_data, number, tag):
    """(files, complete): every changed file, or gh pr view's files and False when REST fails."""
    viewed = view_files(pr_data)
    listed = fetch_rest_files(number, tag) if isinstance(number, str) and number.isdigit() else None
    if listed is None:
        return viewed, False
    listed_paths = {entry["path"] for entry in listed}
    missing = [entry for entry in viewed if not isinstance(entry.get("path"), str) or entry["path"] not in listed_paths]
    return listed + missing, not missing and len(listed) < REST_FILES_CAP
