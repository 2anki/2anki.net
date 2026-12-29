import { describe, expect, it } from 'vitest';

const japaneseFiles = import.meta.glob<string>('./locales/ja/*.json', {
  eager: true,
  query: '?raw',
  import: 'default',
});

const JAPANESE_CHARACTER = '[\\u3040-\\u30FF\\u3400-\\u9FFF]';
const HALF_WIDTH_AFTER_JAPANESE = new RegExp(`${JAPANESE_CHARACTER}[?!]`);
const HALF_WIDTH_BETWEEN_JAPANESE = new RegExp(
  `${JAPANESE_CHARACTER}[,:]${JAPANESE_CHARACTER}`
);

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      collectStrings(child, out);
    }
  }
}

describe('Japanese locale punctuation', () => {
  const entries = Object.entries(japaneseFiles);

  it('finds the Japanese locale files', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries)(
    '%s uses full-width punctuation after Japanese text',
    (_file, raw) => {
      const strings: string[] = [];
      collectStrings(JSON.parse(raw), strings);
      const offenders = strings.filter(
        (text) =>
          HALF_WIDTH_AFTER_JAPANESE.test(text) ||
          HALF_WIDTH_BETWEEN_JAPANESE.test(text)
      );
      expect(offenders).toEqual([]);
    }
  );
});
