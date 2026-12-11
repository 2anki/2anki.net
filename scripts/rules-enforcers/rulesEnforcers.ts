import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const ENFORCED_BY = 'Enforced by';

export type Enforcement = 'enforced' | 'partial' | 'warn only' | 'review only' | 'none';

export interface RuleRow {
  line: number;
  cells: string[];
}

export interface RuleTable {
  file: string;
  line: number;
  header: string[];
  rows: RuleRow[];
}

export interface RepoView {
  pathExists(relativePath: string): boolean;
  rootScripts: Set<string>;
  webScripts: Set<string>;
}

const SEPARATOR_ROW = /^\|(\s*:?-+:?\s*\|)+\s*$/;
const BACKTICK_TOKEN = /`([^`]+)`/g;
const LINT_RULE_PREFIX = /^(unicorn|typescript|eslint|react|vitest|jest|import|oxc)\//;
const BARE_FILE_NAME = /^[\w.-]+\.(py|sh|ts|tsx|mts|cjs|js|json|yml|yaml|md)$/;
const BARE_FILE_DIRS = ['', '.claude/hooks/', 'scripts/', '.github/workflows/'];
const PNPM_COMMANDS = new Set(['add', 'dlx', 'exec', 'install', 'why', 'remove', 'update']);
const WEB_PACKAGE = '2anki-web';

export function splitRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

export function parseTables(file: string, markdown: string): RuleTable[] {
  const lines = markdown.split('\n');
  const tables: RuleTable[] = [];
  let current: RuleTable | null = null;
  lines.forEach((text, index) => {
    const isTableLine = text.trim().startsWith('|');
    if (!isTableLine) {
      current = null;
      return;
    }
    if (current == null) {
      current = { file, line: index + 1, header: splitRow(text), rows: [] };
      tables.push(current);
      return;
    }
    if (current.rows.length === 0 && SEPARATOR_ROW.test(text.trim())) {
      return;
    }
    current.rows.push({ line: index + 1, cells: splitRow(text) });
  });
  return tables;
}

export function classifyEnforcer(value: string): Enforcement {
  if (value === 'none') return 'none';
  if (value.startsWith('review only')) return 'review only';
  if (value.startsWith('warn only')) return 'warn only';
  if (value.includes('(partial')) return 'partial';
  return 'enforced';
}

function backtickTokens(value: string): string[] {
  return [...value.matchAll(BACKTICK_TOKEN)].map((match) => match[1].trim());
}

function isPathToken(token: string): boolean {
  if (token.includes(' ')) return false;
  if (token.includes('/')) return !LINT_RULE_PREFIX.test(token);
  return BARE_FILE_NAME.test(token);
}

function pathResolves(token: string, repo: RepoView): boolean {
  const trimmed = token.replace(/\/$/, '');
  if (trimmed.includes('/')) return repo.pathExists(trimmed);
  return BARE_FILE_DIRS.some((dir) => repo.pathExists(`${dir}${trimmed}`));
}

function pnpmScriptResolves(token: string, repo: RepoView): boolean {
  const words = token.split(/\s+/).slice(1);
  if (words[0] === '--filter') {
    const scripts = words[1] === WEB_PACKAGE ? repo.webScripts : new Set<string>();
    return scripts.has(words[2] ?? '');
  }
  if (PNPM_COMMANDS.has(words[0] ?? '')) return true;
  if (words[0] === 'run') return repo.rootScripts.has(words[1] ?? '');
  return repo.rootScripts.has(words[0] ?? '');
}

function enforcerProblems(location: string, value: string, repo: RepoView): string[] {
  const problems: string[] = [];
  let references = 0;
  for (const token of backtickTokens(value)) {
    if (token.startsWith('pnpm ')) {
      references += 1;
      if (!pnpmScriptResolves(token, repo)) {
        problems.push(`${location}: names \`${token}\`, which is not a script in package.json`);
      }
    } else if (isPathToken(token)) {
      references += 1;
      if (!pathResolves(token, repo)) {
        problems.push(`${location}: names \`${token}\`, which does not exist in the repo`);
      }
    }
  }
  const kind = classifyEnforcer(value);
  const claimsACheck = kind === 'enforced' || kind === 'partial';
  if (claimsACheck && references === 0) {
    problems.push(
      `${location}: "${value}" names no check; name a repo path or \`pnpm <script>\`, or write \`none\`, \`warn only: …\` or \`review only: …\``
    );
  }
  return problems;
}

export function findProblems(tables: RuleTable[], repo: RepoView): string[] {
  const problems: string[] = [];
  for (const table of tables) {
    const lastHeader = table.header[table.header.length - 1];
    if (lastHeader !== ENFORCED_BY) {
      problems.push(
        `${table.file}:${table.line}: the table has no "${ENFORCED_BY}" column (its last header cell is "${lastHeader}")`
      );
      continue;
    }
    for (const row of table.rows) {
      const location = `${table.file}:${row.line}`;
      if (row.cells.length !== table.header.length) {
        problems.push(
          `${location}: the row has ${row.cells.length} cells and the header ${table.header.length}; escape a literal pipe as \\|`
        );
        continue;
      }
      const value = row.cells[row.cells.length - 1];
      if (value === '') {
        problems.push(`${location}: the "${ENFORCED_BY}" cell is empty; name the check or write \`none\``);
        continue;
      }
      problems.push(...enforcerProblems(location, value, repo));
    }
  }
  return problems;
}

export function summarize(tables: RuleTable[]): Record<Enforcement | 'rows', number> {
  const counts: Record<Enforcement | 'rows', number> = {
    rows: 0,
    enforced: 0,
    partial: 0,
    'warn only': 0,
    'review only': 0,
    none: 0,
  };
  for (const table of tables) {
    for (const row of table.rows) {
      counts.rows += 1;
      counts[classifyEnforcer(row.cells[row.cells.length - 1] ?? '')] += 1;
    }
  }
  return counts;
}

function scriptsOf(packageJsonPath: string): Set<string> {
  const parsed: { scripts?: Record<string, string> } = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  return new Set(Object.keys(parsed.scripts ?? {}));
}

export function loadRepoView(root: string): RepoView {
  return {
    pathExists: (relativePath) => existsSync(path.join(root, relativePath)),
    rootScripts: scriptsOf(path.join(root, 'package.json')),
    webScripts: scriptsOf(path.join(root, 'web/package.json')),
  };
}
