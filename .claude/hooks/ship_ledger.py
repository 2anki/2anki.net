#!/usr/bin/env python3
"""
The /ship review ledger: one line per reviewer verdict, kept per machine at
`<git common dir>/ship-review-ledger`, next to `ship-deploy.lock`, so it is
shared by every worktree and never committed.

Record a verdict (run from the checkout root, one call per reviewer):

    python3 .claude/hooks/ship_ledger.py record <pr> <full sha> <pass|block> <scope>

The SHA is the 40 lowercase hex characters git prints, taken as given: no
trimming or case folding. The scope is one of `engineering`, `security`,
`migration`, `reach` (trimmed and lowercased); any other label is refused.
`check-ship-review-ledger.py` reads the ledger before the pass marker is
posted, and refuses a record command with a value that is not written out
(.claude/commands/ship.md
step 2). The ledger is append-only; the orchestrator writes it, so a false
line is still possible. The point is that skipping a second review after a
block now takes a false line in a named file rather than a silently skipped
step.

A reach verdict may name the body file the reach reviewer read:

    python3 .claude/hooks/ship_ledger.py record <pr> <full sha> <pass|block-body> reach <absolute path>

`block-body` is the reach reviewer's verdict that every BLOCKING finding is
body-only: a missing or wrong row in `## Who else this reaches` whose named
test already exists at the head. An unproven "unchanged", "byte-for-byte" or
"no behaviour change" claim is never body-only. It is refused for any other scope, it must
name its body file, and a plain `block` names none. The body file must be a
regular file outside `/dev/` and `/proc/`, and its digest is taken when the
line is recorded, so record with the exact file the reviewer read.

Each line is tab-separated: UTC time, PR number, SHA, verdict, scope, and the
`git patch-id --verbatim` of the PR's diff against its merge base with
`origin/main` (`-` when it could not be computed), plus, on a reach line that
named a body file, a seventh field: the sha256 of that body with line endings
folded and leading and trailing whitespace dropped (`body_digest`). Six-field lines parse as
before. `--verbatim` keeps
whitespace, so two SHAs share a patch-id only when their diffs match byte for
byte, which is how a rebase that did not change the patch keeps its review.
It needs git 2.39 or later; on an older git no patch-id is computed and only
the exact SHA counts (never `--stable`, which ignores whitespace and would let
a pass carry to an indentation change).

A head needs an `engineering` pass, plus `security` when the change touches a
hard rail (`hard_rails.py` on the changed files and the diff), `migration`
when a path starts with `migrations/` or `src/data_layer/public/`, and
`reach` when the diff touches `src/` or `web/src/` and a commit subject in
`<merge-base>..<sha>` is feat/fix/perf/refactor (or the subjects cannot be
read). When the change itself cannot be read, all four are required.

The rail check is the union of origin/main's copy of `hard_rails.py`, the
copy this checkout imported, and, when the PR changes `hard_rails.py`, the
PR's own lists (parsed, never run, and applied with origin/main's code), so a
PR cannot drop a rail from its own review (#6147). When origin/main's copy or
the PR's lists cannot be read, all four are required.

Exact revert: when the verbatim patch-id of `<merge-base>..<sha>` equals that
of `git diff M M^` for one of the last 20 first-parent commits M of
`origin/main`, and no changed path is under `migrations/`, no scope is
required; a recorded block that no later same-scope pass answers still
refuses. Git computes this; there is no label to claim. A re-land is not a
revert: when the PR's patch-id also equals the forward patch of any
first-parent commit in the whole history of the PR's changed paths (one
streamed `git log -p` into `git patch-id --verbatim`; a revert of a revert
brings back a change that was rolled back), the normal scopes apply. Any git
error or a timeout counts as a re-land. The PR title
counts as a subject for `reach` when the caller passes it (the merge gate
does; the marker hook cannot read it without a network call).

A block on a head clears only with a new commit that changes the patch and a
fresh same-scope review, with one exception: a `block-body` on the same patch
clears when a `reach` pass for that patch, recorded after it, read a body
whose digest differs from the block's. The merge gate also passes the live PR
body, and then only a clearing pass that read that body counts, so an edit
after the pass needs another reach pass. With no patch-id (old git, or the
head not local) only the exact SHA is the same patch, so a `block-body` on
another SHA is handled like any earlier-head block: a later reach pass for
this SHA answers it and the live body is not compared, as for a plain block.
Every other block, a plain `reach` block included, refuses until the patch
changes.

Carried passes (2026-12-12, at Alexander's ask: 72% of review verdicts came
from round two or later). An `engineering` or `reach` pass on an earlier head
of the same PR counts for this one in two cases, and only these (both can apply
along a chain of heads):

- Fix of a block: this head has a fresh same-scope pass that answers a block
  still open until now, and the pass being carried covers the blocked head.
  The scope that blocked reviews the fix; the others are not rerun. A push
  that answers no block gets no carry from this case. A body-only
  `block-body` found nothing in the code, so it opens no carry: a code push
  after one needs every scope reviewed again. It also ends the carry of a
  plain block recorded before it, unless a same-scope pass came in between,
  even when the `block-body` is on the fix itself.
- Added test files only: every change of the reviewed head is byte-identical
  here, test files included, and what this head adds is whole new
  `*.test.ts(x)` files under `src/` and `web/src/`. An edit to an existing or
  already reviewed test file needs the review.

Nothing carries from a head the same scope blocked, whatever was recorded on
that head later, and a late pass on an older head (an ancestor of the blocked
one, or one first recorded before it) answers no newer block. A pass on
another head answers a block only when `git merge-base --is-ancestor` exits 1;
a git error or a timeout answers nothing.

`security` and `migration` passes never carry.

`head_violation` is the one check, used by `check-ship-review-ledger.py` when
a marker is posted and by `check-merge-status.py` at merge time.
"""
import ast
import contextlib
import datetime
import hashlib
import os
import re
import stat
import subprocess
import sys
import time
import types

