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

describe('My decks delete confirmation', () => {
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

  it('does not delete an uploaded deck on the first click', async () => {
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );

    expect(backend.deleteUpload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete?' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByText('First synthetic deck')).toBeInTheDocument();
  });

  it('labels the confirm controls without the deck name', async () => {
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );

    const confirmControls = [
      screen.getByRole('button', { name: 'Delete?' }),
      screen.getByRole('button', { name: 'Cancel' }),
    ];
    for (const control of confirmControls) {
      expect(control.getAttribute('aria-label') ?? '').not.toContain(
        'First synthetic deck'
      );
      expect(control.textContent).not.toContain('First synthetic deck');
      expect(control.getAttribute('title') ?? '').not.toContain(
        'First synthetic deck'
      );
    }
  });

  it('deletes the uploaded deck when the second click confirms', async () => {
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

    expect(backend.deleteUpload).toHaveBeenCalledTimes(1);
    expect(backend.deleteUpload).toHaveBeenCalledWith('first-deck.apkg');
    expect(screen.queryByText('First synthetic deck')).not.toBeInTheDocument();
  });

  it('keeps the deck and returns focus to Delete when Cancel is clicked', async () => {
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Cancel' }));

    expect(backend.deleteUpload).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Delete?' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    ).toHaveFocus();
  });

  it('keeps the deck and returns focus to Delete when Escape is pressed', async () => {
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('button', { name: 'Delete?' }), {
        key: 'Escape',
      });
    });

    expect(backend.deleteUpload).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Delete?' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    ).toHaveFocus();
  });

  it('keeps the deck when the user clicks elsewhere on the page', async () => {
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('heading', { level: 1 }));
    });

    expect(backend.deleteUpload).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Delete?' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    ).toBeInTheDocument();
  });

  it('deletes only the confirmed row and leaves the others untouched', async () => {
    backend.getUploads.mockResolvedValue([
      buildUpload(),
      buildUpload({
        id: 'upload-2',
        key: 'second-deck.apkg',
        filename: 'Second synthetic deck',
        object_id: 'object-2',
      }),
    ]);
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );

    expect(screen.getAllByRole('button', { name: 'Delete?' })).toHaveLength(1);
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'Second synthetic deck',
      })
    ).toBeInTheDocument();

    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

    expect(backend.deleteUpload).toHaveBeenCalledTimes(1);
    expect(backend.deleteUpload).toHaveBeenCalledWith('first-deck.apkg');
    expect(screen.queryByText('First synthetic deck')).not.toBeInTheDocument();
    expect(screen.getByText('Second synthetic deck')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'Second synthetic deck',
      })
    ).toBeInTheDocument();
  });

  it('closes the first confirm when another row asks to delete', async () => {
    backend.getUploads.mockResolvedValue([
      buildUpload(),
      buildUpload({
        id: 'upload-2',
        key: 'second-deck.apkg',
        filename: 'Second synthetic deck',
        object_id: 'object-2',
      }),
    ]);
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );
    const secondDelete = screen.getByRole('button', {
      name: 'Delete',
      description: 'Second synthetic deck',
    });
    await act(async () => {
      fireEvent.pointerDown(secondDelete);
      fireEvent.click(secondDelete);
    });

    expect(screen.getAllByRole('button', { name: 'Delete?' })).toHaveLength(1);
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    ).toBeInTheDocument();
    expect(backend.deleteUpload).not.toHaveBeenCalled();
  });

  it.each([
    ['finished', 'done'],
    ['failed', 'failed'],
  ])(
    'asks before deleting a %s Notion deck',
    async (_label: string, status: string) => {
      backend.getUploads.mockResolvedValue([]);
      backend.getJobs.mockResolvedValue([buildJob({ status })]);
      await renderDownloads();

      await clickAndSettle(
        screen.getByRole('button', {
          name: 'Delete',
          description: 'Synthetic Notion deck',
        })
      );
      expect(backend.deleteJob).not.toHaveBeenCalled();

      await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));
      expect(backend.deleteJob).toHaveBeenCalledTimes(1);
      expect(backend.deleteJob).toHaveBeenCalledWith(7);
    }
  );

  it('stops an in-progress conversion on the first click, as before', async () => {
    backend.getUploads.mockResolvedValue([]);
    backend.getJobs.mockResolvedValue([
      buildJob({ status: 'claude:chunk:1:3', card_count: null }),
    ]);
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Cancel',
        description: 'Synthetic Notion deck',
      })
    );

    expect(backend.deleteJob).toHaveBeenCalledTimes(1);
    expect(backend.deleteJob).toHaveBeenCalledWith(7);
    expect(
      screen.queryByRole('button', { name: 'Delete?' })
    ).not.toBeInTheDocument();
  });

  it('removes a Dropbox file on the first click, as before', async () => {
    backend.getUploads.mockResolvedValue([]);
    backend.getDropboxUploads.mockResolvedValue([
      { id: 42, bytes: 100, name: 'Synthetic Dropbox file', created_at: null },
    ]);
    await renderDownloads();

    await clickAndSettle(
      await screen.findByRole('button', {
        name: 'Remove',
        description: 'Synthetic Dropbox file',
      })
    );

    expect(backend.deleteDropboxUpload).toHaveBeenCalledWith(42);
  });

  it('removes a Google Drive file on the first click, as before', async () => {
    backend.getUploads.mockResolvedValue([]);
    backend.getGoogleDriveUploads.mockResolvedValue([
      {
        id: 'drive-1',
        iconUrl: '',
        mimeType: 'text/csv',
        name: 'Synthetic Drive file',
        sizeBytes: null,
        url: '',
        last_converted_at: null,
      },
    ]);
    await renderDownloads();

    await clickAndSettle(
      await screen.findByRole('button', {
        name: 'Remove',
        description: 'Synthetic Drive file',
      })
    );

    expect(backend.deleteGoogleDriveUpload).toHaveBeenCalledWith('drive-1');
  });
});
