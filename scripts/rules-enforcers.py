#!/usr/bin/env python3
"""Check the Enforced by column of every table under .claude/rules/ (subfolders too).

Each row names the check that fails on a violation, marked `(partial: ...)`
when it covers part of the rule, or says `warn only: ...`, `review only: ...`
or `none`. Refused:
  - a table whose last column is not Enforced by, or written without leading pipes
  - a row whose cell count differs from the header (an unescaped `|`)
  - an empty cell
  - an enforced or partial cell that names no repo path or `pnpm <script>`
  - a backticked path that is absolute, leaves the repo or does not exist
  - a `pnpm` token that is not a package.json script (root, or web via
    `--filter 2anki-web`), or `pnpm test <path>` with a missing path
  - an enforced or partial cell naming a .oxlintrc.json rule not set to error,
    including an `eslint/` prefixed name and, in a cell naming .oxlintrc.json
    or the web lint, any kebab-case name (a rule only a category turns on);
    root `pnpm lint` also runs the debt ratchet, so a name it defines can pass

Run: python3 scripts/rules-enforcers.py   (prints the counts, exits 1 on a problem)
Tests: python3 scripts/rules-enforcers.test.py (CI static job, every push)
"""

import json
import os
import re
import sys

ENFORCED_BY = "Enforced by"
KINDS = ("enforced", "partial", "warn only", "review only", "none")
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

UNESCAPED_PIPE = re.compile(r"(?<!\\)\|")
SEPARATOR_ROW = re.compile(r"^\|(\s*:?-+:?\s*\|)+\s*$")
BACKTICK_TOKEN = re.compile(r"`([^`]+)`")
LINT_RULE_PREFIX = re.compile(r"^(unicorn|typescript|eslint|react|vitest|jest|import|oxc)/")
BARE_FILE_NAME = re.compile(r"^[\w.-]+\.(py|sh|ts|tsx|mts|cjs|js|json|yml|yaml|md)$")
BARE_FILE_DIRS = ("", ".claude/hooks/", "scripts/", ".github/workflows/")
PIPELESS_SEPARATOR = re.compile(r"^\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$")
WEB_PACKAGE = "2anki-web"
OXLINT_CONFIG = ".oxlintrc.json"
OXLINT_ONLY_ENFORCERS = (OXLINT_CONFIG, "pnpm --filter 2anki-web lint")
KEBAB_RULE_NAME = re.compile(r"^[a-z]+(-[a-z]+)+$")


class Repo:
    def __init__(self, root):
        self.root = root
        self.root_scripts = scripts_of(os.path.join(root, "package.json"))
        self.web_scripts = scripts_of(os.path.join(root, "web", "package.json"))
        configured = oxlint_rules(os.path.join(root, OXLINT_CONFIG))
        self.oxlint_rules = set(configured)
        self.oxlint_errors = error_rules(configured)

    def path_exists(self, relative_path):
        return os.path.exists(os.path.join(self.root, relative_path))


def scripts_of(package_json_path):
    with open(package_json_path, encoding="utf-8") as handle:
        return set(json.load(handle).get("scripts", {}).keys())


def oxlint_rules(config_path):
    with open(config_path, encoding="utf-8") as handle:
        return json.load(handle).get("rules", {})


def error_rules(configured):
    errors = set()
    for rule, setting in configured.items():
        severity = setting[0] if isinstance(setting, list) else setting
        if severity in ("error", "deny", 2):
            errors.add(rule)
    return errors


def names_only_oxlint(tokens):
    return any(token in OXLINT_ONLY_ENFORCERS for token in tokens)


def is_lint_rule(token, rule, tokens, repo):
    if LINT_RULE_PREFIX.match(token) or rule in repo.oxlint_rules:
        return True
    return names_only_oxlint(tokens) and bool(KEBAB_RULE_NAME.match(rule))


def oxlint_problems(location, tokens, repo):
    problems = []
    for token in tokens:
        rule = token.removeprefix("eslint/")
        if is_lint_rule(token, rule, tokens, repo) and rule not in repo.oxlint_errors:
            problems.append(
                f"{location}: `{OXLINT_CONFIG}` does not set `{token}` to error, so it never fails; write `warn only: …`"
            )
    return problems


def split_row(line):
    inner = line.strip()
    if inner.startswith("|"):
        inner = inner[1:]
    if inner.endswith("|") and not inner.endswith("\\|"):
        inner = inner[:-1]
    return [cell.strip() for cell in UNESCAPED_PIPE.split(inner)]


def parse_tables(file_name, markdown):
    tables = []
    current = None
    for number, text in enumerate(markdown.split("\n"), start=1):
        if not text.strip().startswith("|"):
            current = None
            if PIPELESS_SEPARATOR.match(text):
                tables.append({"file": file_name, "line": number, "header": [], "rows": [], "pipeless": True})
            continue
        if current is None:
            current = {"file": file_name, "line": number, "header": split_row(text), "rows": []}
            tables.append(current)
            continue
        if not current["rows"] and SEPARATOR_ROW.match(text.strip()):
            continue
        current["rows"].append({"line": number, "cells": split_row(text)})
    return tables


