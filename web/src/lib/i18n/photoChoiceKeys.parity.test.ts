import { describe, expect, it } from 'vitest';

const tools = import.meta.glob('./locales/*/tools.json', {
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

const accountx = import.meta.glob('./locales/*/accountx.json', {
  eager: true,
}) as Record<string, { default: { limit: Record<string, string> } }>;

const PHOTO_REFUSAL_KEYS = [
  'notAvailable',
  'signIn',
  'tooLarge',
  'quotaReached',
  'attemptsLimited',
  'noCardsGenerated',
  'genericReadError',
];

const THROWAWAY_PHOTO_REFUSAL_KEYS = [
  'disposableEmailPhoto',
  'disposableEmailPhotoHint',
];

function photoStrings(lang: string): [string, string][] {
  const photo = tools[`./locales/${lang}/tools.json`].default.photo as Record<
    string,
    unknown
  >;
  return Object.entries(photo).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  );
}

describe('photo to deck refusal copy', () => {
  it.each(LANGS)('%s writes its photo refusals without dashes', (lang) => {
    const photo = Object.fromEntries(photoStrings(lang));
    const limit = accountx[`./locales/${lang}/accountx.json`].default.limit;
    const refusals = [
      ...PHOTO_REFUSAL_KEYS.map((key) => photo[key]),
      ...THROWAWAY_PHOTO_REFUSAL_KEYS.map((key) => limit[key]),
    ];
    for (const refusal of refusals) {
      expect(typeof refusal).toBe('string');
      expect(refusal).not.toMatch(/[—–]/);
    }
  });

  it.each(LANGS)('%s joins no photo page clause with a dash', (lang) => {
    const offenders = photoStrings(lang)
      .filter(([, text]) => /—| – /.test(text))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
