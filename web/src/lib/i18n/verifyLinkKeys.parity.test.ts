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
const KEYS = ['verifyLinkExpired', 'verifyLinkFallback'];

type Section = Record<string, unknown>;

function sections(lang: string): Section[] {
  const root = common[`./locales/${lang}/common.json`].default;
  const auth = root.auth as Record<string, Section>;
  return [root.account as Section, auth.topMessage];
}

describe('email confirmation link message parity', () => {
  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates every confirmation link message',
    (lang) => {
      const english = sections('en');
      sections(lang).forEach((section, index) => {
        for (const key of KEYS) {
          expect(section[key]).toEqual(expect.stringMatching(/\S/));
          expect(section[key]).not.toBe(english[index][key]);
        }
      });
    }
  );

  it.each(LANGS)(
    '%s uses no dashes in the confirmation link messages',
    (lang) => {
      for (const section of sections(lang)) {
        for (const key of KEYS) {
          expect(section[key]).not.toMatch(/[\u2013\u2014]/);
        }
      }
    }
  );
});
