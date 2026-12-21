import { render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotionLandingPage } from './NotionLandingPage';
import { emitNotionMarketplacePage } from '../../../scripts/prerenderLandingPages';
import {
  headValues,
  prerenderOnlyMeta,
  withPrerenderedHead,
} from '../../test/prerenderedHead';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

import { track } from '../../lib/analytics/track';

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <HelmetProvider>
          <NotionLandingPage />
        </HelmetProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('NotionLandingPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('titles the page for turning Notion pages into cards, with no automatic sync promise', async () => {
    renderPage();

    await waitFor(() =>
      expect(document.title).toBe(
        'Turn Notion pages into Anki flashcards | 2anki'
      )
    );
    const description = document
      .querySelector('meta[name="description"]')
      ?.getAttribute('content');
    expect(description).toBe(
      'Turn your Notion pages into Anki flashcards. Unlimited cards on a monthly plan, or pay once with a Day Pass. No exports, no zips.'
    );
    expect(`${document.title} ${description}`).not.toMatch(/automatic|sync/i);
  });

  it('renders the hero headline', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Your Notion notes become Anki cards'
    );
  });

  it('features the Pro plan card without a hardcoded monthly price', () => {
    renderPage();
    expect(screen.getByText('Pro')).toBeInTheDocument();
    expect(screen.getByText('See pricing')).toBeInTheDocument();
    const unlimitedCard = screen
      .getByRole('heading', { name: 'Pro' })
      .closest('div')?.parentElement;
    if (unlimitedCard == null) throw new Error('Pro card not found');
    expect(within(unlimitedCard).queryByText(/\$\d/)).toBeNull();
    expect(screen.getByText('Recommended')).toBeInTheDocument();
  });

  it('renders the Day Pass plan card as the secondary option', () => {
    renderPage();
    expect(screen.getByText('Day Pass')).toBeInTheDocument();
    expect(screen.getByText('$6')).toBeInTheDocument();
  });

  it('does not advertise the Auto Sync plan', () => {
    renderPage();
    expect(screen.queryByText('Auto Sync')).not.toBeInTheDocument();
    expect(screen.queryByText('$30')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /get auto sync/i })
    ).not.toBeInTheDocument();
  });

  it('includes ?ref=notion-marketplace in the Connect Notion CTA href', () => {
    renderPage();
    const connectLink = screen.getByRole('link', { name: /connect notion/i });
    expect(connectLink.getAttribute('href')).toContain(
      'ref=notion-marketplace'
    );
  });

  it('includes ?ref=notion-marketplace in the Pro CTA href', () => {
    renderPage();
    const unlimitedLink = screen.getByRole('link', { name: /^get pro$/i });
    expect(unlimitedLink.getAttribute('href')).toContain(
      'ref=notion-marketplace'
    );
  });

  it('includes ?ref=notion-marketplace in the Day Pass CTA href', () => {
    renderPage();
    const dayPassLink = screen.getByRole('link', { name: /get day pass/i });
    expect(dayPassLink.getAttribute('href')).toContain(
      'ref=notion-marketplace'
    );
  });

  it('fires paywall_shown with surface notion-marketplace on mount', () => {
    renderPage();
    expect(track).toHaveBeenCalledWith('paywall_shown', {
      surface: 'notion-marketplace',
    });
  });
});

describe('NotionLandingPage over the prerendered /notion-marketplace/ head', () => {
  const URL = 'https://2anki.net/notion-marketplace/';
  const prerenderedHead = withPrerenderedHead(
    '/notion-marketplace',
    emitNotionMarketplacePage
  );

  it('keeps exactly one canonical', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    expect(headValues('link[rel="canonical"]', 'href')).toEqual([URL]);
  });

  it('keeps exactly one og:url', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    expect(headValues('meta[property="og:url"]', 'content')).toEqual([URL]);
  });

  it('keeps the one copy of each tag only the prerender writes', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    expect(prerenderOnlyMeta()).toEqual(prerenderOnlyMeta(prerenderedHead()));
  });
});
