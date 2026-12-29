import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../lib/interfaces/UserUpload';

const backend = {
  getUploads: vi.fn(),
  deleteUpload: vi.fn(),
  getJobs: vi.fn(),
  deleteJob: vi.fn(),
  getDropboxUploads: vi.fn(),
  deleteDropboxUpload: vi.fn(),
  getGoogleDriveUploads: vi.fn(),
  deleteGoogleDriveUpload: vi.fn(),
  getJobReport: vi.fn(),
  convert: vi.fn(),
};

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => backend,
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: { locals: { patreon: false, subscriber: false } },
  }),
}));

vi.mock('./hooks/useActiveShares', () => ({
  useActiveShares: () => [],
}));

type AnalyticsGlobals = {
  hj?: ReturnType<typeof vi.fn>;
  gtag?: ReturnType<typeof vi.fn>;
};

const buildUpload = (overrides: Partial<UserUpload> = {}): UserUpload => ({
  id: 'upload-1',
  size_mb: 1,
  owner: 1,
  key: 'first-deck.apkg',
  filename: 'First synthetic deck',
  object_id: 'object-1',
  created_at: '2026-12-28T10:00:00Z',
  source: null,
  dropped_image_count: null,
  image_drop_reason: null,
  empty_back_count: null,
  ...overrides,
});

const buildJob = (overrides: Partial<JobResponse> = {}): JobResponse => ({
  id: 7 as JobsId,
  owner: 'owner-1',
  object_id: 'page-id',
  status: 'done',
  created_at: new Date('2026-12-28T10:00:00Z'),
  last_edited_time: new Date('2026-12-28T10:00:00Z'),
  title: 'Synthetic Notion deck',
  type: 'page',
  job_reason_failure: null,
  card_count: 12,
  restartable: false,
  download_key: null,
  upload_id: null,
  empty_back_count: 0,
  ...overrides,
});

const renderDownloads = async () => {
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
  await screen.findByRole('table');
};

const clickAndSettle = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

describe('My decks delete confirmation edge cases', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    backend.getUploads.mockResolvedValue([buildUpload()]);
    backend.deleteUpload.mockResolvedValue(undefined);
    backend.getJobs.mockResolvedValue([]);
    backend.deleteJob.mockResolvedValue(undefined);
    backend.getDropboxUploads.mockResolvedValue([]);
    backend.deleteDropboxUpload.mockResolvedValue(undefined);
    backend.getGoogleDriveUploads.mockResolvedValue([]);
    backend.deleteGoogleDriveUpload.mockResolvedValue(undefined);
    backend.getJobReport.mockResolvedValue(null);
    backend.convert.mockResolvedValue(new Response(null));
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('sends one request and leaves no Delete? behind when an upload delete fails', async () => {
    backend.deleteUpload.mockRejectedValueOnce(new Error('synthetic failure'));
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', { name: 'Delete First synthetic deck' })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

    expect(backend.deleteUpload).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: 'Delete?' })
    ).not.toBeInTheDocument();
  });

  it('keeps the Notion deck and an enabled Delete button when the job delete fails', async () => {
    backend.getUploads.mockResolvedValue([]);
    backend.getJobs.mockResolvedValue([buildJob()]);
    backend.deleteJob.mockRejectedValueOnce(
      new Error('Cannot delete job while it is in progress')
    );
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', { name: 'Delete Synthetic Notion deck' })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

    expect(backend.deleteJob).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Synthetic Notion deck')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Delete Synthetic Notion deck' })
    ).toBeEnabled();
  });

  it.each([['cancelled'], ['interrupted']])(
    'asks before deleting a %s Notion deck',
    async (status: string) => {
      backend.getUploads.mockResolvedValue([]);
      backend.getJobs.mockResolvedValue([buildJob({ status })]);
      await renderDownloads();

      await clickAndSettle(
        screen.getByRole('button', { name: 'Delete Synthetic Notion deck' })
      );
      expect(backend.deleteJob).not.toHaveBeenCalled();

      await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));
      expect(backend.deleteJob).toHaveBeenCalledTimes(1);
      expect(backend.deleteJob).toHaveBeenCalledWith(7);
    }
  );
});
