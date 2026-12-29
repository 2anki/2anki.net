import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import LandingPage from './LandingPage';
import notionCopy from './copy/notion';
import { ankiFidelityProof } from './copy/ankiFidelityProof';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

function renderLanding() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={notionCopy} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('English fallback copy holding cloze syntax under a Japanese app', () => {
  beforeEach(async () => {
    await act(() => i18n.changeLanguage('ja'));
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders the cloze fidelity note exactly as written', () => {
    renderLanding();
    expect(screen.getByText(ankiFidelityProof[0].body)).toBeInTheDocument();
  });

  it('renders the cloze FAQ answer exactly as written', () => {
    renderLanding();
    const clozeFaq = notionCopy.faqs.find((faq) => faq.a.includes('{{c1::'));
    expect(clozeFaq?.a).toContain('{{c1::...}}');
    expect(screen.getByText(clozeFaq?.a ?? '')).toBeInTheDocument();
  });
});
