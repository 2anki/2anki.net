#!/usr/bin/env python3
"""Check the Enforced by column of every table in .claude/rules/*.md.

Each row names the check that fails on a violation, marked `(partial: ...)`
when it covers part of the rule, or says `warn only: ...`, `review only: ...`
or `none`. A path or `pnpm <script>` named in backticks must exist.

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
LINT_RULE_NAME = re.compile(r"^[a-z][a-z0-9-]*(/[a-z0-9-]+)?$")
WEB_PACKAGE = "2anki-web"
OXLINT_CONFIG = ".oxlintrc.json"


class Repo:
    def __init__(self, root):
        self.root = root
        self.root_scripts = scripts_of(os.path.join(root, "package.json"))
        self.web_scripts = scripts_of(os.path.join(root, "web", "package.json"))
        self.oxlint_errors = oxlint_error_rules(os.path.join(root, OXLINT_CONFIG))

    def path_exists(self, relative_path):
        return os.path.exists(os.path.join(self.root, relative_path))


def scripts_of(package_json_path):
    with open(package_json_path, encoding="utf-8") as handle:
        return set(json.load(handle).get("scripts", {}).keys())


def oxlint_error_rules(config_path):
    with open(config_path, encoding="utf-8") as handle:
        configured = json.load(handle).get("rules", {})
    errors = set()
    for rule, setting in configured.items():
        severity = setting[0] if isinstance(setting, list) else setting
        if severity in ("error", "deny", 2):
            errors.add(rule)
    return errors


def oxlint_problems(location, tokens, repo):
    if OXLINT_CONFIG not in tokens:
        return []
    return [
        f"{location}: `{OXLINT_CONFIG}` does not set `{token}` to error, so it never fails; write `warn only: …`"
        for token in tokens
        if LINT_RULE_NAME.match(token) and token not in repo.oxlint_errors
    ]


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


def path_resolves(token, repo):
    trimmed = token.rstrip("/")
    if "/" in trimmed:
        return repo.path_exists(trimmed)
    return any(repo.path_exists(directory + trimmed) for directory in BARE_FILE_DIRS)


def pnpm_resolves(token, repo):
    words = token.split()[1:]
    if words[:1] == ["--filter"]:
        return len(words) >= 3 and words[1] == WEB_PACKAGE and words[2] in repo.web_scripts
    if words[:1] == ["run"]:
        words = words[1:]
    if not words or words[0] not in repo.root_scripts:
        return False
    if words[0] == "test" and len(words) > 1:
        return all(repo.path_exists(argument) for argument in words[1:])
    return len(words) == 1


def cell_problems(location, value, repo):
    problems = []
    references = 0
    tokens = [match.strip() for match in BACKTICK_TOKEN.findall(value)]
    for token in tokens:
        if token.startswith("pnpm "):
            references += 1
            if not pnpm_resolves(token, repo):
                problems.append(f"{location}: names `{token}`, which is not a script in package.json")
        elif is_path_token(token):
            references += 1
            if not path_resolves(token, repo):
                problems.append(f"{location}: names `{token}`, which does not exist in the repo")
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
    return sorted(
        os.path.join(".claude", "rules", name) for name in os.listdir(rules_dir) if name.endswith(".md")
    )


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
