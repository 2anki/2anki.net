import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  classifyEnforcer,
  findProblems,
  loadRepoView,
  parseTables,
  splitRow,
  summarize,
} from './rulesEnforcers';

const repoRoot = path.resolve(__dirname, '../..');
const rulesDir = path.join(repoRoot, '.claude/rules');
const repo = loadRepoView(repoRoot);

function ruleFiles(): string[] {
  return readdirSync(rulesDir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join('.claude/rules', name));
}

function tablesOf(relativePath: string) {
  return parseTables(relativePath, readFileSync(path.join(repoRoot, relativePath), 'utf8'));
}

function problemsIn(markdown: string): string[] {
  return findProblems(parseTables('fixture.md', markdown), repo);
}

const HEADER = '| Requirement | Do instead | CWE | Enforced by |\n| --- | --- | --- | --- |\n';

describe('the rules tables in .claude/rules', () => {
  it('finds the five rule files and a table in each', () => {
    const files = ruleFiles();
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      expect(tablesOf(file).length, `${file} has no table`).toBeGreaterThan(0);
    }
  });

  it('names an enforcer for every row, and every named enforcer exists', () => {
    const problems = ruleFiles().flatMap((file) => findProblems(tablesOf(file), repo));
    expect(problems).toEqual([]);
  });
});

describe('splitRow', () => {
  it('splits on unescaped pipes and keeps an escaped one inside its cell', () => {
    expect(splitRow('| a `x \\| y` | b |')).toEqual(['a `x \\| y`', 'b']);
  });

  it('splits on a pipe inside a code span, as GitHub does', () => {
    expect(splitRow('| `curl ... | sh` | b |')).toEqual(['`curl ...', 'sh`', 'b']);
  });
});

describe('findProblems', () => {
  it('reports a table with no Enforced by column', () => {
    const markdown = '| Requirement | Do instead | CWE |\n| --- | --- | --- |\n| Do x. | Do y. | — |\n';
    expect(problemsIn(markdown)).toEqual([
      'fixture.md:1: the table has no "Enforced by" column (its last header cell is "CWE")',
    ]);
  });

  it('reports a row whose Enforced by cell is empty', () => {
    expect(problemsIn(`${HEADER}| Do x. | Do y. | — |  |\n`)).toEqual([
      'fixture.md:3: the "Enforced by" cell is empty; name the check or write `none`',
    ]);
  });

  it('reports a row with an unescaped pipe, which shifts every later cell', () => {
    const row = '| Do not pipe `curl ... | sh` in scripts. | Pin a release. | CWE-494 | none |\n';
    expect(problemsIn(`${HEADER}${row}`)).toEqual([
      'fixture.md:3: the row has 5 cells and the header 4; escape a literal pipe as \\|',
    ]);
  });

  it('reports the deleted auto-merge workflow dependencies.md named from 2026-05-11 to 2026-08-06', () => {
    const row =
      '| Do not silence `dependabot` PRs by closing them. | Triage: merge if green. | — | the `dependabot-auto-merge.yml` workflow handles the safe ones |\n';
    expect(problemsIn(`${HEADER}${row}`)).toEqual([
      'fixture.md:3: names `dependabot-auto-merge.yml`, which does not exist in the repo',
    ]);
  });

  it('reports a repo path that does not exist', () => {
    const row = '| Do x. | Do y. | — | `.claude/hooks/sonar_gate.py` |\n';
    expect(problemsIn(`${HEADER}${row}`)).toEqual([
      'fixture.md:3: names `.claude/hooks/sonar_gate.py`, which does not exist in the repo',
    ]);
  });

  it('reports a pnpm script that package.json does not define', () => {
    const row = '| Do x. | Do y. | — | `pnpm lint:rules` |\n';
    expect(problemsIn(`${HEADER}${row}`)).toEqual([
      'fixture.md:3: names `pnpm lint:rules`, which is not a script in package.json',
    ]);
  });

  it('reports an enforced value that names no check', () => {
    const row = '| Do x. | Do y. | — | the CI job |\n';
    expect(problemsIn(`${HEADER}${row}`)).toEqual([
      'fixture.md:3: "the CI job" names no check; name a repo path or `pnpm <script>`, or write `none`, `warn only: …` or `review only: …`',
    ]);
  });

  it('accepts existing paths, scripts, web scripts and lint rule names', () => {
    const rows = [
      '| a | b | — | `pnpm debt` (`scripts/debt-ratchet/`) |',
      '| a | b | — | `pnpm --filter 2anki-web lint` |',
      '| a | b | — | warn only: `unicorn/no-negated-condition` in `.oxlintrc.json` |',
      '| a | b | — | `pre-bash-curl-pipe.py` (partial: agent Bash commands) |',
      '| a | b | — | review only: `.claude/commands/review-pr.md` |',
      '| a | b | — | none |',
    ].join('\n');
    expect(problemsIn(`${HEADER}${rows}\n`)).toEqual([]);
  });
});

describe('classifyEnforcer', () => {
  it.each([
    ['none', 'none'],
    ['review only: `.claude/commands/review-pr.md`', 'review only'],
    ['warn only: `no-nested-ternary` in `.oxlintrc.json`', 'warn only'],
    ['`pre-write-secret-scan.py` (partial: template strings)', 'partial'],
    ['`pnpm arch`', 'enforced'],
  ])('reads %s as %s', (value, expected) => {
    expect(classifyEnforcer(value)).toBe(expected);
  });
});

describe('summarize', () => {
  it('counts rows by how they are enforced', () => {
    const rows = ['`pnpm arch`', '`pnpm debt` (partial: x)', 'none', 'none', 'warn only: y', 'review only: z']
      .map((value) => `| a | b | — | ${value} |`)
      .join('\n');
    expect(summarize(parseTables('fixture.md', `${HEADER}${rows}\n`))).toEqual({
      rows: 6,
      enforced: 1,
      partial: 1,
      'warn only': 1,
      'review only': 1,
      none: 2,
    });
  });
});
