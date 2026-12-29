import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DownloadsPage } from './DownloadsPage';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../lib/interfaces/UserUpload';

const UPLOAD_NAME = 'Qzx synthetic upload.apkg';
const DONE_JOB_NAME = 'Qzx synthetic finished page';
const RUNNING_JOB_NAME = 'Qzx synthetic running page';
const DROPBOX_NAME = 'Qzx synthetic dropbox file';
const DRIVE_NAME = 'Qzx synthetic drive file';
const USER_TEXT = 'Qzx synthetic';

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
  id: 'upload 1/Qzx',
  size_mb: 1,
  owner: 1,
  key: 'stored-key.apkg',
  filename: UPLOAD_NAME,
  object_id: 'object-1',
  created_at: '2026-12-28T10:00:00Z',
  source: null,
  dropped_image_count: null,
  image_drop_reason: null,
  empty_back_count: null,
};

const buildJob = (overrides: Partial<JobResponse>): JobResponse => ({
  id: 7 as JobsId,
  owner: 'owner-1',
  object_id: 'page-id',
  status: 'done',
  created_at: new Date('2026-12-28T10:00:00Z'),
  last_edited_time: new Date('2026-12-28T10:00:00Z'),
  title: DONE_JOB_NAME,
  type: 'page',
  job_reason_failure: null,
  card_count: 12,
  restartable: false,
  download_key: 'job-key.apkg',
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
  await screen.findByText(DROPBOX_NAME);
  await screen.findByText(DRIVE_NAME);
};

const attributesHoldingUserText = () =>
  document.querySelectorAll(
    ['aria-label', 'title', 'alt', 'placeholder']
      .map((attribute) => `[${attribute}*="${USER_TEXT}"]`)
      .join(', ')
  );

describe('My decks keeps names out of Hotjar-recorded attributes', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
    backend.getUploads.mockResolvedValue([upload]);
    backend.getJobs.mockResolvedValue([
      buildJob({}),
      buildJob({
        id: 8 as JobsId,
        title: RUNNING_JOB_NAME,
        status: 'claude:chunk:1:3',
        card_count: null,
        download_key: null,
      }),
    ]);
    backend.getDropboxUploads.mockResolvedValue([
      { id: 42, bytes: 100, name: DROPBOX_NAME, created_at: null },
    ]);
    backend.getGoogleDriveUploads.mockResolvedValue([
      {
        id: 'drive-1',
        iconUrl: '',
        mimeType: 'text/csv',
        name: DRIVE_NAME,
        sizeBytes: null,
        url: '',
        last_converted_at: null,
      },
    ]);
    backend.getJobReport.mockResolvedValue(null);
    backend.convert.mockResolvedValue(new Response(null));
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it('puts no file, deck or page name in an aria-label, title, alt or placeholder', async () => {
    await renderDownloads();

    expect(attributesHoldingUserText()).toHaveLength(0);
  });

  it.each([
    ['link', 'Download', UPLOAD_NAME],
    ['link', 'Preview', UPLOAD_NAME],
    ['button', 'Delete', UPLOAD_NAME],
    ['link', 'Download', DONE_JOB_NAME],
    ['link', 'Preview', DONE_JOB_NAME],
    ['button', 'Delete', DONE_JOB_NAME],
    ['button', 'Cancel', RUNNING_JOB_NAME],
    ['button', 'Remove', DROPBOX_NAME],
    ['button', 'Remove', DRIVE_NAME],
  ])(
    'describes the %s "%s" with its row name, %s',
    async (role: string, name: string, rowName: string) => {
      await renderDownloads();

      expect(
        screen.getByRole(role, { name, description: rowName })
      ).toBeInTheDocument();
    }
  );

  it('builds the description id from the row id, never the name', async () => {
    await renderDownloads();

    const descriptionIds = Array.from(
      document.querySelectorAll('[aria-describedby]'),
      (element) => element.getAttribute('aria-describedby') ?? ''
    );
    expect(descriptionIds).toContain('downloads-row-name-upload-upload_1_Qzx');
    expect(descriptionIds.some((id) => id.includes('synthetic'))).toBe(false);
  });

  it('describes the delete confirm button with the row name', async () => {
    await renderDownloads();

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Delete', description: UPLOAD_NAME })
      );
    });

    expect(
      screen.getByRole('button', { name: 'Delete?', description: UPLOAD_NAME })
    ).toBeInTheDocument();
    expect(attributesHoldingUserText()).toHaveLength(0);
  });
});
