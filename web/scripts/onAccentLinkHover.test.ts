import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio, parseThemeTokens } from './designTokens';

const SRC = join(__dirname, '../src');
const THEMES = parseThemeTokens(
  readFileSync(join(SRC, 'styles/base.css'), 'utf8')
);
const GLOBAL_LINK = 'var(--color-text-link)';
const GLOBAL_LINK_HOVER = 'var(--color-text-link-hover)';
const FILLED_BACKGROUND =
  /^var\(--color-(primary|primary-hover|success|success-hover|danger|text-danger|text-primary|indigo)\)$/;
const ANCHOR_OPEN = /<(a|Link|NavLink)[\s>]/g;
const CSS_MODULE_IMPORT = /import\s+(\w+)\s+from\s+'([^']+\.module\.css)'/g;

const FIXED_IN_PR_5602 = new Map([
  [
    'pages/ConvertLandingPage/ApkgCsvExportForm.module.css .capPrimary rest',
    'rests at #fff, 3.68:1 on the dark theme blue; #5602 moves it to --color-bg-primary',
  ],
  [
    'pages/ConvertLandingPage/ApkgCsvExportForm.module.css .capPrimary focus-visible',
    'focus keeps the #fff resting colour; #5602 moves it to --color-bg-primary',
  ],
  [
    'pages/AnkifyPage/AnkifyPage.module.css .workspaceBarIconPrimary rest',
    'rests at #ffffff; #5602 moves it to --color-bg-primary',
  ],
  [
    'pages/AnkifyPage/AnkifyPage.module.css .workspaceBarIconPrimary focus-visible',
    'focus keeps the #ffffff resting colour; #5602 moves it to --color-bg-primary',
  ],
  [
    'pages/AnkifyPage/AnkifyPage.module.css .workspaceBarIconPrimary hover',
    'hovers at #ffffff, 2.54:1 on the dark theme blue; #5602 moves it to --color-bg-primary',
  ],
]);

type State = 'rest' | 'focus-visible' | 'hover';

interface Rule {
  selector: string;
  declarations: Record<string, string>;
}

interface StateColors {
  where: string;
  state: State;
  color: string;
  background: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')
      ? [full]
      : [];
  });
}

function parseRules(css: string): Rule[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(
    ([, selectors, body]) => {
      const declarations: Record<string, string> = {};
      for (const [, property, value] of body.matchAll(
        /([\w-]+)\s*:\s*([^;]+)/g
      )) {
        declarations[property] = value.trim();
      }
      return selectors
        .split(',')
        .map((selector) => ({ selector: selector.trim(), declarations }));
    }
  );
}

function openingTags(source: string): string[] {
  const tags: string[] = [];
  for (const match of source.matchAll(ANCHOR_OPEN)) {
    let depth = 0;
    let end = match.index + 1;
    while (end < source.length) {
      const char = source[end];
      if (char === '{') depth += 1;
      if (char === '}') depth -= 1;
      if (char === '>' && depth === 0) break;
      end += 1;
    }
    tags.push(source.slice(match.index, end));
  }
  return tags;
}

function background(declarations: Record<string, string>): string | undefined {
  return declarations['background'] ?? declarations['background-color'];
}

function firstDeclared(
  rules: Rule[],
  read: (declarations: Record<string, string>) => string | undefined
): string | undefined {
  return rules.map((rule) => read(rule.declarations)).find(Boolean);
}

function stateRules(rules: Rule[], className: string, pseudo: string): Rule[] {
  const selector = new RegExp(
    `^\\.${className}(:[\\w-]+(\\([^)]*\\))?)*:${pseudo}\\b`
  );
  return rules.filter((rule) => selector.test(rule.selector));
}

