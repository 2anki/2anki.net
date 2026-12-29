import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/heardAbout.json', {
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
  return modules[`./locales/${lang}/heardAbout.json`].default;
}

describe('Where did you hear about 2anki copy in every locale', () => {
  it.each(LANGS)('%s has the same keys as English', (lang) => {
    expect(Object.keys(strings(lang)).sort()).toEqual(
      Object.keys(strings('en')).sort()
    );
  });

  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates every line rather than copying English',
    (lang) => {
      for (const [key, english] of Object.entries(strings('en'))) {
        expect([key, strings(lang)[key]]).not.toEqual([key, english]);
      }
    }
  );

  it.each(LANGS)('%s keeps the brand names verbatim', (lang) => {
    expect(strings(lang).prompt).toContain('2anki');
    expect(strings(lang).sourceVideo).toContain('YouTube');
    expect(strings(lang).sourceVideo).toContain('TikTok');
  });
});
