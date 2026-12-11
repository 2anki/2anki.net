import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio, parseThemeTokens } from './designTokens';

const SRC = join(__dirname, '../src');
const THEMES = parseThemeTokens(
  readFileSync(join(SRC, 'styles/base.css'), 'utf8')
);
const GLOBAL_LINK_HOVER = 'var(--color-text-link-hover)';
const FILLED_BACKGROUND =
  /^var\(--color-(primary|primary-hover|success|success-hover|danger|text-danger|text-primary|indigo)\)$/;
const ANCHOR_OPEN = /<(a|Link|NavLink)[\s>]/g;
const CSS_MODULE_IMPORT = /import\s+(\w+)\s+from\s+'([^']+\.module\.css)'/g;

interface Rule {
  selector: string;
  declarations: Record<string, string>;
}

interface AnchorOnFill {
  where: string;
  className: string;
  hoverColor: string;
  hoverBackground: string;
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

function anchorsOnFilledBackground(): AnchorOnFill[] {
  const found = new Map<string, AnchorOnFill>();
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
        const baseBackground = base
          .map((rule) => background(rule.declarations))
          .find((value) => value != null);
        if (baseBackground == null || !FILLED_BACKGROUND.test(baseBackground)) {
          continue;
        }
        const hover = rules.filter((rule) =>
          new RegExp(`^\\.${className}(:[\\w-]+(\\([^)]*\\))?)*:hover`).test(
            rule.selector
          )
        );
        const hoverColor =
          hover.map((rule) => rule.declarations['color']).find(Boolean) ??
          GLOBAL_LINK_HOVER;
        const hoverBackground =
          hover.map((rule) => background(rule.declarations)).find(Boolean) ??
          baseBackground;
        const where = `${cssPath.split('/src/').pop()} .${className}`;
        found.set(where, { where, className, hoverColor, hoverBackground });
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

describe('links on a filled background (WCAG AA 4.5:1 on hover, every theme)', () => {
  const anchors = anchorsOnFilledBackground();
  const themedHover = anchors.filter((anchor) =>
    anchor.hoverColor.startsWith('var(')
  );
  const cases = themedHover.flatMap((anchor) =>
    THEMES.map(({ theme, tokens }) => ({
      label: `${anchor.where} (${theme})`,
      text: resolveColor(anchor.hoverColor, tokens),
      background: resolveColor(anchor.hoverBackground, tokens),
    }))
  );

  it('finds the button-styled links, including the Anki-to-CSV sign-in link', () => {
    expect(THEMES).toHaveLength(5);
    expect(anchors.map((anchor) => anchor.where)).toEqual(
      expect.arrayContaining([
        'pages/ConvertLandingPage/ApkgCsvExportForm.module.css .capPrimary',
        'styles/shared.module.css .btnPrimary',
      ])
    );
  });

  it.each(cases)('$label: $text on $background', ({ text, background }) => {
    expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
  });
});
