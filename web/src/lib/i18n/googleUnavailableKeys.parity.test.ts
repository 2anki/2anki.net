import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/googleUnavailable.json', {
  eager: true,
}) as Record<string, { default: Record<string, string> }>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

function strings(lang: string): Record<string, string> {
  return modules[`./locales/${lang}/googleUnavailable.json`].default;
}

describe('Google Drive unavailable notice copy in every locale', () => {
  it.each(LANGS)('%s has exactly the drive key', (lang) => {
    expect(Object.keys(strings(lang))).toEqual(['drive']);
  });
});
