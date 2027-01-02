import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const IMAGE_QUIZ_LINE = /Image Quiz HTML/;

const UPLOADED_IMAGES_EN = /AI reads the text in quiz images you upload/;
const UPLOADED_IMAGES_DE =
  /KI den Text in Quiz-Bildern|KI liest den Text in Quiz-Bildern/;

const DOC_FILES: [string, RegExp][] = [
  ['cards/card-options.md', UPLOADED_IMAGES_EN],
  ['reference/glossary.md', UPLOADED_IMAGES_EN],
  ['de/cards/card-options.md', UPLOADED_IMAGES_DE],
  ['de/reference/glossary.md', UPLOADED_IMAGES_DE],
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

describe.each(DOC_FILES)('Image quiz docs in %s', (file, uploadedImages) => {
  it('does not call what the option does OCR', () => {
    expect(imageQuizLine(file)).not.toMatch(/\bOCR\b/i);
  });

  it('says AI reads the quiz images you upload', () => {
    expect(imageQuizLine(file)).toMatch(uploadedImages);
  });

  it('still says the images go to Anthropic API', () => {
    expect(imageQuizLine(file)).toMatch(/Anthropic/);
  });
});
