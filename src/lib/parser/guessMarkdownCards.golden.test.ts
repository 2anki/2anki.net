import fs from 'node:fs';
import path from 'node:path';

import { guessMarkdownCards } from './guessMarkdownCards';
import Note from './Note';

interface GoldenCase {
  input: string;
  formatDetected: string | null;
  notes: [string, string][];
}

const cases: GoldenCase[] = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '__fixtures__/guessMarkdownCards-golden.json'),
    'utf8'
  )
);

function expectedJson(goldenCase: GoldenCase): string {
  if (goldenCase.formatDetected === null) {
    return JSON.stringify(null);
  }
  return JSON.stringify({
    notes: goldenCase.notes.map(([name, back]) => new Note(name, back)),
    formatDetected: goldenCase.formatDetected,
  });
}

describe('guessMarkdownCards output captured from main at b3bab2c9b81f, before the linear scanners (never regenerate this fixture from the new code)', () => {
  it('covers every format the heuristic detects', () => {
    const formats = new Set(cases.map((c) => c.formatDetected));
    expect([...formats].sort()).toEqual(
      [
        'details-summary',
        'heading-body',
        'inline-double-colon',
        'qa-labels',
        'separator',
        null,
      ].sort()
    );
  });

  it.each(cases.map((goldenCase, index) => [index, goldenCase] as const))(
    'case %i converts byte for byte as before',
    (_index, goldenCase) => {
      expect(JSON.stringify(guessMarkdownCards(goldenCase.input))).toBe(
        expectedJson(goldenCase)
      );
    }
  );
});
