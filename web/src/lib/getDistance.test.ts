import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n, { SUPPORTED_LANGUAGES, type SupportedLanguage } from './i18n';
import { getDistance } from './getDistance';

const NOW = new Date('2026-12-29T12:00:00Z');
const TWO_MINUTES_AGO = new Date(NOW.getTime() - 2 * 60 * 1000);

const TWO_MINUTES_AGO_BY_LANGUAGE: Record<SupportedLanguage, string> = {
  en: '2 minutes ago',
  de: 'vor 2 Minuten',
  es: 'hace 2 minutos',
  ja: '2分前',
  fr: 'il y a 2 minutes',
  pt: 'há 2 minutos',
  ru: '2 минуты назад',
  it: '2 minuti fa',
  nl: '2 minuten geleden',
  pl: '2 minuty temu',
  zh: '2 分钟前',
  ar: 'منذ دقيقتين',
};

describe('getDistance', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await i18n.changeLanguage('en');
  });

  it.each(SUPPORTED_LANGUAGES.map((language) => [language]))(
    'renders the relative phrase in %s',
    async (language) => {
      await i18n.changeLanguage(language);
      expect(getDistance(TWO_MINUTES_AGO)).toBe(
        TWO_MINUTES_AGO_BY_LANGUAGE[language]
      );
    }
  );

  it('renders a regional variant with its base language', async () => {
    await i18n.changeLanguage('pt-BR');
    expect(getDistance(TWO_MINUTES_AGO)).toBe('há 2 minutos');
  });

  it('falls back to English for a language with no mapping', async () => {
    await i18n.changeLanguage('sv');
    expect(getDistance(TWO_MINUTES_AGO)).toBe('2 minutes ago');
  });
});