HOOKS_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HOOKS_DIR)

import hard_rails  # noqa: E402

LEDGER_NAME = "ship-review-ledger"
BODY_ONLY_BLOCK = "block-body"
VERDICTS = ("pass", "block", BODY_ONLY_BLOCK)
BLOCK_VERDICTS = ("block", BODY_ONLY_BLOCK)
BODY_SCOPE = "reach"
SCOPES = ("engineering", "security", "migration", "reach")
BASE_SCOPES = ("engineering",)
CARRIED_SCOPES = ("engineering", "reach")
MIGRATION_ROOTS = ("migrations/", "src/data_layer/public/")
REACH_ROOTS = ("src/", "web/src/")
TEST_FILES = ("src/**/*.test.ts", "src/**/*.test.tsx", "web/src/**/*.test.ts", "web/src/**/*.test.tsx")
REACH_SUBJECT = re.compile(r"^(feat|fix|perf|refactor)(\([^)]*\))?!?:", re.IGNORECASE)
REVERT_WINDOW = 20
RELAND_TIMEOUT_SECONDS = 25
PINNED_GIT_CONFIG = (
    "diff.relative=false",
    "diff.noprefix=false",
    "diff.mnemonicPrefix=false",
    "diff.renames=false",
    "core.quotePath=false",
    "diff.algorithm=myers",
    "diff.context=3",
    "diff.interHunkContext=0",
    "diff.indentHeuristic=true",
    "diff.suppressBlankEmpty=false",
    "diff.submodule=short",
    "log.follow=false",
    "log.showSignature=false",
    "core.attributesFile=/dev/null",
)
UNSET_GIT_ENV = (
    "GIT_DIFF_OPTS",
    "GIT_EXTERNAL_DIFF",
    "GIT_DIFF_PATH_COUNTER",
    "GIT_DIFF_PATH_TOTAL",
    "GIT_GLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_LITERAL_PATHSPECS",
)
DIFF_CONTENT_ARGS = ("--text", "--full-index", "--diff-algorithm=myers")
RELAND_LOG_ARGS = (
    "log", "-O/dev/null", "--first-parent", "--diff-merges=first-parent", "--full-diff", "-p",
    *DIFF_CONTENT_ARGS, "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--format=commit %H",
)
REVERT_EXCLUDED_ROOT = "migrations/"
PR_NUMBER = re.compile(r"[1-9][0-9]{0,8}")
RECORDED_AT = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
RECORDED_AT_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
FULL_SHA = re.compile(r"[0-9a-f]{40}")
PATCH_ID = re.compile(r"[0-9a-f]{40}")
BODY_DIGEST = re.compile(r"[0-9a-f]{64}")
MAX_BODY_BYTES = 1_000_000
SPECIAL_ROOTS = ("/dev/", "/proc/")
GIT_VERSION = re.compile(r"git version (\d+)\.(\d+)")
VERBATIM_MIN_GIT = (2, 39)
NO_PATCH_ID = "-"
BASE_REF = "origin/main"
HARD_RAILS_PATH = ".claude/hooks/hard_rails.py"
RAIL_LISTS = ("NAME_GLOBS", "EXPLICIT_PREFIXES", "EXPLICIT_FILES", "CONTENT_TRIGGERS")
RAILS_FUNCTIONS = ("rail_paths", "rail_content_hits")
GIT_TIMEOUT_SECONDS = 30
NOT_ANCESTOR_EXIT = 1
CHECK_BUDGET_SECONDS = 15
USAGE = (
    "usage: python3 .claude/hooks/ship_ledger.py record <pr> <full sha> <pass|block> "
    "<engineering|security|migration|reach>\n"
    "       python3 .claude/hooks/ship_ledger.py record <pr> <full sha> <pass|block-body> reach "
    "<absolute path of the body file the reach reviewer read>"
)


