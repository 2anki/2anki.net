import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const baseCss = readFileSync(join(__dirname, 'base.css'), 'utf8');

function block(selector: string): string {
  const start = baseCss.indexOf(`${selector} {`);
  if (start === -1) return '';
  return baseCss.slice(start, baseCss.indexOf('}', start));
}

function stack(body: string, token: string): string[] {
  const match = new RegExp(`${token}:([^;]+);`).exec(body);
  return (match?.[1] ?? '')
    .split(',')
    .map((family) => family.trim().replaceAll("'", ''));
}

const SIMPLIFIED_SYSTEM_FONTS = [
  'PingFang SC',
  'Hiragino Sans GB',
  'Microsoft YaHei',
  'Noto Sans CJK SC',
];

describe('Simplified Chinese font stack', () => {
  const chinese = block(':root:lang(zh)');

  it.each(['--font-sans', '--font-display'])(
    'lists the Simplified Chinese system fonts in %s for zh pages',
    (token) => {
      expect(stack(chinese, token)).toEqual(
        expect.arrayContaining(SIMPLIFIED_SYSTEM_FONTS)
      );
    }
  );

  it.each(['--font-sans', '--font-display'])(
    'keeps the Latin fonts of %s ahead of the Chinese ones',
    (token) => {
      const base = stack(block(':root'), token).slice(0, -1);
      expect(stack(chinese, token).slice(0, base.length)).toEqual(base);
    }
  );

  it('downloads no web font for Chinese', () => {
    expect(chinese).not.toMatch(/url\(|@font-face/);
  });

  it('leaves the default stack, which Japanese pages use, without Chinese fonts', () => {
    const defaultStack = stack(block(':root'), '--font-sans');
    for (const font of SIMPLIFIED_SYSTEM_FONTS) {
      expect(defaultStack).not.toContain(font);
    }
  });
});