def classify(value):
    if value == "none":
        return "none"
    if value.startswith("review only"):
        return "review only"
    if value.startswith("warn only"):
        return "warn only"
    if "(partial" in value:
        return "partial"
    return "enforced"


def is_path_token(token):
    if " " in token:
        return False
    if "/" in token:
        return not LINT_RULE_PREFIX.match(token)
    return bool(BARE_FILE_NAME.match(token))


def is_inside_repo(token):
    return not os.path.isabs(token) and ".." not in token.split("/")


def path_problem(token, repo):
    if not is_inside_repo(token):
        return f"names `{token}`, which is not a path inside the repo"
    trimmed = token.rstrip("/")
    if "/" in trimmed:
        found = repo.path_exists(trimmed)
    else:
        found = any(repo.path_exists(directory + trimmed) for directory in BARE_FILE_DIRS)
    return None if found else f"names `{token}`, which does not exist in the repo"


def pnpm_problem(token, repo):
    not_a_script = f"names `{token}`, which is not a script in package.json"
    words = token.split()[1:]
    if words[:1] == ["--filter"]:
        is_web_script = len(words) == 3 and words[1] == WEB_PACKAGE and words[2] in repo.web_scripts
        return None if is_web_script else not_a_script
    if words[:1] == ["run"]:
        words = words[1:]
    if not words or words[0] not in repo.root_scripts:
        return not_a_script
    if words[0] == "test":
        missing = [argument for argument in words[1:] if not (is_inside_repo(argument) and repo.path_exists(argument))]
        return f"names `{token}`, whose path `{missing[0]}` does not exist" if missing else None
    return None if len(words) == 1 else not_a_script


def cell_problems(location, value, repo):
    problems = []
    references = 0
    tokens = [match.strip() for match in BACKTICK_TOKEN.findall(value)]
    for token in tokens:
        if token.startswith("pnpm "):
            references += 1
            problem = pnpm_problem(token, repo)
        elif is_path_token(token):
            references += 1
            problem = path_problem(token, repo)
        else:
            problem = None
        if problem is not None:
            problems.append(f"{location}: {problem}")
    if classify(value) not in ("enforced", "partial"):
        return problems
    if references == 0:
        problems.append(
            f'{location}: "{value}" names no check; name a repo path or `pnpm <script>`, '
            "or write `none`, `warn only: …` or `review only: …`"
        )
    problems.extend(oxlint_problems(location, tokens, repo))
    return problems


def find_problems(tables, repo):
    problems = []
    for table in tables:
        if table.get("pipeless"):
            problems.append(
                f'{table["file"]}:{table["line"]}: a table without leading pipes; '
                "start every row with `|` so this check can read it"
            )
            continue
        header = table["header"]
        if header[-1] != ENFORCED_BY:
            problems.append(
                f'{table["file"]}:{table["line"]}: the table has no "{ENFORCED_BY}" column '
                f'(its last header cell is "{header[-1]}")'
            )
            continue
        for row in table["rows"]:
            location = f'{table["file"]}:{row["line"]}'
            cells = row["cells"]
            if len(cells) != len(header):
                problems.append(
                    f"{location}: the row has {len(cells)} cells and the header {len(header)}; "
                    "escape a literal pipe as \\|"
                )
                continue
            if cells[-1] == "":
                problems.append(f'{location}: the "{ENFORCED_BY}" cell is empty; name the check or write `none`')
                continue
            problems.extend(cell_problems(location, cells[-1], repo))
    return problems


def summarize(tables):
    counts = {"rows": 0, **{kind: 0 for kind in KINDS}}
    for table in tables:
        for row in table["rows"]:
            counts["rows"] += 1
            counts[classify(row["cells"][-1])] += 1
    return counts


def rule_files(root):
    rules_dir = os.path.join(root, ".claude", "rules")
    found = []
    for directory, _, names in os.walk(rules_dir):
        relative_dir = os.path.relpath(directory, root)
        found.extend(os.path.join(relative_dir, name) for name in names if name.endswith(".md"))
    return sorted(found)


def tables_of(root, relative_path):
    with open(os.path.join(root, relative_path), encoding="utf-8") as handle:
        return parse_tables(relative_path, handle.read())


def main():
    repo = Repo(REPO_ROOT)
    every_table = []
    problems = []
    for relative_path in rule_files(REPO_ROOT):
        tables = tables_of(REPO_ROOT, relative_path)
        every_table.extend(tables)
        problems.extend(find_problems(tables, repo))
        print(relative_path, json.dumps(summarize(tables)))
    print("total", json.dumps(summarize(every_table)))
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