function anchorStates(): StateColors[] {
  const found = new Map<string, StateColors>();
  for (const file of sourceFiles(SRC)) {
    const source = readFileSync(file, 'utf8');
    const modules = [...source.matchAll(CSS_MODULE_IMPORT)];
    if (modules.length === 0) continue;
    const tags = openingTags(source);
    for (const [, binding, importPath] of modules) {
      const cssPath = resolve(dirname(file), importPath);
      const rules = parseRules(readFileSync(cssPath, 'utf8'));
      const used = new Set(
        tags.flatMap((tag) =>
          [...tag.matchAll(new RegExp(`\\b${binding}\\.(\\w+)`, 'g'))].map(
            ([, className]) => className
          )
        )
      );
      for (const className of used) {
        const base = rules.filter((rule) => rule.selector === `.${className}`);
        const restBackground = firstDeclared(base, background);
        if (
          restBackground == null ||
          !FILLED_BACKGROUND.test(restBackground)
        ) {
          continue;
        }
        const restColor =
          firstDeclared(base, (d) => d['color']) ?? GLOBAL_LINK;
        const focus = stateRules(rules, className, 'focus-visible');
        const hover = stateRules(rules, className, 'hover');
        const where = `${cssPath.split('/src/').pop()} .${className}`;
        const states: StateColors[] = [
          {
            where,
            state: 'rest',
            color: restColor,
            background: restBackground,
          },
          {
            where,
            state: 'focus-visible',
            color: firstDeclared(focus, (d) => d['color']) ?? restColor,
            background: firstDeclared(focus, background) ?? restBackground,
          },
          {
            where,
            state: 'hover',
            color: firstDeclared(hover, (d) => d['color']) ?? GLOBAL_LINK_HOVER,
            background: firstDeclared(hover, background) ?? restBackground,
          },
        ];
        for (const entry of states) {
          found.set(`${where} ${entry.state}`, entry);
        }
      }
    }
  }
  return [...found.values()];
}

function resolveColor(value: string, tokens: Record<string, string>): string {
  const reference = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(value);
  if (reference == null) return value === 'white' ? '#ffffff' : value;
  const [, name, fallback] = reference;
  const resolved = tokens[name] ?? THEMES[0].tokens[name] ?? fallback;
  return resolveColor(resolved.trim(), tokens);
}

describe('links on a filled background (WCAG AA 4.5:1, every theme)', () => {
  const states = anchorStates();
  const keys = states.map(({ where, state }) => `${where} ${state}`);
  const cases = states
    .filter(({ where, state }) => !FIXED_IN_PR_5602.has(`${where} ${state}`))
    .flatMap(({ where, state, color, background: fill }) =>
      THEMES.map(({ theme, tokens }) => ({
        label: `${where} ${state} (${theme})`,
        text: resolveColor(color, tokens),
        background: resolveColor(fill, tokens),
      }))
    );

  it('finds every button-styled link this rule covers', () => {
    expect(THEMES).toHaveLength(5);
    expect(keys).toEqual(
      expect.arrayContaining(
        [
          'pages/ConvertLandingPage/ApkgCsvExportForm.module.css .capPrimary',
          'pages/LimitPage/LimitPage.module.css .planCtaPrimary',
          'pages/SharedDeckPage/SharedDeckPage.module.css .primaryCta',
          'pages/NotionLandingPage/NotionLandingPage.module.css .heroCta',
          'components/AppShell/AppShell.module.css .accountUpgrade',
          'components/AppShell/AppShell.module.css .skipLink',
          'components/CreateAccountNotice/CreateAccountNotice.module.css .cta',
          'styles/shared.module.css .btnPrimary',
        ].flatMap((where) =>
          ['rest', 'focus-visible', 'hover'].map((state) => `${where} ${state}`)
        )
      )
    );
  });

  it('excludes only states that exist, each with the open PR that fixes it', () => {
    expect(keys).toEqual(expect.arrayContaining([...FIXED_IN_PR_5602.keys()]));
  });

  it.each(cases)('$label: $text on $background', ({ text, background }) => {
    expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
  });
});
