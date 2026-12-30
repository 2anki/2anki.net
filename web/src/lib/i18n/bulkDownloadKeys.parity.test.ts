import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/bulkdownload.json', {
  eager: true,
}) as Record<string, { default: Record<string, string> }>;

const PLURAL_FORMS: Record<string, string[]> = {
  en: ['one', 'other'],
  de: ['one', 'other'],
  es: ['one', 'other'],
  fr: ['one', 'other'],
  it: ['one', 'other'],
  nl: ['one', 'other'],
  pt: ['one', 'other'],
  ja: ['other'],
  zh: ['other'],
  pl: ['one', 'few', 'many', 'other'],
  ru: ['one', 'few', 'many', 'other'],
};

const LANGS = Object.keys(PLURAL_FORMS);
const PLURAL_SUFFIX = /_(one|few|many|other)$/;

function strings(lang: string): Record<string, string> {
  return modules[`./locales/${lang}/bulkdownload.json`].default;
}

function baseKeys(lang: string): string[] {
  return [
    ...new Set(
      Object.keys(strings(lang)).map((key) => key.replace(PLURAL_SUFFIX, ''))
    ),
  ].sort();
}

const pluralBases = baseKeys('en').filter(
  (base) => strings('en')[`${base}_other`] != null
);

function tokens(text: string): string[] {
  return [...text.matchAll(/{{\w+}}|<\/?\w+>/g)].map(([token]) => token).sort();
}

describe('Bulk download copy in every locale', () => {
  it.each(LANGS)('%s has the same strings as English', (lang) => {
    expect(baseKeys(lang)).toEqual(baseKeys('en'));
  });

  it.each(LANGS)('%s fills every plural form it needs', (lang) => {
    for (const base of pluralBases) {
      expect(
        PLURAL_FORMS[lang].map((form) => strings(lang)[`${base}_${form}`])
      ).not.toContain(undefined);
    }
  });

  it.each(LANGS)('%s keeps the placeholders and tags', (lang) => {
    for (const [key, value] of Object.entries(strings(lang))) {
      const englishKey = key.replace(/_(few|many)$/, '_other');
      const english =
        strings('en')[englishKey] ?? strings('en')[`${englishKey}_other`];
      expect([key, tokens(value)]).toEqual([key, tokens(english)]);
    }
  });

  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates every line rather than copying English',
    (lang) => {
      for (const [key, value] of Object.entries(strings(lang))) {
        expect([key, value]).not.toEqual([key, strings('en')[key]]);
      }
    }
  );

  it.each(LANGS)('%s keeps .apkg, .zip and 2anki verbatim', (lang) => {
    const copy = strings(lang);
    expect(copy.mergedBody).toContain('.apkg');
    expect(copy.mergedBody).toContain('2anki');
    expect(copy.zipBody_other).toContain('.zip');
    expect(copy.zipBody_other).toContain('.apkg');
  });

  it.each(LANGS)('%s uses no em or en dash', (lang) => {
    for (const value of Object.values(strings(lang))) {
      expect(value).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
