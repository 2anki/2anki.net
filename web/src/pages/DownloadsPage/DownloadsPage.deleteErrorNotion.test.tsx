import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../lib/interfaces/UserUpload';
import { UserNotice } from '../../lib/errors/UserNotice';

vi.mock('../../components/shared/redirectOnError', () => ({
  redirectOnError: vi.fn(),
}));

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

const upload: UserUpload = {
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
};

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

const setError = vi.fn();
const scrollIntoView = vi.fn();

const deleteFailedText =
  "Couldn't delete that deck. It's still here. Try again in a moment.";

const renderDownloads = async () => {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={['/downloads']}>
        <DownloadsPage setError={setError} />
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

const failUploadDelete = async () => {
  await clickAndSettle(
    screen.getByRole('button', {
      name: 'Delete',
      description: 'First synthetic deck',
    })
  );
  await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));
};

describe('My decks delete error with a Notion deck', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    backend.getUploads.mockResolvedValue([upload]);
    backend.deleteUpload.mockRejectedValueOnce(
      Object.assign(new Error('Failed to delete upload: 500'), {
        status: 500,
        method: 'DELETE',
      })
    );
    backend.deleteJob.mockResolvedValue(undefined);
    backend.getDropboxUploads.mockResolvedValue([]);
    backend.getGoogleDriveUploads.mockResolvedValue([]);
    backend.getJobReport.mockResolvedValue(null);
    backend.convert.mockResolvedValue(new Response(null));
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('clears after cancelling a running Notion job following an upload delete failure', async () => {
    backend.getJobs.mockResolvedValue([
      buildJob({ status: 'claude:chunk:1:3' }),
    ]);
    await renderDownloads();

    await failUploadDelete();
    expect(screen.getByRole('alert')).toHaveTextContent(deleteFailedText);

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Cancel',
        description: 'Synthetic Notion deck',
      })
    );

    expect(backend.deleteJob).toHaveBeenCalledWith(7);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the error when a Notion deck delete then fails', async () => {
    backend.getJobs.mockResolvedValue([buildJob()]);
    backend.deleteJob.mockRejectedValueOnce(
      new Error('Cannot delete job while it is in progress')
    );
    await renderDownloads();

    await failUploadDelete();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'Synthetic Notion deck',
      })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

    expect(screen.getByRole('alert')).toHaveTextContent(deleteFailedText);
    expect(setError).toHaveBeenCalledWith(expect.any(UserNotice));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Synthetic Notion deck')).toBeInTheDocument();
  });
});
