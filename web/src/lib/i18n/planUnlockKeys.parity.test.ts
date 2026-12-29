import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/planUnlock.json', {
  eager: true,
}) as Record<string, { default: Record<string, string> }>;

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

function strings(lang: string): Record<string, string> {
  return modules[`./locales/${lang}/planUnlock.json`].default;
}

const placeholders = (text: string): string[] =>
  (text.match(/{{\w+}}/g) ?? []).sort();

describe('Unlock your plan copy in every locale', () => {
  it.each(LANGS)('%s has the same keys as English', (lang) => {
    expect(Object.keys(strings(lang)).sort()).toEqual(
      Object.keys(strings('en')).sort()
    );
  });

  it.each(LANGS)('%s keeps every {{placeholder}} English has', (lang) => {
    for (const [key, english] of Object.entries(strings('en'))) {
      expect([key, placeholders(strings(lang)[key])]).toEqual([
        key,
        placeholders(english),
      ]);
    }
  });

  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates every line rather than copying English',
    (lang) => {
      for (const [key, english] of Object.entries(strings('en'))) {
        expect([key, strings(lang)[key]]).not.toEqual([key, english]);
      }
    }
  );

  it.each(LANGS)('%s names support@2anki.net wherever English does', (lang) => {
    for (const [key, english] of Object.entries(strings('en'))) {
      if (english.includes('support@2anki.net')) {
        expect([key, strings(lang)[key]]).toEqual([
          key,
          expect.stringContaining('support@2anki.net'),
        ]);
      }
    }
  });

  it.each(LANGS)(
    '%s says nothing about what happens to sessions or the password',
    (lang) => {
      const all = Object.values(strings(lang)).join(' ').toLowerCase();
      for (const word of ['password', 'passwort', 'session', 'sign out']) {
        expect(all).not.toContain(word);
      }
    }
  );
});
