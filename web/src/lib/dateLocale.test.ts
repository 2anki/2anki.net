import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = new Date('2026-12-29T12:00:00Z');
const TWO_MINUTES_AGO = new Date(NOW.getTime() - 2 * 60 * 1000);

const freshModules = async () => {
  vi.resetModules();
  const dateLocale = await import('./dateLocale');
  const { getDistance } = await import('./getDistance');
  const { default: i18n } = await import('./i18n');
  return { ...dateLocale, getDistance, i18n };
};

describe('date-fns locales on demand', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('date-fns/locale/ja');
    vi.resetModules();
  });

  it.each(['dateLocale.ts', 'getDistance.ts'])(
    'keeps date-fns locales out of the static imports of %s',
    (file) => {
      const source = readFileSync(path.join(__dirname, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]date-fns\/locale/);
    }
  );

  it('has no locale until the language is loaded', async () => {
    const { dateLocaleFor, loadDateLocale } = await freshModules();
    expect(dateLocaleFor('ru')).toBeUndefined();

    await loadDateLocale('ru');

    expect(dateLocaleFor('ru')?.code).toBe('ru');
    expect(dateLocaleFor('fr')).toBeUndefined();
  });

  it('shows English before the locale arrives and the language after', async () => {
    const { getDistance, i18n, loadDateLocale } = await freshModules();
    i18n.language = 'es';
    expect(getDistance(TWO_MINUTES_AGO)).toBe('2 minutes ago');

    await loadDateLocale('es');

    expect(getDistance(TWO_MINUTES_AGO)).toBe('hace 2 minutos');
    i18n.language = 'en';
  });

  it('resolves a regional tag to its base language', async () => {
    const { dateLocaleFor, loadDateLocale } = await freshModules();
    await loadDateLocale('pt-BR');
    expect(dateLocaleFor('pt')?.code).toBe('pt-BR');
  });

  it('stays on English when the locale chunk fails and loads on a later call', async () => {
    vi.doMock('date-fns/locale/ja', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    const { dateLocaleFor, loadDateLocale } = await freshModules();

    await expect(loadDateLocale('ja')).resolves.toBeUndefined();
    expect(dateLocaleFor('ja')).toBeUndefined();

    vi.doUnmock('date-fns/locale/ja');
    await loadDateLocale('ja');
    expect(dateLocaleFor('ja')?.code).toBe('ja');
  });

  it('does nothing for a language with no date-fns locale', async () => {
    const { dateLocaleFor, loadDateLocale } = await freshModules();
    await loadDateLocale('en');
    await loadDateLocale('toString');
    expect(dateLocaleFor('en')).toBeUndefined();
    expect(dateLocaleFor('toString')).toBeUndefined();
  });
});
