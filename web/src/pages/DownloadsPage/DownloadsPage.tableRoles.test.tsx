import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: mockJobs,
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

let mockJobs: JobResponse[] = [];

let mockUploads: {
  id: string;
  size_mb: number;
  owner: number;
  key: string;
  filename: string;
  object_id: string;
  created_at: string | null;
  empty_back_count?: number | null;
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

const expectedRoles: [string, string][] = [
  ['thead', 'rowgroup'],
  ['tbody', 'rowgroup'],
  ['tr', 'row'],
  ['th', 'columnheader'],
  ['td', 'cell'],
];

describe('DownloadsPage deck table roles', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [
      {
        id: 1 as JobsId,
        owner: 'owner-1',
        object_id: 'page-id',
        status: 'done',
        created_at: new Date('2026-05-10T11:30:00Z'),
        last_edited_time: new Date('2026-05-10T11:30:00Z'),
        title: 'A Notion page',
        type: 'page',
        job_reason_failure: null,
        card_count: null,
        restartable: false,
        download_key: 'deck.apkg',
        upload_id: null,
        empty_back_count: 0,
      },
    ];
    mockUploads = [
      {
        id: 'u-1',
        size_mb: 2,
        owner: 1,
        key: 'upload-deck.apkg',
        filename: 'An uploaded deck',
        object_id: 'upload-deck-uuid',
        created_at: '2026-05-18T10:00:00Z',
        empty_back_count: 3,
      },
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('keeps table semantics on every element when phone CSS turns rows into blocks', () => {
    renderDownloads();
    const table = screen
      .getByText('An uploaded deck')
      .closest('table') as HTMLTableElement;
    expect(table).toHaveAttribute('role', 'table');
    expect(table.querySelectorAll('td[colspan]').length).toBeGreaterThan(0);
    for (const [tag, role] of expectedRoles) {
      const elements = Array.from(table.querySelectorAll(tag));
      expect(elements.length).toBeGreaterThan(0);
      expect(
        elements.filter((element) => element.getAttribute('role') !== role)
      ).toEqual([]);
    }
  });
});
