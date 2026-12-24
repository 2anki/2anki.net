import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/googleUnavailable.json', {
  eager: true,
}) as Record<string, { default: Record<string, string> }>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

function strings(lang: string): Record<string, string> {
  return modules[`./locales/${lang}/googleUnavailable.json`].default;
}

describe('Google unavailable notice copy in every locale', () => {
  it.each(LANGS)('%s has exactly the signIn, signUp and drive keys', (lang) => {
    expect(Object.keys(strings(lang)).sort()).toEqual([
      'drive',
      'signIn',
      'signUp',
    ]);
  });

  it.each(LANGS)(
    '%s names the email button in both sign-in notices',
    (lang) => {
      expect(strings(lang).signIn).toContain('{{button}}');
      expect(strings(lang).signUp).toContain('{{button}}');
    }
  );
});
