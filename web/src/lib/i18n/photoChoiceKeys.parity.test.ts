import { describe, expect, it } from 'vitest';

const tools = import.meta.glob('./locales/*/tools.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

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
};

function photoChoice(lang: string): Record<string, unknown> {
  const photo = tools[`./locales/${lang}/tools.json`].default.photo as Record<
    string,
    unknown
  >;
  return photo.choice as Record<string, unknown>;
}

function singularKeys(lang: string): string[] {
  return Object.keys(photoChoice(lang))
    .filter((key) => !key.startsWith('make_'))
    .sort();
}

describe('photo choice view i18n key parity', () => {
  it.each(LANGS)('%s has the same keys as English', (lang) => {
    expect(singularKeys(lang)).toEqual(singularKeys('en'));
  });

  it.each(LANGS)('%s has every plural form of the build button', (lang) => {
    const keys = photoChoice(lang);
    for (const form of PLURAL_FORMS[lang]) {
      const value = keys[`make_${form}`];
      expect(typeof value).toBe('string');
      expect(value).toContain('{{count}}');
    }
  });

  it.each(LANGS)('%s writes no exclamation marks or dashes', (lang) => {
    for (const value of Object.values(photoChoice(lang))) {
      expect(value).not.toMatch(/[!—–]/);
    }
  });

  it.each(LANGS)('%s keeps the 500 character cap as a digit', (lang) => {
    const keys = photoChoice(lang);
    expect(keys.instructionHint).toContain('500');
    expect(keys.expectedHint).toContain('500');
  });
});
