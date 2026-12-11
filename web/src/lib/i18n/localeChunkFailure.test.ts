import { describe, expect, it } from 'vitest';
import { isLocaleChunkFailure, trackLocaleLoad } from './localeChunkFailure';

const CHROME_LOCALE = new TypeError(
  'Failed to fetch dynamically imported module: https://2anki.net/assets/locale-de-DvC6-zqN.js'
);
const FIREFOX_LOCALE = new TypeError(
  'error loading dynamically imported module: https://2anki.net/assets/locale-pt-D_K9L66t.js'
);
const CHROME_ROUTE = new TypeError(
  'Failed to fetch dynamically imported module: https://2anki.net/assets/PricingPage-Ab12Cd34.js'
);
const SAFARI = new TypeError('Importing a module script failed.');

function whileLocaleLoads(check: () => void): Promise<void> {
  let finish: () => void = () => {};
  const pending = trackLocaleLoad(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  check();
  finish();
  return pending;
}

describe('isLocaleChunkFailure', () => {
  it.each([CHROME_LOCALE, FIREFOX_LOCALE])(
    'recognises a locale chunk named in the error: %s',
    (error) => {
      expect(isLocaleChunkFailure(error)).toBe(true);
    }
  );

  it('leaves a route chunk failure to the page reload', () => {
    expect(isLocaleChunkFailure(CHROME_ROUTE)).toBe(false);
  });

  it('leaves a route chunk failure to the page reload while a locale loads', async () => {
    await whileLocaleLoads(() => {
      expect(isLocaleChunkFailure(CHROME_ROUTE)).toBe(false);
    });
  });

  it('attributes an error without a URL to a locale load in flight', async () => {
    await whileLocaleLoads(() => {
      expect(isLocaleChunkFailure(SAFARI)).toBe(true);
    });
  });

  it('leaves an error without a URL to the page reload when no locale loads', () => {
    expect(isLocaleChunkFailure(SAFARI)).toBe(false);
  });

  it('stops counting a locale load once it fails', async () => {
    await trackLocaleLoad(() => Promise.reject(SAFARI)).catch(() => {});
    expect(isLocaleChunkFailure(SAFARI)).toBe(false);
  });

  it('ignores values that are not errors', () => {
    expect(isLocaleChunkFailure('locale-de-x.js')).toBe(false);
  });
});
