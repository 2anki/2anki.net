import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const stylesDir = __dirname;
const srcDir = join(stylesDir, '..');
const baseCss = readFileSync(join(stylesDir, 'base.css'), 'utf8');

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const themeBlocks = [...baseCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => body.includes('--color-text-tertiary:'))
  .map(([, selector, body]) => ({
    name: selector.trim().split('\n').pop() as string,
    body,
  }));

function token(body: string, name: string): string {
  const match = body.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  return match ? match[1] : '';
}

describe('tertiary text colour', () => {
  it('finds every theme block', () => {
    expect(themeBlocks).toHaveLength(5);
  });

  it.each(themeBlocks)(
    '$name uses the accessible value for tertiary text',
    ({ body }) => {
      expect(body).toMatch(
        /--color-text-tertiary:\s*var\(--color-text-tertiary-accessible\)/
      );
    }
  );

  it.each(themeBlocks)(
    '$name tertiary text reaches 4.5:1 on its page surfaces',
    ({ body }) => {
      const accessible = token(body, '--color-text-tertiary-accessible');
      for (const surface of ['--color-bg-primary', '--color-bg-secondary']) {
        expect(
          contrast(accessible, token(body, surface))
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  );
});

// Internal ops screens and code-like type tags may stay uppercase.
const UPPERCASE_ALLOWED = new Set([
  'pages/OpsPage/OpsPage.module.css',
  'pages/AnkifyPage/AnkifyPage.module.css',
]);

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return path.endsWith('.css') ? [path] : [];
  });
}

describe('label casing', () => {
  it('keeps user-facing labels in sentence case', () => {
    const offenders = cssFiles(srcDir)
      .map((path) => relative(srcDir, path))
      .filter((path) => !UPPERCASE_ALLOWED.has(path))
      .filter((path) =>
        readFileSync(join(srcDir, path), 'utf8').includes(
          'text-transform: uppercase'
        )
      );
    expect(offenders).toEqual([]);
  });
});