class LedgerError(Exception):
    def __init__(self, path, line_number):
        super().__init__(f"{path} line {line_number} does not parse")
        self.path = path
        self.line_number = line_number


class Entry:
    def __init__(self, pr, sha, verdict, scope, patch_id, body_hash=None):
        self.pr = pr
        self.sha = sha
        self.verdict = verdict
        self.scope = scope
        self.patch_id = patch_id
        self.body_hash = body_hash

    def is_block(self):
        return self.verdict in BLOCK_VERDICTS

    def same_change(self, sha, patch_id):
        if self.sha == sha:
            return True
        return patch_id is not None and self.patch_id == patch_id


class Budget:
    deadline = None


def seconds_left(cap):
    if Budget.deadline is None:
        return cap
    return min(cap, Budget.deadline - time.monotonic())


@contextlib.contextmanager
def check_budget(seconds):
    previous = Budget.deadline
    Budget.deadline = time.monotonic() + seconds
    try:
        yield
    finally:
        Budget.deadline = previous


def git_command(args):
    pinned = [part for setting in PINNED_GIT_CONFIG for part in ("-c", setting)]
    return ["git", *pinned, *args]


def git_env():
    return {key: value for key, value in os.environ.items() if key not in UNSET_GIT_ENV}


def completed_git(args, cwd, stdin=None):
    timeout = seconds_left(GIT_TIMEOUT_SECONDS)
    if timeout <= 0:
        return None
    try:
        return subprocess.run(
            git_command(args),
            cwd=cwd,
            env=git_env(),
            input=stdin,
            capture_output=True,
            timeout=timeout,
        )
    except (subprocess.TimeoutExpired, OSError):
        return None


def run_git(args, cwd, stdin=None):
    result = completed_git(args, cwd, stdin)
    if result is None or result.returncode != 0:
        return None
    return result.stdout


def git_answered_not_ancestor(older, newer, cwd):
    result = completed_git(["merge-base", "--is-ancestor", older, newer], cwd)
    return result is not None and result.returncode == NOT_ANCESTOR_EXIT


def text(output):
    return output.decode("utf-8", "replace").strip()


def git_version(cwd):
    output = run_git(["--version"], cwd)
    if output is None:
        return None
    match = GIT_VERSION.match(text(output))
    return (int(match.group(1)), int(match.group(2))) if match else None


def supports_verbatim(version):
    return version is not None and version >= VERBATIM_MIN_GIT


def toplevel(cwd):
    output = run_git(["rev-parse", "--show-toplevel"], cwd)
    if output is None:
        return None
    root = os.fsdecode(output.rstrip(b"\n"))
    return root or None


def ledger_path(cwd):
    output = run_git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd)
    if output is None:
        return None
    common_dir = text(output)
    return os.path.join(common_dir, LEDGER_NAME) if common_dir else None


def merge_base(sha, cwd):
    output = run_git(["merge-base", BASE_REF, sha], cwd)
    return text(output) if output else None


def pr_diff(base, sha, cwd, pathspecs=()):
    return run_git(
        [
            "diff", "--no-relative", "-O/dev/null", *DIFF_CONTENT_ARGS, "--no-ext-diff", "--no-textconv",
            "--no-color", "--no-renames", base, sha, *(("--", *pathspecs) if pathspecs else ()),
        ],
        cwd,
    )


def verbatim_patch_id(diff, cwd):
    if not diff:
        return None
    output = run_git(["patch-id", "--verbatim"], cwd, stdin=diff)
    if output is None:
        return None
    fields = text(output).split()
    if fields and PATCH_ID.fullmatch(fields[0]):
        return fields[0]
    return None


def patch_id(sha, cwd):
    if not supports_verbatim(git_version(cwd)):
        return None
    base = merge_base(sha, cwd)
    if base is None:
        return None
    return verbatim_patch_id(pr_diff(base, sha, cwd), cwd)


class ReviewedCode:
    """What a head changes outside test files (a patch-id) and, per test file it changes, a digest of that diff."""

    def __init__(self, code_id, tests):
        self.code_id = code_id
        self.tests = tests

    def only_adds_tests_to(self, reviewed):
        """Same code, every reviewed test change byte for byte, and nothing else but whole new test files."""
        if self.code_id != reviewed.code_id:
            return False
        if any(self.tests.get(path) != change for path, change in reviewed.tests.items()):
            return False
        return all(is_new for path, (_, is_new) in self.tests.items() if path not in reviewed.tests)


