import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';

const mockUseUserLocals = vi.fn();

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: [],
    deleteJob: vi.fn(),
    restartJob: vi.fn(),
    refreshJobs: vi.fn().mockResolvedValue(undefined),
    lastFetchedAt: new Date('2026-12-20T12:00:00Z'),
    restartUi: {},
  }),
}));

vi.mock('./hooks/useUploads', () => ({
  default: () => ({
    uploads: mockUploads,
    loading: false,
    error: null,
    deleteUpload: vi.fn(),
    refreshUploads: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    getJobReport: vi.fn().mockResolvedValue(null),
    convert: vi.fn().mockResolvedValue(new Response(null)),
  }),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

vi.mock('./hooks/useDropboxUploads', () => ({
  default: () => ({
    uploads: [],
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));

vi.mock('./hooks/useGoogleDriveUploads', () => ({
  default: () => ({
    uploads: [],
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));

vi.mock('./hooks/useActiveShares', () => ({
  useActiveShares: () => [],
}));

type AnalyticsGlobals = {
  hj?: ReturnType<typeof vi.fn>;
  gtag?: ReturnType<typeof vi.fn>;
};

let mockUploads: {
  id: string;
  size_mb: number;
  owner: number;
  key: string;
  filename: string;
  object_id: string;
  created_at: string | null;
}[] = [];

const SAVED_DECK = {
  id: 'u1',
  size_mb: 1,
  owner: 1,
  key: 'deck-1.apkg',
  filename: 'deck.apkg',
  object_id: 'o1',
  created_at: '2026-12-20T10:00:00Z',
};

const GUIDE_TITLE = 'Make your first deck';

function localsWith(features: Record<string, boolean> | undefined) {
  return {
    data: { locals: { patreon: false, subscriber: false }, features },
    isLoading: false,
  };
}

const renderAt = (path: string) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <DownloadsPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('DownloadsPage first deck guide', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockUploads = [];
    mockUseUserLocals.mockReset().mockReturnValue(localsWith(undefined));
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('keeps the existing empty state when the session sends no flag', () => {
    renderAt('/downloads');
    expect(screen.getByText('No decks yet')).toBeInTheDocument();
    const makeDeck = screen.getByRole('link', { name: 'Make a deck' });
    expect(makeDeck).toHaveAttribute('href', '/notion');
    expect(screen.queryByText(GUIDE_TITLE)).not.toBeInTheDocument();
  });

  it('keeps the existing empty state when the flag is off', () => {
    mockUseUserLocals.mockReturnValue(localsWith({ firstDeckGuide: false }));
    renderAt('/downloads');
    expect(screen.getByText('No decks yet')).toBeInTheDocument();
    expect(screen.queryByText(GUIDE_TITLE)).not.toBeInTheDocument();
  });

  it('keeps the existing empty state while the locals are loading', () => {
    mockUseUserLocals.mockReturnValue({ data: undefined, isLoading: true });
    renderAt('/downloads');
    expect(screen.getByText('No decks yet')).toBeInTheDocument();
    expect(screen.queryByText(GUIDE_TITLE)).not.toBeInTheDocument();
  });

  it('shows the guide in place of the empty state when the flag is on', () => {
    mockUseUserLocals.mockReturnValue(localsWith({ firstDeckGuide: true }));
    renderAt('/downloads');
    const heading = screen.getByRole('heading', { name: GUIDE_TITLE });
    expect(heading).toBeInTheDocument();
    expect(screen.queryByText('No decks yet')).not.toBeInTheDocument();
    const upload = screen.getByRole('link', { name: 'Upload a file' });
    expect(upload).toHaveAttribute('href', '/upload/');
  });

  it('shows no guide to an account that has a deck, flag on', () => {
    mockUseUserLocals.mockReturnValue(localsWith({ firstDeckGuide: true }));
    mockUploads = [SAVED_DECK];
    const { container } = renderAt('/downloads');
    expect(screen.queryByText(GUIDE_TITLE)).not.toBeInTheDocument();
    expect(
      container.querySelector('a[href="/api/download/u/deck-1.apkg"]')
    ).toBeInTheDocument();
  });

  it('lists the same deck rows with the flag on as with it off', () => {
    mockUploads = [SAVED_DECK];
    const off = renderAt('/downloads');
    const rowsOff = off.container.querySelectorAll('tbody tr').length;
    off.unmount();
    mockUseUserLocals.mockReturnValue(localsWith({ firstDeckGuide: true }));
    const on = renderAt('/downloads');
    const rowsOn = on.container.querySelectorAll('tbody tr').length;
    expect(rowsOn).toBe(rowsOff);
    expect(rowsOn).toBeGreaterThan(0);
  });

  it('keeps the no-match message under a filter, flag on', () => {
    mockUseUserLocals.mockReturnValue(localsWith({ firstDeckGuide: true }));
    renderAt('/downloads?filter=ready');
    expect(screen.getByText('No decks match this filter.')).toBeInTheDocument();
    expect(screen.queryByText(GUIDE_TITLE)).not.toBeInTheDocument();
  });
});
