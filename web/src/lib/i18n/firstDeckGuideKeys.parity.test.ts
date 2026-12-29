import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/firstDeckGuide.json', {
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
  return modules[`./locales/${lang}/firstDeckGuide.json`].default;
}

describe('First deck guide copy in every locale', () => {
  it.each(LANGS)('%s has the same keys as English', (lang) => {
    expect(Object.keys(strings(lang)).sort()).toEqual(
      Object.keys(strings('en')).sort()
    );
  });

  it.each(LANGS)('%s has no empty line', (lang) => {
    for (const value of Object.values(strings(lang))) {
      expect(value.trim().length).toBeGreaterThan(0);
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

  it.each(LANGS)('%s keeps product and format names verbatim', (lang) => {
    const copy = strings(lang);
    for (const name of ['Notion', 'PDF', 'CSV', 'Markdown']) {
      expect(copy.step1Body).toContain(name);
    }
    expect(copy.step2Body).toContain('.apkg');
    expect(copy.step3Body).toContain('.apkg');
    expect(copy.step3Body).toContain('AnkiDroid');
    expect(copy.pickNotionPage).toContain('Notion');
    expect(copy.exportHelp).toContain('Notion');
  });

  it.each(LANGS)('%s uses no em or en dash', (lang) => {
    for (const value of Object.values(strings(lang))) {
      expect(value).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
