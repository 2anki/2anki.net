import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const baseCss = readFileSync(join(__dirname, '../../styles/base.css'), 'utf8');
const editor = readFileSync(join(__dirname, 'MindmapEditor.tsx'), 'utf8');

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

const themes = [...baseCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => body.includes('--color-text-tertiary:'))
  .map(([, selector, body]) => ({
    name: selector.trim().split('\n').pop() as string,
    body,
  }));

function resolve(body: string, name: string): string {
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1].trim() ?? '';
  const reference = /^var\((--[\w-]+)\)$/.exec(value);
  return reference == null ? value : resolve(body, reference[1]);
}

const lines = [
  ['connector', /--xy-edge-stroke:\s*var\((--[\w-]+)\)/.exec(baseCss)?.[1]],
  [
    'connector being drawn',
    /--xy-connectionline-stroke:\s*var\((--[\w-]+)\)/.exec(baseCss)?.[1],
  ],
  [
    'box outline',
    /const NODE_STYLE = \{[^}]*border: '1px solid var\((--[\w-]+)\)'/.exec(
      editor
    )?.[1],
  ],
] as const;

describe('mind map lines', () => {
  it('finds every theme block', () => {
    expect(themes).toHaveLength(5);
  });

  it('leaves the connector colour to the canvas tokens', () => {
    expect(editor).not.toMatch(/style: \{ stroke:/);
  });

  describe.each(lines)('%s', (_line, token) => {
    it.each(themes)('reaches 3:1 on the canvas in $name', ({ body }) => {
      expect(token).toBeDefined();
      expect(
        contrast(
          resolve(body, token as string),
          resolve(body, '--color-bg-primary')
        )
      ).toBeGreaterThanOrEqual(3);
    });
  });
});
