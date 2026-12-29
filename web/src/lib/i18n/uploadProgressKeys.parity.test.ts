import { describe, expect, it } from 'vitest';

const common = import.meta.glob('./locales/*/common.json', {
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

const PLURAL_FORMS: Record<string, string[]> = {
  en: ['one', 'other'],
  de: ['one', 'other'],
  es: ['one', 'other'],
  fr: ['one', 'other'],
  it: ['one', 'other'],
  nl: ['one', 'other'],
  pt: ['one', 'other'],
  ja: ['other'],
  pl: ['one', 'few', 'many', 'other'],
  ru: ['one', 'few', 'many', 'other'],
  zh: ['other'],
};

const PLACEHOLDERS: Record<string, string[]> = {
  uploading: ['{{percent}}'],
  uploadAmount: ['{{sent}}', '{{total}}'],
  uploadUnderAMinute: [],
  uploadKeepOpen: [],
  uploadStalled: [],
  uploadTooSlow: ['{{minutes}}'],
  cancelUpload: [],
  uploadedMakingDeck: [],
  uploadProgressLabel: [],
  uploadCancelled: [],
};

function uploadForm(lang: string): Record<string, unknown> {
  const upload = common[`./locales/${lang}/common.json`].default
    .upload as Record<string, unknown>;
  return upload.form as Record<string, unknown>;
}

describe('upload progress i18n key parity', () => {
  it.each(LANGS)('%s defines every upload progress line', (lang) => {
    const keys = uploadForm(lang);
    for (const [key, placeholders] of Object.entries(PLACEHOLDERS)) {
      const value = keys[key];
      expect(typeof value, key).toBe('string');
      for (const placeholder of placeholders) {
        expect(value, key).toContain(placeholder);
      }
    }
  });

  it.each(LANGS)(
    '%s defines the minutes-left plural forms with {{count}}',
    (lang) => {
      const keys = uploadForm(lang);
      for (const suffix of PLURAL_FORMS[lang]) {
        expect(keys[`uploadMinutesLeft_${suffix}`]).toContain('{{count}}');
      }
    }
  );
});
