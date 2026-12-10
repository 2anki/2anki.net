import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from '../LandingPage/LandingPage';
import type { LandingCopy } from '../LandingPage/types';
import { CONVERT_LANDING_PAGES } from './convertLandingConfig';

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

  it.each(['de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'])(
    'shows the English questions and answers under %s',
    async (language) => {
      await act(() => i18n.changeLanguage(language));
      renderTxtToAnki();

      for (const faq of txtToAnki.faqs) {
        const question = screen.getByText(faq.q);
        expect(question.closest('[lang]')?.getAttribute('lang')).toBe('en');
        expect(screen.getByText(faq.a)).toBeInTheDocument();
      }
    }
  );
});
