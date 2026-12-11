import { describe, expect, it } from 'vitest';
import { localeChunkName } from './localeChunkName';

describe('localeChunkName', () => {
  it.each([
    ['/repo/web/src/lib/i18n/locales/de/common.json', 'locale-de'],
    ['/repo/web/src/lib/i18n/locales/de/landing.json', 'locale-de'],
    ['C:\\repo\\web\\src\\lib\\i18n\\locales\\ja\\upload.json', 'locale-ja'],
  ])('groups %s into %s', (id, chunk) => {
    expect(localeChunkName(id)).toBe(chunk);
  });

  it.each([
    '/repo/web/src/lib/i18n/locales/en/common.json',
    '/repo/web/src/lib/i18n/index.ts',
    '/repo/web/src/lib/i18n/locales/de/de.test.ts',
    '/repo/web/src/pages/DocsPage/content/de/intro.json',
  ])('leaves %s to the default chunking', (id) => {
    expect(localeChunkName(id)).toBeUndefined();
  });
});
