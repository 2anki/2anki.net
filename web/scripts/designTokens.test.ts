import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditContrast,
  collectColorTokenNames,
  contrastRatio,
  findOrphanTokens,
  findUnthemedTextOnPrimary,
  formatContrastFindings,
  hexToRgb,
  parseThemeTokens,
  PRIMARY_BUTTON_BACKGROUNDS,
  PRIMARY_BUTTON_TEXT,
} from './designTokens';

const BASE_CSS = readFileSync(
  join(__dirname, '../src/styles/base.css'),
  'utf8'
);

function readSourceTree(dir: string): string {
  let combined = '';
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'generated') {
        continue;
      }
      combined += readSourceTree(full);
    } else if (/\.(ts|tsx|css|module\.css)$/.test(entry.name)) {
      combined += readFileSync(full, 'utf8');
    }
  }
  return combined;
}

describe('contrastRatio', () => {
  it('is 21 for black on white', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });

  it('is 1 for a colour against itself', () => {
    expect(contrastRatio('#3b82f6', '#3b82f6')).toBeCloseTo(1, 5);
  });

  it('is order-independent', () => {
    expect(contrastRatio('#1f2937', '#ffffff')).toBeCloseTo(
      contrastRatio('#ffffff', '#1f2937'),
      5
    );
  });

  it('expands 3-digit hex', () => {
    expect(hexToRgb('#fff')).toEqual([255, 255, 255]);
    expect(hexToRgb('#000')).toEqual([0, 0, 0]);
  });
});

