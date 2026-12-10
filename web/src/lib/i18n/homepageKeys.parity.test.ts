import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/homepage.json', {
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

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function flatten(
  value: unknown,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  if (typeof value === 'string') {
    out[prefix] = value;
    return out;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    flatten(child, prefix === '' ? key : `${prefix}.${key}`, out);
  }
  return out;
}

function strings(lang: string): Record<string, string> {
  return flatten(modules[`./locales/${lang}/homepage.json`].default);
}

function placeholders(text: string): string[] {
  return (text.match(/\{\{\s*[^}]+\s*\}\}/g) ?? []).sort();
}

function pluralBases(keys: string[]): string[] {
  return [
    ...new Set(
      keys
        .filter((key) => PLURAL_SUFFIX.test(key))
        .map((key) => key.replace(PLURAL_SUFFIX, ''))
    ),
  ].sort();
}

const english = strings('en');
const englishKeys = Object.keys(english);
const singleKeys = englishKeys.filter((key) => !PLURAL_SUFFIX.test(key));
const pluralKeys = pluralBases(englishKeys);

describe('homepage namespace parity', () => {
  it.each(LANGS)(
    '%s has every non-plural key with the same placeholders',
    (lang) => {
      const local = strings(lang);
      for (const key of singleKeys) {
        expect(typeof local[key], `${lang} ${key}`).toBe('string');
        expect(placeholders(local[key]), `${lang} ${key}`).toEqual(
          placeholders(english[key])
        );
      }
    }
  );

  it.each(LANGS)('%s has every plural form its language needs', (lang) => {
    const local = strings(lang);
    expect(pluralBases(Object.keys(local))).toEqual(pluralKeys);
    for (const base of pluralKeys) {
      for (const form of PLURAL_FORMS[lang]) {
        const value = local[`${base}_${form}`];
        expect(typeof value, `${lang} ${base}_${form}`).toBe('string');
        expect(value).toContain('{{count}}');
      }
    }
  });

  it.each(LANGS)('%s keeps the pass names in English', (lang) => {
    expect(strings(lang)['elsewhere.appBody']).toMatch(
      /Day Pass.*Week Pass.*Semester Pass.*Pro/
    );
  });
});
