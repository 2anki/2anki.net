import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';

const mockGetHeardAboutAsk = vi.fn();
const mockUseUserLocals = vi.fn();
let mockJobs: JobResponse[] = [];

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: mockJobs,
    deleteJob: vi.fn(),
    restartJob: vi.fn(),
    refreshJobs: vi.fn().mockResolvedValue(undefined),
    lastFetchedAt: new Date('2026-12-14T12:00:00Z'),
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

function emptyPagedUploads() {
  return {
    uploads: [],
    loading: false,
    error: false,
    deleteUpload: vi.fn(),
    loadMore: vi.fn(),
    hasMore: false,
  };
}

vi.mock('./hooks/useDropboxUploads', () => ({
  default: () => emptyPagedUploads(),
}));
vi.mock('./hooks/useGoogleDriveUploads', () => ({
  default: () => emptyPagedUploads(),
}));
vi.mock('./hooks/useActiveShares', () => ({ useActiveShares: () => [] }));

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    getJobReport: vi.fn().mockResolvedValue(null),
    getHeardAboutAsk: mockGetHeardAboutAsk,
    answerHeardAbout: vi.fn().mockResolvedValue(undefined),
    submitEmojiFeedback: vi.fn().mockResolvedValue(undefined),
    getPitchEligibility: vi.fn().mockResolvedValue({ producerPrompt: false }),
  }),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

import { DownloadsPage } from './DownloadsPage';

const QUESTION = 'Where did you hear about 2anki?';
const FEEDBACK = 'Did this deck come out right?';
const DECK_NAME = 'Pharmacology Ch. 4';

const signedIn = {
  data: {
    locals: { patreon: false, subscriber: false },
    user: { id: 7, email: 'learner@example.com' },
  },
  isLoading: false,
};

const buildJob = (overrides: Partial<JobResponse> = {}): JobResponse => ({
  id: 1 as JobsId,
  owner: 'owner-1',
  object_id: 'page-id',
  status: 'done',
  created_at: new Date('2026-12-14T11:30:00Z'),
  last_edited_time: new Date('2026-12-14T11:30:00Z'),
  title: 'Pharmacology Ch. 4',
  type: 'page',
  job_reason_failure: null,
  card_count: null,
  restartable: false,
  download_key: 'deck-abc123.apkg',
  upload_id: null,
  empty_back_count: 0,
  ...overrides,
});

const renderPage = () =>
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

beforeEach(() => {
  localStorage.clear();
  mockJobs = [buildJob()];
  mockGetHeardAboutAsk.mockReset().mockResolvedValue(true);
  mockUseUserLocals.mockReset().mockReturnValue(signedIn);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null));
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('DownloadsPage while the where-did-you-hear lookup hangs', () => {
  it('keeps the download link working and shows neither card', async () => {
    mockGetHeardAboutAsk.mockReturnValue(new Promise<boolean>(() => {}));
    renderPage();
    await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());

    const link = screen.getByRole('link', {
      name: 'Download',
      description: DECK_NAME,
    });
    expect(link.getAttribute('href')).toContain('deck-abc123.apkg');
    fireEvent.click(link);

    expect(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    ).toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
  });
});
