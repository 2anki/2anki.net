import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: [],
    deleteJob: vi.fn(),
    restartJob: vi.fn(),
    refreshJobs: vi.fn().mockResolvedValue(undefined),
    lastFetchedAt: new Date('2026-05-18T12:00:00Z'),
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
  useUserLocals: () => ({
    data: { locals: { patreon: false, subscriber: false } },
  }),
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
  source?: string | null;
}[] = [];

const renderDownloads = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('DownloadsPage connector file row', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it("labels a connector-saved file row 'Made with Claude'", () => {
    mockUploads = [
      {
        id: 'u-mcp',
        size_mb: 2,
        owner: 1,
        key: 'mcp-deck.apkg',
        filename: 'Connector deck',
        object_id: 'mcp-deck-uuid',
        created_at: '2026-05-18T10:00:00Z',
        source: 'mcp',
      },
    ];
    renderDownloads();
    expect(screen.getByText('Made with Claude')).toBeInTheDocument();
    expect(screen.queryByText('From the app')).toBeNull();
  });
});
