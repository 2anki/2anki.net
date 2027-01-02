import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const IMAGE_QUIZ_LINE = /Image Quiz HTML/;

const DOC_FILES = [
  'cards/card-options.md',
  'reference/glossary.md',
  'de/cards/card-options.md',
  'de/reference/glossary.md',
];

function imageQuizLine(file: string): string {
  const lines = readFileSync(join(__dirname, 'content', file), 'utf8').split(
    '\n'
  );
  const line = lines.find((candidate) => IMAGE_QUIZ_LINE.test(candidate));
  if (line === undefined) {
    throw new Error(`No image quiz line in ${file}`);
  }
  return line;
}

describe.each(DOC_FILES)('Image quiz docs in %s', (file) => {
  it('does not call what the option does OCR', () => {
    expect(imageQuizLine(file)).not.toMatch(/\bOCR\b/i);
  });

  it('still says the images go to Anthropic API', () => {
    expect(imageQuizLine(file)).toMatch(/Anthropic/);
  });
});
