import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import supportedOptions from './supportedOptions';

const EN_CARD_OPTIONS_PATH = join(
  __dirname,
  '../../../web/src/lib/i18n/locales/en/cardoptions.json'
);

function englishImageQuizDescription(): string {
  const english = JSON.parse(readFileSync(EN_CARD_OPTIONS_PATH, 'utf8')) as {
    options: Record<string, { description: string }>;
  };
  return english.options['image-quiz-html-to-anki'].description;
}

function servedImageQuizDescription(): string | undefined {
  return supportedOptions().find(
    (option) => option.key === 'image-quiz-html-to-anki'
  )?.description;
}

describe('image quiz option served by GET /api/settings/card-options', () => {
  it('does not call what the option does OCR', () => {
    expect(servedImageQuizDescription()).not.toMatch(/\bOCR\b/i);
  });

  it('serves the English locale description with the provider named generically', () => {
    expect(servedImageQuizDescription()).toBe(
      englishImageQuizDescription().replaceAll(
        '{{provider}}',
        'your AI provider'
      )
    );
  });
});
