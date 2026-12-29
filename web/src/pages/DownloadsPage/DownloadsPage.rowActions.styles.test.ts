import { describe, expect, it } from 'vitest';
import pageStyles from './DownloadsPage.module.css?raw';
import baseStyles from '../../styles/base.css?raw';

const THEME_SELECTORS = [
  ':root',
  "[data-theme='dark']",
  "[data-theme='gold']",
  "[data-theme='purple']",
  "[data-theme='hotpink']",
];

function rulesFor(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const pattern = new RegExp(
    String.raw`(^|[\s,}])${escaped}\s*\{([^}]*)\}`,
    'g'
  );
  return [...css.matchAll(pattern)].map((match) => match[2]);
}

function themeToken(theme: string, token: string): string {
  const block = rulesFor(baseStyles, theme)[0];
  const value = new RegExp(String.raw`--${token}:\s*([^;]+);`).exec(block)?.[1];
  if (value == null) throw new Error(`${token} missing in ${theme}`);
  const reference = /^var\(--([\w-]+)\)$/.exec(value.trim());
  return reference == null ? value.trim() : themeToken(theme, reference[1]);
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort(
    (a, b) => b - a
  );
  return (light + 0.05) / (dark + 0.05);
}

describe('My decks row action styles', () => {
  it('never dims the row actions', () => {
    const declarations = [
      ...rulesFor(pageStyles, '.secondaryActions'),
      ...rulesFor(pageStyles, '.iconButton'),
      ...rulesFor(pageStyles, '.confirmDelete'),
      ...rulesFor(pageStyles, '.confirmCancel'),
    ].join('\n');

    expect(declarations).not.toMatch(/opacity\s*:/);
  });

  it.each(THEME_SELECTORS)(
    'keeps the row action icons at AA contrast in %s',
    (theme) => {
      const icon = themeToken(theme, 'color-text-tertiary');
      expect(
        contrast(icon, themeToken(theme, 'color-bg-primary'))
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(icon, themeToken(theme, 'color-bg-secondary'))
      ).toBeGreaterThanOrEqual(4.5);
    }
  );

  it.each(THEME_SELECTORS)(
    'keeps the Delete? confirm at AA contrast in %s',
    (theme) => {
      expect(
        contrast(
          themeToken(theme, 'color-danger-text'),
          themeToken(theme, 'color-danger-light')
        )
      ).toBeGreaterThanOrEqual(4.5);
    }
  );

  it('colours the icons and confirm controls from the checked tokens', () => {
    expect(rulesFor(pageStyles, '.iconButton').join('\n')).toMatch(
      /color:\s*var\(--color-text-tertiary\)/
    );
    expect(rulesFor(pageStyles, '.confirmDelete').join('\n')).toMatch(
      /color:\s*var\(--color-danger-text\)/
    );
    expect(rulesFor(pageStyles, '.confirmDelete').join('\n')).toMatch(
      /background:\s*var\(--color-danger-light\)/
    );
    expect(rulesFor(pageStyles, '.confirmCancel').join('\n')).toMatch(
      /color:\s*var\(--color-text-primary\)/
    );
  });
});
