import { describe, expect, it } from 'vitest';
import notionZuAnkiCopy from './notion-zu-anki';
import pdfZuAnkiCopy from './pdf-zu-anki';
import powerpointZuAnkiCopy from './powerpoint-zu-anki';

function stringValues(node: unknown, path: string[] = []): [string, string][] {
  if (typeof node === 'string') return [[path.join('.'), node]];
  if (node !== null && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      stringValues(value, [...path, key])
    );
  }
  return [];
}

describe.each([
  ['notion-zu-anki', notionZuAnkiCopy],
  ['powerpoint-zu-anki', powerpointZuAnkiCopy],
  ['pdf-zu-anki', pdfZuAnkiCopy],
])('German landing copy %s', (_, copy) => {
  it('uses no em dash', () => {
    const offenders = stringValues(copy)
      .filter(([, value]) => value.includes('\u2014'))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
