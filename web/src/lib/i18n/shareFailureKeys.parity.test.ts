import { describe, expect, it } from 'vitest';

const previews = import.meta.glob('./locales/*/previews.json', {
  eager: true,
}) as Record<string, { default: { share: Record<string, unknown> } }>;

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
const KEYS = ['lookupFailed', 'stopFailed'];

function share(lang: string): Record<string, unknown> {
  return previews[`./locales/${lang}/previews.json`].default.share;
}

describe('deck share failure message parity', () => {
  it.each(LANGS.filter((lang) => lang !== 'en'))(
    '%s translates every share failure message',
    (lang) => {
      for (const key of KEYS) {
        expect(share(lang)[key]).toEqual(expect.stringMatching(/\S/));
        expect(share(lang)[key]).not.toBe(share('en')[key]);
      }
    }
  );
});
