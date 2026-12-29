import { describe, expect, it } from 'vitest';

import { NEGATIVE_REASONS } from '../../pages/DownloadsPage/components/DeckFeedbackPrompt';

const downloadsx = import.meta.glob('./locales/*/downloadsx.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

const LANGS = [
  'en',
  'de',
  'es',
  'fr',
  'it',
  'ja',
  'nl',
  'pl',
  'pt',
  'ru',
  'zh',
];

function feedback(lang: string): Record<string, unknown> {
  return downloadsx[`./locales/${lang}/downloadsx.json`].default
    .feedback as Record<string, unknown>;
}

const reasonKeys = NEGATIVE_REASONS.map((item) =>
  item.labelKey.replace('feedback.', '')
);

describe('deck feedback reason i18n key parity', () => {
  it.each(LANGS)('%s labels every fixed reason', (lang) => {
    for (const key of reasonKeys) {
      expect(feedback(lang)[key]).toEqual(expect.stringMatching(/\S/));
    }
  });

  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates the new reason labels',
    (lang) => {
      for (const key of [
        'reasonWrongOrMissing',
        'reasonEmptyDeck',
        'reasonSlow',
        'reasonLimit',
      ]) {
        expect(feedback(lang)[key]).not.toBe(feedback('en')[key]);
      }
    }
  );

  it.each(LANGS)('%s drops the retired reason labels', (lang) => {
    for (const key of [
      'reasonImagesMissing',
      'reasonWrongCards',
      'reasonTooFewCards',
    ]) {
      expect(feedback(lang)).not.toHaveProperty(key);
    }
  });
});