def test_changes(diff):
    """{header line: (digest of the file's diff, whether it creates the file)} for each file in `diff`."""
    changes = {}
    for chunk in re.split(rb"(?m)^(?=diff --git )", diff):
        if chunk:
            header, _, body = chunk.partition(b"\n")
            changes[header] = (hashlib.sha256(chunk).hexdigest(), body.startswith(b"new file mode 100644\n"))
    return changes


def reviewed_code(sha, cwd):
    """The `ReviewedCode` of `sha`, or None when git cannot say or nothing outside test files changed."""
    if not supports_verbatim(git_version(cwd)):
        return None
    base = merge_base(sha, cwd)
    if base is None:
        return None
    code_id = verbatim_patch_id(pr_diff(base, sha, cwd, (".", *(f":(exclude,glob){glob}" for glob in TEST_FILES))), cwd)
    tests = pr_diff(base, sha, cwd, tuple(f":(glob){glob}" for glob in TEST_FILES))
    if code_id is None or tests is None:
        return None
    return ReviewedCode(code_id, test_changes(tests))


def changed_names(base, sha, cwd):
    """Every path changed between `base` and `sha`, byte-exact: NUL-separated, never stripped or C-quoted."""
    names = run_git(["diff", "--no-relative", "--no-renames", "--name-only", "-z", base, sha], cwd)
    if names is None:
        return None
    return [os.fsdecode(name) for name in names.split(b"\0") if name]


def commit_subjects(base, sha, cwd):
    output = run_git(["log", "--format=%s", f"{base}..{sha}"], cwd)
    return None if output is None else text(output).splitlines()


def read_change(sha, cwd):
    base = merge_base(sha, cwd)
    if base is None:
        return None
    paths = changed_names(base, sha, cwd)
    diff = pr_diff(base, sha, cwd)
    if paths is None or diff is None:
        return None
    return paths, diff.decode("utf-8", "replace"), commit_subjects(base, sha, cwd)


def needs_reach(paths, subjects):
    if not any(path.startswith(REACH_ROOTS) for path in paths):
        return False
    if subjects is None:
        return True
    return any(REACH_SUBJECT.match(subject.strip()) for subject in subjects)


def rails_source(ref, cwd):
    output = run_git(["show", "--no-textconv", f"{ref}:{HARD_RAILS_PATH}"], cwd)
    if output is None:
        return None
    try:
        return output.decode("utf-8")
    except UnicodeDecodeError:
        return None


def load_rails(source, name, lists=None):
    """`source` run as a module named `name`, with `lists` replacing its rail lists, or None when it does not load."""
    module = types.ModuleType(name)
    try:
        exec(compile(source, f"{BASE_REF}:{HARD_RAILS_PATH} as {name}", "exec"), module.__dict__)
    except BaseException:
        return None
    if not all(callable(getattr(module, function, None)) for function in RAILS_FUNCTIONS):
        return None
    if lists:
        vars(module).update(lists)
    return module


