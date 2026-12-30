import { describe, expect, it, vi } from 'vitest';

import { SUPPORTED_LANGUAGES } from './i18n';

const NON_ENGLISH = SUPPORTED_LANGUAGES.filter((language) => language !== 'en');

describe('date-fns locale for every web language', () => {
  it.each(NON_ENGLISH)('loads a date-fns locale for %s', async (language) => {
    vi.resetModules();
    const { dateLocaleFor, loadDateLocale } = await import('./dateLocale');

    await loadDateLocale(language);

    expect(dateLocaleFor(language)?.code.split('-')[0]).toBe(language);
  });
});
