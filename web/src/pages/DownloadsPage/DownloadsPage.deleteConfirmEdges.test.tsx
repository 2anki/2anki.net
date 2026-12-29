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

const redirectOnError = vi.hoisted(() => vi.fn());

vi.mock('../../components/shared/redirectOnError', () => ({
  redirectOnError,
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

const plan = vi.hoisted(() => ({ patreon: false, subscriber: false }));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: { locals: { ...plan } },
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

const setError = vi.fn();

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
    plan.patreon = false;
    plan.subscriber = false;
    vi.clearAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  const statusError = (status: number) =>
    Object.assign(new Error(`Failed to delete upload: ${status}`), {
      status,
      method: 'DELETE',
    });

  const confirmDeleteOfFirstDeck = async () => {
    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'First synthetic deck',
      })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));
  };

  it.each([
    ['a server error', statusError(500)],
    ['a network error', new TypeError('Failed to fetch')],
  ])(
    'keeps My decks open with an inline error after %s on an upload delete',
    async (_label: string, failure: Error) => {
      backend.deleteUpload.mockRejectedValueOnce(failure);
      await renderDownloads();

      await confirmDeleteOfFirstDeck();

      expect(backend.deleteUpload).toHaveBeenCalledWith('first-deck.apkg');
      expect(redirectOnError).not.toHaveBeenCalled();
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't delete that deck. It's still here. Try again in a moment."
      );
      expect(
        screen.getByRole('button', {
          name: 'Delete',
          description: 'First synthetic deck',
        })
      ).toBeEnabled();
    }
  );

  it.each([
    ['subscriber', { patreon: false, subscriber: true }],
    ['lifetime', { patreon: true, subscriber: false }],
  ])(
    'keeps My decks open after a server error for a %s account',
    async (
      _name: string,
      account: { patreon: boolean; subscriber: boolean }
    ) => {
      Object.assign(plan, account);
      backend.deleteUpload.mockRejectedValueOnce(statusError(500));
      await renderDownloads();

      await confirmDeleteOfFirstDeck();

      expect(redirectOnError).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't delete that deck. It's still here. Try again in a moment."
      );
      expect(screen.getByText('First synthetic deck')).toBeInTheDocument();
    }
  );

  it('clears the inline error once a retried upload delete succeeds', async () => {
    backend.deleteUpload.mockRejectedValueOnce(statusError(500));
    await renderDownloads();

    await confirmDeleteOfFirstDeck();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await confirmDeleteOfFirstDeck();

    expect(backend.deleteUpload).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('First synthetic deck')).not.toBeInTheDocument();
  });

  it('sends the user to log in when an upload delete answers 401', async () => {
    const failure = statusError(401);
    backend.deleteUpload.mockRejectedValueOnce(failure);
    await renderDownloads();

    await confirmDeleteOfFirstDeck();

    expect(redirectOnError).toHaveBeenCalledWith(failure);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('removes the upload row without an error when the delete answers 404', async () => {
    backend.deleteUpload.mockRejectedValueOnce(statusError(404));
    await renderDownloads();

    await confirmDeleteOfFirstDeck();

    expect(redirectOnError).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('First synthetic deck')).not.toBeInTheDocument();
  });

  const connectorSources = [
    {
      source: 'Dropbox',
      rowName: 'Synthetic Dropbox file',
      deleteMock: backend.deleteDropboxUpload,
      showRow: () =>
        backend.getDropboxUploads.mockResolvedValue([
          {
            id: 3,
            bytes: 1024,
            name: 'Synthetic Dropbox file',
            created_at: '2026-12-28T10:00:00Z',
          },
        ]),
    },
    {
      source: 'Google Drive',
      rowName: 'Synthetic Drive file',
      deleteMock: backend.deleteGoogleDriveUpload,
      showRow: () =>
        backend.getGoogleDriveUploads.mockResolvedValue([
          {
            id: 'drive-file-1',
            iconUrl: 'https://drive-thirdparty.googleusercontent.com/16/pdf',
            mimeType: 'application/pdf',
            name: 'Synthetic Drive file',
            sizeBytes: '1024',
            url: 'https://drive.google.com/file/d/drive-file-1/view',
            last_converted_at: '2026-12-28T10:00:00Z',
          },
        ]),
    },
  ];

  const removeConnectorRow = async (rowName: string) => {
    await clickAndSettle(
      await screen.findByRole('button', {
        name: 'Remove',
        description: rowName,
      })
    );
  };

  describe.each(connectorSources)(
    'a $source row',
    ({ rowName, deleteMock, showRow }) => {
      beforeEach(() => {
        backend.getUploads.mockResolvedValue([]);
        showRow();
      });

      it.each([
        ['a server error', statusError(500)],
        ['a network error', new TypeError('Failed to fetch')],
      ])(
        'stays on My decks with the inline error after %s',
        async (_label: string, failure: Error) => {
          deleteMock.mockRejectedValueOnce(failure);
          await renderDownloads();

          await removeConnectorRow(rowName);

          expect(deleteMock).toHaveBeenCalledTimes(1);
          expect(redirectOnError).not.toHaveBeenCalled();
          expect(screen.getByRole('alert')).toHaveTextContent(
            "Couldn't delete that deck. It's still here. Try again in a moment."
          );
          expect(screen.getByText(rowName)).toBeInTheDocument();
        }
      );

      it('sends the user to log in when the delete answers 401', async () => {
        const failure = statusError(401);
        deleteMock.mockRejectedValueOnce(failure);
        await renderDownloads();

        await removeConnectorRow(rowName);

        expect(redirectOnError).toHaveBeenCalledWith(failure);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });

      it('removes the row without an error when the delete answers 404', async () => {
        deleteMock.mockRejectedValueOnce(statusError(404));
        await renderDownloads();

        await removeConnectorRow(rowName);

        expect(redirectOnError).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.queryByText(rowName)).not.toBeInTheDocument();
      });

      it('clears the inline error once a retried delete succeeds', async () => {
        deleteMock.mockRejectedValueOnce(statusError(500));
        await renderDownloads();

        await removeConnectorRow(rowName);
        expect(screen.getByRole('alert')).toBeInTheDocument();

        await removeConnectorRow(rowName);

        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.queryByText(rowName)).not.toBeInTheDocument();
      });
    }
  );

  describe('bringing the delete error into view', () => {
    const scrollIntoView = vi.fn();

    beforeEach(() => {
      Element.prototype.scrollIntoView = scrollIntoView;
    });

    afterEach(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });

    it('scrolls to the error on each failed delete, so a user far down the list sees it', async () => {
      backend.deleteUpload
        .mockRejectedValueOnce(statusError(500))
        .mockRejectedValueOnce(statusError(500));
      await renderDownloads();

      await confirmDeleteOfFirstDeck();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole('alert'));

      await confirmDeleteOfFirstDeck();
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    });

    it('does not scroll when the delete succeeds', async () => {
      await renderDownloads();

      await confirmDeleteOfFirstDeck();

      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });

  describe('a stale delete error from another source', () => {
    const [dropbox, drive] = connectorSources;
    const failingUploadDelete = () =>
      backend.deleteUpload.mockRejectedValueOnce(statusError(500));

    beforeEach(() => {
      backend.getUploads.mockResolvedValue([buildUpload()]);
      dropbox.showRow();
      drive.showRow();
    });

    it.each([dropbox, drive])(
      'clears after a $source delete succeeds following an upload delete failure',
      async ({ rowName }) => {
        failingUploadDelete();
        await renderDownloads();

        await confirmDeleteOfFirstDeck();
        expect(screen.getByRole('alert')).toBeInTheDocument();

        await removeConnectorRow(rowName);

        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.queryByText(rowName)).not.toBeInTheDocument();
        expect(screen.getByText('First synthetic deck')).toBeInTheDocument();
      }
    );

    it.each([dropbox, drive])(
      'clears after an upload delete succeeds following a $source delete failure',
      async ({ rowName, deleteMock }) => {
        deleteMock.mockRejectedValueOnce(statusError(500));
        await renderDownloads();

        await removeConnectorRow(rowName);
        expect(screen.getByRole('alert')).toBeInTheDocument();

        await confirmDeleteOfFirstDeck();

        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(
          screen.queryByText('First synthetic deck')
        ).not.toBeInTheDocument();
        expect(screen.getByText(rowName)).toBeInTheDocument();
      }
    );

    it('clears after a Dropbox delete succeeds following a Drive delete failure', async () => {
      drive.deleteMock.mockRejectedValueOnce(statusError(500));
      await renderDownloads();

      await removeConnectorRow(drive.rowName);
      expect(screen.getByRole('alert')).toBeInTheDocument();

      await removeConnectorRow(dropbox.rowName);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText(drive.rowName)).toBeInTheDocument();
    });

    it('clears after a 404 delete elsewhere, since that deck is gone too', async () => {
      failingUploadDelete();
      dropbox.deleteMock.mockRejectedValueOnce(statusError(404));
      await renderDownloads();

      await confirmDeleteOfFirstDeck();
      await removeConnectorRow(dropbox.rowName);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText(dropbox.rowName)).not.toBeInTheDocument();
    });

    it('clears after a Notion deck delete succeeds following an upload delete failure', async () => {
      failingUploadDelete();
      backend.getJobs.mockResolvedValue([buildJob()]);
      await renderDownloads();

      await confirmDeleteOfFirstDeck();
      expect(screen.getByRole('alert')).toBeInTheDocument();

      await clickAndSettle(
        screen.getByRole('button', {
          name: 'Delete',
          description: 'Synthetic Notion deck',
        })
      );
      await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

      expect(backend.deleteJob).toHaveBeenCalledWith(7);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('still shows the error when a second source then fails too', async () => {
      failingUploadDelete();
      dropbox.deleteMock.mockRejectedValueOnce(statusError(500));
      await renderDownloads();

      await confirmDeleteOfFirstDeck();
      await removeConnectorRow(dropbox.rowName);

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't delete that deck. It's still here. Try again in a moment."
      );
      expect(screen.getByText(dropbox.rowName)).toBeInTheDocument();
      expect(screen.getByText('First synthetic deck')).toBeInTheDocument();
    });

    it('keeps the error when a later delete sends the user to log in', async () => {
      failingUploadDelete();
      const signedOut = statusError(401);
      dropbox.deleteMock.mockRejectedValueOnce(signedOut);
      await renderDownloads();

      await confirmDeleteOfFirstDeck();
      await removeConnectorRow(dropbox.rowName);

      expect(redirectOnError).toHaveBeenCalledWith(signedOut);
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('keeps the Notion deck and an enabled Delete button when the job delete fails', async () => {
    backend.getUploads.mockResolvedValue([]);
    backend.getJobs.mockResolvedValue([buildJob()]);
    backend.deleteJob.mockRejectedValueOnce(
      new Error('Cannot delete job while it is in progress')
    );
    await renderDownloads();

    await clickAndSettle(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'Synthetic Notion deck',
      })
    );
    await clickAndSettle(screen.getByRole('button', { name: 'Delete?' }));

    expect(backend.deleteJob).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith(expect.any(UserNotice));
    expect(screen.getByText('Synthetic Notion deck')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Delete',
        description: 'Synthetic Notion deck',
      })
    ).toBeEnabled();
  });

  it.each([['cancelled'], ['interrupted']])(
    'asks before deleting a %s Notion deck',
    async (status: string) => {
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
});
