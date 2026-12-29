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

function loginKeys(lang: string): Record<string, unknown> {
  const auth = common[`./locales/${lang}/common.json`].default.auth as Record<
    string,
    Record<string, unknown>
  >;
  return auth.login;
}

describe('login password-error i18n key parity', () => {
  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates every password-error sentence',
    (lang) => {
      for (const key of ['wrongCredentials', 'tooManyAttempts']) {
        expect(loginKeys(lang)[key]).toEqual(expect.stringMatching(/\S/));
        expect(loginKeys(lang)[key]).not.toBe(loginKeys('en')[key]);
      }
    }
  );

  it.each(LANGS)('%s has no sentence that depends on the account', (lang) => {
    expect(loginKeys(lang)).not.toHaveProperty('googleAccountHint');
    expect(loginKeys(lang)).not.toHaveProperty('passwordRetiredHint');
  });
});
