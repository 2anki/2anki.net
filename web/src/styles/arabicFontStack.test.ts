import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const baseCss = readFileSync(join(__dirname, 'base.css'), 'utf8');
const indexHtml = readFileSync(
  join(__dirname, '..', '..', 'index.html'),
  'utf8'
);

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

function arabicFaces(): string[] {
  return indexHtml
    .split('@font-face {')
    .slice(1)
    .map((face) => face.slice(0, face.indexOf('}')))
    .filter((face) => face.includes("'2anki Arabic'"));
}

const ARABIC_SYSTEM_FONTS = ['SF Arabic', 'Geeza Pro', 'Segoe UI'];

describe('Arabic font stack', () => {
  const arabic = block(':root:lang(ar)');

  it.each(['--font-sans', '--font-display'])(
    'sets Arabic letters in an Arabic system face before the Latin fallback in %s',
    (token) => {
      const families = stack(arabic, token);
      expect(families[0]).toBe(stack(block(':root'), token)[0]);
      expect(families[1]).toBe('2anki Arabic');
    }
  );

  it('declares a regular and a bold Arabic face', () => {
    expect(arabicFaces()).toHaveLength(2);
    for (const face of arabicFaces()) {
      for (const font of ARABIC_SYSTEM_FONTS) {
        expect(face).toContain(`local('${font}`);
      }
    }
  });

  it('limits the Arabic face to Arabic letters, so Latin text keeps Inter', () => {
    for (const face of arabicFaces()) {
      expect(face).toMatch(/unicode-range:\s+U\+0600-06FF/);
      expect(face).not.toMatch(/U\+00/);
    }
  });

  it('downloads no web font for Arabic', () => {
    for (const face of arabicFaces()) {
      expect(face).not.toMatch(/url\(/);
    }
  });

  it('turns letter spacing off on Arabic pages so the letters stay joined', () => {
    expect(block(':root:lang(ar) *')).toMatch(
      /letter-spacing: normal !important/
    );
  });

  it('leaves the default stack without the Arabic face', () => {
    expect(stack(block(':root'), '--font-sans')).not.toContain('2anki Arabic');
  });
});
