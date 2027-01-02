import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from './supportedLanguages';

const downloads = import.meta.glob('./locales/*/downloadsx.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

function whyReasons(lang: string): Record<string, unknown> {
  const skipped = downloads[`./locales/${lang}/downloadsx.json`].default
    .skippedAiFiles as Record<string, unknown>;
  return skipped.why as Record<string, unknown>;
}

describe('skipped AI file reasons i18n key parity', () => {
  it.each(SUPPORTED_LANGUAGES)('%s has every reason English has', (lang) => {
    expect(Object.keys(whyReasons(lang)).sort()).toEqual(
      Object.keys(whyReasons('en')).sort()
    );
  });

  it.each(SUPPORTED_LANGUAGES)(
    '%s writes no exclamation marks or dashes',
    (lang) => {
      for (const value of Object.values(whyReasons(lang))) {
        expect(value).not.toMatch(/[!—–]/);
      }
    }
  );
});