def rail_list_assignments(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            targets = node.targets
        elif isinstance(node, (ast.AugAssign, ast.AnnAssign)):
            targets = [node.target]
        else:
            continue
        for target in targets:
            for name in ast.walk(target):
                if isinstance(name, ast.Name) and name.id in RAIL_LISTS:
                    yield name.id, node


def rail_lists(source):
    """The PR copy's rail lists, read without running it, or None unless each is one top-level tuple of strings."""
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return None
    found = {}
    for name, node in rail_list_assignments(tree):
        if name in found or node not in tree.body or not isinstance(node, ast.Assign) or len(node.targets) != 1:
            return None
        if not isinstance(node.targets[0], ast.Name):
            return None
        try:
            value = ast.literal_eval(node.value)
        except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
            return None
        if not isinstance(value, tuple) or not all(isinstance(item, str) for item in value):
            return None
        found[name] = value
    return found if set(found) == set(RAIL_LISTS) else None


def rail_classifiers(sha, paths, cwd):
    """The classifiers whose union decides `security`, or None when one cannot be read (every scope is then required).

    origin/main's copy always counts, and so does the copy this checkout imported. When the PR changes
    `hard_rails.py`, its own lists count too, applied with origin/main's code: the PR's file is parsed, never run.
    """
    base_source = rails_source(BASE_REF, cwd)
    base = None if base_source is None else load_rails(base_source, "hard_rails_base")
    if base is None:
        return None
    classifiers = [hard_rails, base]
    if HARD_RAILS_PATH in paths:
        head_source = rails_source(sha, cwd)
        lists = None if head_source is None else rail_lists(head_source)
        head = None if lists is None else load_rails(base_source, "hard_rails_head", lists)
        if head is None:
            return None
        classifiers.append(head)
    return classifiers


def touches_a_rail(classifiers, paths, diff):
    """Whether any classifier hits, or None when one of them fails."""
    try:
        return any(bool(rails.rail_paths(paths)) or bool(rails.rail_content_hits(diff)) for rails in classifiers)
    except Exception:
        return None


def required_scopes(sha, cwd, extra_subjects=(), extra_paths=()):
    change = read_change(sha, cwd)
    if change is None:
        return SCOPES
    local_paths, diff, subjects = change
    paths = local_paths + [path for path in extra_paths if isinstance(path, str) and path not in local_paths]
    if subjects is not None:
        subjects = subjects + [subject for subject in extra_subjects if isinstance(subject, str)]
    classifiers = rail_classifiers(sha, paths, cwd)
    rail = None if classifiers is None else touches_a_rail(classifiers, paths, diff)
    if rail is None:
        return SCOPES
    scopes = list(BASE_SCOPES)
    if rail:
        scopes.append("security")
    if any(path.startswith(MIGRATION_ROOTS) for path in paths):
        scopes.append("migration")
    if needs_reach(paths, subjects):
        scopes.append("reach")
    return tuple(scopes)


def reverted_commit(sha, cwd, extra_paths=()):
    """The commit among origin/main's last REVERT_WINDOW first-parent commits that `sha` exactly reverts, or None.

    `extra_paths` is the file list GitHub reports; a path it names that the local diff lacks means the local
    `origin/main` is stale, so the PR is not treated as an exact revert.
    """
    if not supports_verbatim(git_version(cwd)):
        return None
    base = merge_base(sha, cwd)
    if base is None:
        return None
    paths = changed_names(base, sha, cwd)
    if paths is None or any(path.startswith(REVERT_EXCLUDED_ROOT) for path in paths):
        return None
    if any(path not in paths for path in extra_paths):
        return None
    target = verbatim_patch_id(pr_diff(base, sha, cwd), cwd)
    if target is None:
        return None
    listed = run_git(["rev-list", "--first-parent", "-n", str(REVERT_WINDOW), BASE_REF], cwd)
    for commit in text(listed or b"").splitlines():
        if verbatim_patch_id(pr_diff(commit, commit + "^", cwd), cwd) == target:
            return None if relands_a_commit(target, paths, cwd) else commit
    return None


def forward_patch_ids(paths, cwd):
    """Verbatim patch-ids of every first-parent commit on origin/main touching `paths`, or None on any git failure."""
    budget = seconds_left(RELAND_TIMEOUT_SECONDS)
    if budget <= 0:
        return None
    deadline = time.monotonic() + budget
    log_args = git_command(["--literal-pathspecs", *RELAND_LOG_ARGS, BASE_REF, "--", *paths])
    try:
        log = subprocess.Popen(log_args, cwd=cwd, env=git_env(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        return None
    try:
        ids = subprocess.Popen(
            git_command(["patch-id", "--verbatim"]), cwd=cwd, env=git_env(), stdin=log.stdout,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
    except OSError:
        log.kill()
        log.wait()
        return None
    log.stdout.close()
    try:
        output, _ = ids.communicate(timeout=max(0.0, deadline - time.monotonic()))
        log.wait(timeout=max(0.0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        for process in (log, ids):
            process.kill()
            process.wait()
        ids.stdout.close()
        return None
    if log.returncode != 0 or ids.returncode != 0:
        return None
    return {line.split()[0] for line in text(output).splitlines() if line.split()}


def relands_a_commit(target, paths, cwd):
    """True when `target` is the forward patch of any first-parent commit on origin/main (fails closed to True)."""
    if not paths:
        return True
    forward = forward_patch_ids(paths, cwd)
    return forward is None or target in forward


def is_recorded_at(value):
    if not RECORDED_AT.fullmatch(value):
        return False
    try:
        datetime.datetime.strptime(value, RECORDED_AT_FORMAT)
    except ValueError:
        return False
    return True


def body_digest(body):
    """sha256 of a PR body with line endings folded to `\\n` and leading and trailing whitespace dropped.

    `gh pr view --jq .body` adds a newline and the web editor writes CRLF; neither is a body change.
    """
    folded = body.replace("\r\n", "\n").replace("\r", "\n").strip()
    return hashlib.sha256(folded.encode("utf-8")).hexdigest()


def is_special_path(path):
    return any(candidate.startswith(SPECIAL_ROOTS) for candidate in (path, os.path.realpath(path)))


def body_file_digest(path):
    """The digest of the regular file at absolute `path`, or None for a relative, special or unreadable path."""
    if not os.path.isabs(path) or is_special_path(path):
        return None
    resolved = os.path.realpath(path)
    try:
        if not stat.S_ISREG(os.stat(resolved).st_mode):
            return None
        with open(resolved, "rb") as body:
            if not stat.S_ISREG(os.fstat(body.fileno()).st_mode):
                return None
            return body_digest(body.read(MAX_BODY_BYTES).decode("utf-8", "replace"))
    except OSError:
        return None


def body_fields_error(verdict, scope, has_body):
    """Why a verdict, scope and body-file combination is not allowed, or None.

    A body digest belongs only on a reach line, a body-only block must carry one, and a plain block never does.
    """
    if verdict == BODY_ONLY_BLOCK and scope != BODY_SCOPE:
        return (
            "a body-only block (`block-body`) is only a `reach` verdict; an engineering, security or migration "
            "block clears only with a new commit that changes the patch"
        )
    if has_body and scope != BODY_SCOPE:
        return "a body file goes only with a `reach` verdict (only a `reach` verdict reads the body)"
    if verdict == BODY_ONLY_BLOCK and not has_body:
        return "a body-only block needs the body file the reach reviewer read"
    if verdict == "block" and has_body:
        return "a plain block takes no body file; record `block-body` when every BLOCKING finding is body-only"
    return None


def parse_line(line):
    fields = line.rstrip("\n").split("\t")
    if len(fields) not in (6, 7):
        return None
    recorded_at, pr, sha, verdict, scope, patch = fields[:6]
    body = fields[6] if len(fields) == 7 else None
    if not is_recorded_at(recorded_at):
        return None
    if not (PR_NUMBER.fullmatch(pr) and FULL_SHA.fullmatch(sha) and verdict in VERDICTS and scope in SCOPES):
        return None
    if patch != NO_PATCH_ID and not PATCH_ID.fullmatch(patch):
        return None
    if body is not None and not BODY_DIGEST.fullmatch(body):
        return None
    if body_fields_error(verdict, scope, body is not None):
        return None
    return Entry(pr, sha, verdict, scope, None if patch == NO_PATCH_ID else patch, body)


def read_entries(path):
    try:
        with open(path, "rb") as ledger:
            raw_lines = ledger.read().split(b"\n")
    except FileNotFoundError:
        return []
    entries = []
    for number, raw in enumerate(raw_lines, start=1):
        try:
            line = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise LedgerError(path, number) from None
        if not line.strip():
            continue
        entry = parse_line(line)
        if entry is None:
            raise LedgerError(path, number)
        entries.append(entry)
    return entries


def format_line(pr, sha, verdict, scope, patch, now, body=None):
    fields = [now, pr, sha, verdict, scope, patch or NO_PATCH_ID]
    return "\t".join(fields + ([body] if body else [])) + "\n"


def body_answers(mine, index, sha, patch, live_digest):
    """The later reach passes for this change that read a body other than the one the body-only block at `index` read.

    Returns all of them and, when `live_digest` (the merge gate's reading of the PR body) is given, only those
    that read that live body; without it the two lists are the same.
    """
    block = mine[index]
    answers = [
        later for later in mine[index + 1:]
        if later.verdict == "pass" and later.scope == BODY_SCOPE and later.same_change(sha, patch)
        and later.body_hash is not None and later.body_hash != block.body_hash
    ]
    if live_digest is None:
        return answers, answers
    return answers, [later for later in answers if later.body_hash == live_digest]


def same_change_block_reason(mine, index, sha, patch, live_digest):
    entry = mine[index]
    short = sha[:7]
    if entry.verdict != BODY_ONLY_BLOCK:
        return (
            f"the ledger records a `{entry.scope}` block for {entry.sha[:7]}, which carries the same "
            f"change as {short}; a block clears only with a new commit that changes the patch and a "
            "fresh review of that commit"
        )
    answers, live_answers = body_answers(mine, index, sha, patch, live_digest)
    if live_answers:
        return None
    if answers:
        return (
            f"the ledger records a body-only `reach` block for {entry.sha[:7]}, and the PR body changed after "
            "the reach pass that cleared it; save the live body to the body file, rerun the reach reviewer "
            "on it and record its verdict with that body file"
        )
    return (
        f"the ledger records a body-only `reach` block for {entry.sha[:7]}, which carries the same change as "
        f"{short}, and no `reach` pass recorded after it read an edited body (a pass on the same body, or one "
        "recorded with no body file, does not count); fix the rows in the body file, `gh pr edit` the PR "
        "with it, rerun the reach reviewer on it and record the pass with that body file"
    )


class Coverage:
    """Which recorded passes of one PR count for a head: its own, and the ones the carry rules let through."""

    def __init__(self, mine, cwd):
        self.mine = mine
        self.cwd = cwd
        self.code = {}

    def code_of(self, sha):
        if sha not in self.code:
            self.code[sha] = reviewed_code(sha, self.cwd)
        return self.code[sha]

    def only_adds_tests(self, sha, reviewed_sha):
        head, reviewed = self.code_of(sha), self.code_of(reviewed_sha)
        return head is not None and reviewed is not None and head.only_adds_tests_to(reviewed)

    def own_passes(self, scope, sha, patch):
        return {
            index for index, entry in enumerate(self.mine)
            if entry.verdict == "pass" and entry.scope == scope and entry.same_change(sha, patch)
        }

    def blocks_answered_by(self, sha, patch):
        """The code blocks on other heads that stayed open until a pass recorded for this head answered them.

        A body-only block is never answered here: it found nothing wrong in the code, so a later code push answers
        no code review and carries nothing. It does supersede: when the first later same-scope pass or body-only
        block is the body-only block, the plain block before it opens no carry.
        """
        answered = []
        for index, block in enumerate(self.mine):
            if block.verdict != "block" or block.same_change(sha, patch):
                continue
            later = [
                entry for entry in self.mine[index + 1:]
                if entry.scope == block.scope and entry.verdict in ("pass", BODY_ONLY_BLOCK)
            ]
            if later and later[0].verdict == "pass" and later[0].same_change(sha, patch):
                answered.append(block)
        return answered

    def is_blocked(self, scope, sha, patch):
        patches = {patch} | {entry.patch_id for entry in self.mine if entry.sha == sha}
        return any(
            entry.is_block() and entry.scope == scope and any(entry.same_change(sha, known) for known in patches)
            for entry in self.mine
        )

    def first_recorded(self, sha):
        return next(index for index, entry in enumerate(self.mine) if entry.sha == sha)

    def answers(self, passed, blocked, sha, patch):
        """Whether the pass at index `passed` answers the block at index `blocked` for this head.

        It must be recorded later, and a carried pass must also be for a head that came after the blocked one: a
        late verdict on an older head says nothing about a newer block.
        """
        if passed <= blocked:
            return False
        reviewed = self.mine[passed]
        if reviewed.same_change(sha, patch):
            return True
        block = self.mine[blocked]
        if not git_answered_not_ancestor(reviewed.sha, block.sha, self.cwd):
            return False
        return self.first_recorded(reviewed.sha) > self.first_recorded(block.sha)

    def sources(self, sha, patch):
        """The heads whose passes may count for this one: the blocked heads it fixes, and those it only adds tests to."""
        fixed = self.blocks_answered_by(sha, patch)
        heads = {entry.sha: entry for entry in self.mine if entry.sha != sha}.values()
        return fixed + [entry for entry in heads if entry not in fixed and self.only_adds_tests(sha, entry.sha)]

    def passes(self, scope, sha, patch):
        """This head's own passes for `scope`, else every pass that carries to it.

        Nothing carries from or through a head that `scope` itself blocked: a later pass on that same head does
        not clear the block there, so it does not clear it here either.
        """
        own = self.own_passes(scope, sha, patch)
        if own or scope not in CARRIED_SCOPES:
            return own
        carried, visited, queue = set(), {sha}, self.sources(sha, patch)
        while queue:
            head = queue.pop()
            if head.sha in visited:
                continue
            visited.add(head.sha)
            if self.is_blocked(scope, head.sha, head.patch_id):
                continue
            found = self.own_passes(scope, head.sha, head.patch_id)
            if found:
                carried |= found
            else:
                queue.extend(self.sources(head.sha, head.patch_id))
        return carried


def marker_violation(entries, pr, sha, patch, required, live_digest=None, cwd=None):
    """None when the ledger lets a pass marker for `sha` on PR `pr` be posted, else the reason.

    `live_digest` is the digest of the live PR body; the merge gate passes it, the marker hook cannot read it.
    """
    mine = [entry for entry in entries if entry.pr == pr]
    short = sha[:7]
    for index, entry in enumerate(mine):
        if entry.is_block() and entry.same_change(sha, patch):
            reason = same_change_block_reason(mine, index, sha, patch, live_digest)
            if reason:
                return reason
    coverage = Coverage(mine, cwd)
    passes = {scope: coverage.passes(scope, sha, patch) for scope in SCOPES}
    for scope in required:
        if not passes[scope]:
            return (
                f"no `{scope}` pass recorded for PR {pr} at {short} (or a SHA with the same patch); this "
                f"change needs a pass from each of: {', '.join(required)}"
            )
    for index, entry in enumerate(mine):
        if not entry.is_block():
            continue
        if not any(coverage.answers(later, index, sha, patch) for later in passes[entry.scope]):
            return (
                f"the ledger records a `{entry.scope}` block for {entry.sha[:7]} and no `{entry.scope}` pass "
                f"for {short} recorded after it; the fix needs a fresh `{entry.scope}` review"
            )
    return None


def unparsable_reason(error):
    return (
        f"{error.path} line {error.line_number} does not parse, so the ledger cannot be read and a block "
        "on that line could be missed; repair that line in place so it has the tab-separated fields "
        "the record command writes (time, PR, full SHA, pass, block or block-body, one of "
        "engineering/security/migration/reach, patch-id or -, and a seventh, the body digest, only on a "
        "reach pass or block-body that named a body file), keeping "
        "its PR, SHA and verdict; never delete a line, never turn a block into a pass and never turn a "
        "block into a block-body"
    )


def head_violation(pr, sha, cwd, extra_subjects=(), extra_paths=(), live_body=None):
    """None when the ledger backs a pass for PR `pr` at `sha` (the marker hook and the merge gate share this).

    `extra_subjects` are subjects the squash commit may take that are not commits (the PR title, at merge time);
    `extra_paths` is GitHub's file list for the PR, unioned with the local diff so a stale `origin/main` cannot
    narrow it. `live_body` is the PR body as GitHub has it (the merge gate reads it): a body-only reach block
    cleared on the same patch then also needs the clearing pass to have read that body. Every git call runs from
    the checkout's top level, whatever directory the session is in, and shares one CHECK_BUDGET_SECONDS
    deadline; a call that runs out fails toward more review.
    """
    with check_budget(CHECK_BUDGET_SECONDS):
        cwd = toplevel(cwd)
        if cwd is None:
            return "could not find this checkout's top level, so the review ledger cannot be checked"
        path = ledger_path(cwd)
        if path is None:
            return "could not find this checkout's git dir to read the review ledger"
        try:
            entries = read_entries(path)
        except LedgerError as error:
            return unparsable_reason(error)
        patch = patch_id(sha, cwd)
        live_digest = None if live_body is None else body_digest(live_body)
        required = required_scopes(sha, cwd, extra_subjects, extra_paths)
        reason = marker_violation(entries, pr, sha, patch, required, live_digest, cwd)
        if reason is None:
            return None
        if reverted_commit(sha, cwd, extra_paths) is not None:
            return marker_violation(entries, pr, sha, patch, (), live_digest, cwd)
        return reason


def normalise_scope(scope):
    return scope.strip().lower()


def validation_error(pr, sha, verdict, scope, body_file=None):
    if not PR_NUMBER.fullmatch(pr):
        return f"PR number {pr!r} is not a number"
    if not FULL_SHA.fullmatch(sha):
        return f"SHA {sha!r} is not a full 40-character lowercase SHA, written exactly as git prints it"
    if verdict not in VERDICTS:
        return f"verdict {verdict!r} is not pass, block or block-body"
    if scope not in SCOPES:
        return f"scope {scope!r} is not one of {', '.join(SCOPES)}"
    return body_fields_error(verdict, scope, body_file is not None)


def record(pr, sha, verdict, scope, cwd, now, body_file=None):
    pr, verdict, scope = pr.strip(), verdict.strip().lower(), normalise_scope(scope)
    error = validation_error(pr, sha, verdict, scope, body_file)
    if error:
        raise ValueError(error)
    body = None
    if body_file is not None:
        body = body_file_digest(body_file)
        if body is None:
            raise ValueError(
                f"body file {body_file!r} is not a readable regular file at an absolute path outside /dev and /proc"
            )
    cwd = toplevel(cwd)
    path = ledger_path(cwd) if cwd else None
    if path is None:
        raise ValueError("not inside a git checkout; run this from the repository root")
    line = format_line(pr, sha, verdict, scope, patch_id(sha, cwd), now, body)
    with open(path, "a", encoding="utf-8") as ledger:
        ledger.write(line)
    return path, line


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).strftime(RECORDED_AT_FORMAT)


def main(argv):
    if len(argv) not in (6, 7) or argv[1] != "record":
        sys.stderr.write(USAGE + "\n")
        return 2
    pr, sha, verdict, scope = argv[2:6]
    body_file = argv[6] if len(argv) == 7 else None
    try:
        path, line = record(pr, sha, verdict, scope, os.getcwd(), utc_now(), body_file)
    except ValueError as exc:
        sys.stderr.write(f"[ship_ledger] {exc}\n{USAGE}\n")
        return 2
    sys.stdout.write(f"recorded in {path}: {line}")
    if line.rstrip("\n").split("\t")[5] == NO_PATCH_ID:
        sys.stdout.write("no patch-id (SHA not local, empty diff, or git older than 2.39): only this exact SHA counts\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
