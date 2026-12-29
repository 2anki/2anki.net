import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type { DropboxUpload, GoogleDriveUpload } from '../../lib/backend';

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
    uploads: [],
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
    uploads: mockDropboxUploads,
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  }),
}));

vi.mock('./hooks/useGoogleDriveUploads', () => ({
  default: () => ({
    uploads: mockDriveUploads,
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

const DROPBOX_NAME = 'A Dropbox deck.apkg';
const DRIVE_NAME = 'A Drive document';
const LIMIT_TITLE = 'A deck over the monthly limit';

let mockJobs: JobResponse[] = [];
let mockDropboxUploads: DropboxUpload[] = [];
let mockDriveUploads: GoogleDriveUpload[] = [];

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

const describeElement = (element: Element) =>
  `<${element.tagName.toLowerCase()} role=${String(
    element.getAttribute('role')
  )}> ${(element.textContent ?? '').slice(0, 60)}`;

describe('DownloadsPage deck table roles with failure, Dropbox and Drive rows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T12:00:00Z'));
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    mockJobs = [
      {
        id: 2 as JobsId,
        owner: 'owner-1',
        object_id: 'limit-page-id',
        status: 'failed',
        created_at: new Date('2026-05-11T11:30:00Z'),
        last_edited_time: new Date('2026-05-11T11:30:00Z'),
        title: LIMIT_TITLE,
        type: 'page',
        job_reason_failure: JSON.stringify({
          code: 'monthly_limit',
          cards_used: 100,
          limit: 100,
          reset_on: '2026-02-01',
        }),
        card_count: null,
        restartable: false,
        download_key: null,
        upload_id: null,
        empty_back_count: 0,
      },
      {
        id: 3 as JobsId,
        owner: 'owner-1',
        object_id: 'answers-not-loaded-page-id',
        status: 'done',
        created_at: new Date('2026-05-11T11:00:00Z'),
        last_edited_time: new Date('2026-05-11T11:00:00Z'),
        title: 'Cell biology',
        type: 'page',
        job_reason_failure: null,
        card_count: 12,
        restartable: false,
        download_key: null,
        upload_id: null,
        empty_back_count: 0,
        back_fetch_failed_count: 2,
      },
    ];
    mockDropboxUploads = [
      {
        id: 77,
        bytes: 2048,
        name: DROPBOX_NAME,
        created_at: '2026-05-17T09:00:00Z',
      },
    ];
    mockDriveUploads = [
      {
        id: 'drive-1',
        iconUrl: 'https://example.test/icon.png',
        mimeType: 'application/vnd.google-apps.document',
        name: DRIVE_NAME,
        sizeBytes: '4096',
        url: 'https://example.test/drive-1',
        last_converted_at: '2026-05-16T09:00:00Z',
      },
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const deckTable = () =>
    screen.getByText(LIMIT_TITLE).closest('table') as HTMLTableElement;

  it('renders the failed limit job with its panel open, plus the Dropbox and Drive rows', () => {
    renderDownloads();
    const table = deckTable();
    expect(table.querySelectorAll('td[colspan="4"]').length).toBeGreaterThan(0);
    expect(
      screen.getByRole('button', { name: 'Collapse monthly limit details' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('cell', { name: DROPBOX_NAME })
    ).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: DRIVE_NAME })).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Remove',
        description: DROPBOX_NAME,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove', description: DRIVE_NAME })
    ).toBeInTheDocument();
  });

  it('keeps the table role and every row, header and cell role on every element', () => {
    renderDownloads();
    const table = deckTable();
    expect(table).toHaveAttribute('role', 'table');
    for (const [tag, role] of expectedRoles) {
      const elements = Array.from(table.querySelectorAll(tag));
      expect(elements.length).toBeGreaterThan(0);
      expect(
        elements
          .filter((element) => element.getAttribute('role') !== role)
          .map(describeElement)
      ).toEqual([]);
    }
  });
});
