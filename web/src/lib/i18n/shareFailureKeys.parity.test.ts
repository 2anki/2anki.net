import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from './supportedLanguages';

const previews = import.meta.glob('./locales/*/previews.json', {
  eager: true,
}) as Record<string, { default: { share: Record<string, unknown> } }>;

const LANGS = SUPPORTED_LANGUAGES;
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
