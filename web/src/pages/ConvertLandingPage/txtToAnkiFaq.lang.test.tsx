import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from '../LandingPage/LandingPage';
import type { LandingCopy } from '../LandingPage/types';
import { CONVERT_LANDING_PAGES } from './convertLandingConfig';
import { NON_ENGLISH_LANGUAGES } from '../../lib/i18n/supportedLanguages';

type FaqSection = {
  pages: {
    'convert-txt-to-anki': { faqs: Record<string, { q: string; a: string }> };
  };
};

const landingResources = import.meta.glob<FaqSection>(
  '../../lib/i18n/locales/*/landing.json',
  { eager: true, import: 'default' }
);

function txtFaqsIn(language: string) {
  return Object.values(
    landingResources[`../../lib/i18n/locales/${language}/landing.json`].pages[
      'convert-txt-to-anki'
    ].faqs
  );
}

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const txtToAnki = CONVERT_LANDING_PAGES.get('txt-to-anki') as LandingCopy;

function renderTxtToAnki() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={txtToAnki} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('the text-file landing FAQ in every other app language', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(NON_ENGLISH_LANGUAGES)(
    'shows the translated questions and answers under %s',
    async (language) => {
      await act(() => i18n.changeLanguage(language));
      renderTxtToAnki();

      const faqs = txtFaqsIn(language);
      expect(faqs).toHaveLength(txtToAnki.faqs.length);
      for (const faq of faqs) {
        const question = screen.getByText(faq.q);
        expect(question.closest('[lang]')?.getAttribute('lang')).toBe(language);
        expect(screen.getByText(faq.a)).toBeInTheDocument();
      }
      expect(screen.queryByText(txtToAnki.faqs[0].q)).toBeNull();
    }
  );
});
