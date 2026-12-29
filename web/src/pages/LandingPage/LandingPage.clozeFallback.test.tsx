import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from './LandingPage';
import notionCopy from './copy/notion';
import ja from '../../lib/i18n/locales/ja/landing.json';
import type { LandingCopy } from './types';
import { ankiFidelityProof } from './copy/ankiFidelityProof';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

// These checks need an untranslated page: translating evernote-to-anki in landing.json breaks them.
const evernoteCopy = CONVERT_LANDING_PAGES.get(
  'evernote-to-anki'
) as LandingCopy;

function renderLanding(copy: LandingCopy) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={copy} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('cloze syntax on a landing page under a Japanese app', () => {
  beforeEach(async () => {
    await act(() => i18n.changeLanguage('ja'));
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders the cloze fidelity note exactly as written', () => {
    renderLanding(evernoteCopy);
    expect(screen.getByText(ankiFidelityProof[0].body)).toBeInTheDocument();
  });

  it('renders the translated cloze FAQ answer exactly as written', () => {
    renderLanding(notionCopy);
    const clozeAnswer = Object.values(ja.pages['notion-to-anki'].faqs).find(
      (faq) => faq.a.includes('{{c1::')
    )?.a;
    expect(clozeAnswer).toContain('{{c1::...}}');
    expect(screen.getByText(clozeAnswer ?? '')).toBeInTheDocument();
  });
});