describe('parseThemeTokens', () => {
  it('parses all five themes from base.css', () => {
    const themes = parseThemeTokens(BASE_CSS);
    expect(themes.map((t) => t.theme)).toEqual([
      'light',
      'dark',
      'gold',
      'purple',
      'hotpink',
    ]);
    expect(themes[0].tokens['--color-bg-primary']).toBe('#ffffff');
  });

  it('resolves a token that aliases another token in the same theme', () => {
    const themes = parseThemeTokens(BASE_CSS);
    for (const { tokens } of themes) {
      expect(tokens['--color-text-tertiary']).toBe(
        tokens['--color-text-tertiary-accessible']
      );
      expect(tokens['--color-text-tertiary']).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('base.css contrast (WCAG AA, every theme)', () => {
  it('clears the AA floor for every audited pair', () => {
    const findings = auditContrast(parseThemeTokens(BASE_CSS));
    expect(
      findings,
      `Sub-AA contrast pairs:\n${formatContrastFindings(findings)}`
    ).toEqual([]);
  });
});

function readComponentSources(dir: string): Array<[string, string]> {
  const files: Array<[string, string]> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...readComponentSources(full));
    } else if (
      /\.(css|tsx)$/.test(entry.name) &&
      !/\.test\.tsx$/.test(entry.name)
    ) {
      files.push([full, readFileSync(full, 'utf8')]);
    }
  }
  return files;
}

describe('primary button text (WCAG AA 4.5:1, every theme)', () => {
  const themes = parseThemeTokens(BASE_CSS);
  const light = themes[0].tokens;
  const cases = themes.flatMap(({ theme, tokens }) =>
    Object.entries(PRIMARY_BUTTON_BACKGROUNDS).map(([state, background]) => ({
      theme,
      state,
      text: tokens[PRIMARY_BUTTON_TEXT] ?? light[PRIMARY_BUTTON_TEXT],
      background: tokens[background] ?? light[background],
    }))
  );

  it('covers the default and hover state of all five themes', () => {
    expect(cases).toHaveLength(10);
  });

  it.each(cases)(
    '$theme $state: $text on $background clears 4.5:1',
    ({ text, background }) => {
      expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
    }
  );
});

describe('findUnthemedTextOnPrimary', () => {
  it('flags a literal white on a primary background', () => {
    const css =
      '.cta {\n  background: var(--color-primary);\n  color: #fff;\n}';
    expect(findUnthemedTextOnPrimary(css)).toEqual(['.cta { color: #fff }']);
  });

  it('flags a fallback to an undefined token on the hover background', () => {
    const css =
      '.cta:hover { background: var(--color-primary-hover); color: var(--color-text-on-primary, white); }';
    expect(findUnthemedTextOnPrimary(css)).toEqual([
      '.cta:hover { color: var(--color-text-on-primary, white) }',
    ]);
  });

  it('flags an inline style object in a component', () => {
    const tsx =
      "<Link style={{ background: 'var(--color-primary)', color: '#fff' }} />";
    expect(findUnthemedTextOnPrimary(tsx)).toEqual(['{ color: #fff }']);
  });

  it('accepts the themed button text token and ignores other backgrounds', () => {
    const css = [
      '.ok { background: var(--color-primary); color: var(--color-bg-primary); }',
      '.danger { background: var(--color-text-danger); color: #ffffff; }',
      '.track { background: var(--color-primary); }',
      '.chip { background: var(--color-primary-light); color: var(--color-primary); }',
    ].join('\n');
    expect(findUnthemedTextOnPrimary(css)).toEqual([]);
  });

  it('finds no text colour on a primary background other than the themed token', () => {
    const findings = readComponentSources(join(__dirname, '../src')).flatMap(
      ([file, source]) =>
        findUnthemedTextOnPrimary(source).map(
          (finding) => `${file.split('/src/').pop()}: ${finding}`
        )
    );
    expect(
      findings,
      `Use color: var(${PRIMARY_BUTTON_TEXT}) on a --color-primary background; white is 3.68:1 on the dark theme's blue:\n  ${findings.join('\n  ')}`
    ).toEqual([]);
  });
});

describe('findOrphanTokens', () => {
  it('flags a defined-but-unreferenced token in a fixture', () => {
    const css = ':root { --color-used: #fff; --color-orphan: #000; }';
    const source = `${css}\n.a { color: var(--color-used); }`;
    expect(findOrphanTokens(css, source)).toEqual(['--color-orphan']);
  });

  it('treats a token referenced only inside base.css as used', () => {
    const css =
      ':root { --color-only-base: #fff; }\nbody { color: var(--color-only-base); }';
    expect(findOrphanTokens(css, css)).toEqual([]);
  });

  // Color tokens defined in base.css but referenced nowhere today. They are
  // not deleted here: --color-gold-* are documented in
  // DESIGN.md as the Lifetime/Pro card palette, so removing them is a product
  // call, not a tooling one. This baseline is a ratchet — a NEW orphan fails
  // the suite, and wiring one up (or deleting it) requires trimming this list.
  const KNOWN_UNUSED_TOKENS = [
    '--color-text-success',
    '--color-gold-bg',
    '--color-gold-bg-end',
    '--color-gold-border',
    '--color-gold-border-light',
    '--color-gold-border-hover',
    '--color-gold-text',
    '--color-gold-text-dark',
    '--color-gold-text-darker',
    '--color-gold-shadow',
  ];

  it('introduces no orphaned color tokens beyond the known baseline', () => {
    const orphans = findOrphanTokens(
      BASE_CSS,
      BASE_CSS + readSourceTree(join(__dirname, '../src'))
    );
    const unexpected = orphans.filter((t) => !KNOWN_UNUSED_TOKENS.includes(t));
    expect(
      unexpected,
      `New orphaned color tokens (define + use, or delete):\n  ${unexpected.join('\n  ')}`
    ).toEqual([]);
    const revived = KNOWN_UNUSED_TOKENS.filter((t) => !orphans.includes(t));
    expect(
      revived,
      `Tokens now in use — remove from KNOWN_UNUSED_TOKENS:\n  ${revived.join('\n  ')}`
    ).toEqual([]);
  });

  it('defines color tokens in :root', () => {
    expect(collectColorTokenNames(BASE_CSS).length).toBeGreaterThan(30);
  });
});
