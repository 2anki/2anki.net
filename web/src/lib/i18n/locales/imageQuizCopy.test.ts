import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUPPORTED_LANGUAGES } from '../supportedLanguages';

interface ImageQuizCopy {
  label: string;
  description: string;
}

function imageQuizCopy(locale: string): ImageQuizCopy {
  const cardOptions = JSON.parse(
    readFileSync(join(__dirname, locale, 'cardoptions.json'), 'utf8')
  ) as { options: Record<string, ImageQuizCopy> };
  return cardOptions.options['image-quiz-html-to-anki'];
}

describe.each(SUPPORTED_LANGUAGES)('Image quiz option copy in %s', (locale) => {
  it('does not call what the option does OCR', () => {
    const { label, description } = imageQuizCopy(locale);

    expect(`${label} ${description}`).not.toMatch(/\bOCR\b/i);
  });

  it("still says the images go to the chosen provider's API", () => {
    expect(imageQuizCopy(locale).description).toMatch(
      /\{\{provider\}\}.*API|API.*\{\{provider\}\}/
    );
  });
});

describe('Image quiz option copy in English', () => {
  it('says AI reads the text in the images', () => {
    expect(imageQuizCopy('en').description).toBe(
      "AI reads the text in the images of HTML quizzes and turns the questions and answers into cards. Turning this on sends the images in your file to {{provider}}'s API to write the questions."
    );
  });
});
