import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

global.IntersectionObserver = class IntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SharedDeckPage from './SharedDeckPage';
import * as sharedDeckLib from '../../lib/backend/getSharedDeck';

vi.mock('../../lib/backend/getSharedDeck', () => ({
  getSharedDeckMeta: vi.fn(),
  getSharedDeckBatch: vi.fn(),
}));

const mockTrack = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

vi.mock('react-helmet-async', () => ({
  Helmet: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  HelmetProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function renderPage(token: string) {
  const client = makeQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/s/${token}`]}>
        <Routes>
          <Route path="/s/:token" element={<SharedDeckPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.sessionStorage.clear();
});

describe('SharedDeckPage', () => {
  it('renders the revoked-link message when meta returns a 404-style error', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockRejectedValue(
      new Error('This link was turned off by the owner.')
    );
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockRejectedValue(
      new Error('This link was turned off by the owner.')
    );

    renderPage('revoked-token');

    await screen.findByText('This link is no longer active.');
    expect(screen.getByText(/Ask them for a new one/i)).toBeInTheDocument();
  });

  it('renders card list when meta and batch resolve successfully', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 1,
      decks: [{ id: 1, fullName: 'Biology', path: ['Biology'], cardCount: 1 }],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [
        {
          id: 100,
          ord: 0,
          templateName: 'Basic',
          deckName: 'Biology',
          deckPath: ['Biology'],
          noteTypeName: 'Basic',
          css: '',
          front: '<p>Front</p>',
          back: '<p>Back</p>',
        },
      ],
      nextCursor: null,
      total: 1,
    });

    renderPage('active-token');

    await screen.findByText('Make your own deck');
    expect(screen.getByText('2anki')).toBeInTheDocument();
  });

  it('writes each shared card id into its frame script', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 1,
      decks: [{ id: 1, fullName: 'Biology', path: ['Biology'], cardCount: 1 }],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [
        {
          id: 100,
          ord: 0,
          templateName: 'Basic',
          deckName: 'Biology',
          deckPath: ['Biology'],
          noteTypeName: 'Basic',
          css: '',
          front: '<p>Front</p>',
          back: '<p>Back</p>',
        },
      ],
      nextCursor: null,
      total: 1,
    });

    const { container } = renderPage('id-token');

    await waitFor(() => {
      expect(
        container.querySelector('iframe')?.getAttribute('srcdoc')
      ).toContain('var cardId = "100";');
    });
  });

  it('renders download link pointing to /api/shares/:token/download', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 0,
      decks: [],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [],
      nextCursor: null,
      total: 0,
    });

    renderPage('my-token');

    await screen.findByText('Make your own deck');
    const link = screen.getByRole('link', { name: 'Download deck (.apkg)' });
    expect(link).toHaveAttribute('href', '/api/shares/my-token/download');
  });

  it('tracks a single shared_deck_viewed when meta resolves', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 0,
      decks: [],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [],
      nextCursor: null,
      total: 0,
    });

    renderPage('view-token');

    await screen.findByText('Make your own deck');
    await waitFor(() => {
      expect(
        mockTrack.mock.calls.filter(([name]) => name === 'shared_deck_viewed')
      ).toHaveLength(1);
    });
  });

  it('persists the shared-deck signup origin on mount', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 0,
      decks: [],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [],
      nextCursor: null,
      total: 0,
    });

    renderPage('origin-token');

    await screen.findByText('Make your own deck');
    expect(globalThis.sessionStorage.getItem('signup_origin')).toBe(
      '/shared-deck'
    );
  });

  it('tracks download and convert clicks on the action row', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 0,
      decks: [],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [],
      nextCursor: null,
      total: 0,
    });

    renderPage('click-token');

    await screen.findByText('Make your own deck');
    fireEvent.click(
      screen.getByRole('link', { name: 'Download deck (.apkg)' })
    );
    fireEvent.click(screen.getByRole('link', { name: 'Make your own deck' }));

    expect(mockTrack).toHaveBeenCalledWith('shared_deck_downloaded');
    expect(mockTrack).toHaveBeenCalledWith('shared_deck_convert_clicked');
  });

  it('shows an icon, not an emoji, when the shared deck has no cards', async () => {
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 0,
      decks: [],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards: [],
      nextCursor: null,
      total: 0,
    });

    renderPage('empty-token');

    const title = await screen.findByText('Empty deck');
    const icon = title.parentElement?.querySelector('[aria-hidden="true"]');
    expect(icon?.querySelector('svg')).not.toBeNull();
    expect(icon?.textContent).toBe('');
  });

  it('caps the preview at 8 cards and shows the count without fetching more', async () => {
    const cards = Array.from({ length: 20 }, (_, i) => ({
      id: i + 1,
      ord: 0,
      templateName: 'Basic',
      deckName: 'Biology',
      deckPath: ['Biology'],
      noteTypeName: 'Basic',
      css: '',
      front: `<p>Front ${i + 1}</p>`,
      back: `<p>Back ${i + 1}</p>`,
    }));
    vi.mocked(sharedDeckLib.getSharedDeckMeta).mockResolvedValue({
      totalCards: 20,
      decks: [{ id: 1, fullName: 'Biology', path: ['Biology'], cardCount: 20 }],
    });
    vi.mocked(sharedDeckLib.getSharedDeckBatch).mockResolvedValue({
      cards,
      nextCursor: 21,
      total: 20,
    });

    const { container } = renderPage('big-token');

    await screen.findByText('Make your own deck');
    await waitFor(() => {
      expect(container.querySelectorAll('iframe')).toHaveLength(8);
    });
    expect(screen.getByText('Showing 8 of 20 cards')).toBeInTheDocument();
    expect(screen.getByText('20 cards')).toBeInTheDocument();
    expect(screen.queryByText('Loading more…')).not.toBeInTheDocument();
  });
});
