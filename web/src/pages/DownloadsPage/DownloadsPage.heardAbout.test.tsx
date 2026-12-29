import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../lib/interfaces/UserUpload';

const mockGetHeardAboutAsk = vi.fn();
const mockUseUserLocals = vi.fn();
let mockJobs: JobResponse[] = [];
let mockUploads: UserUpload[] = [];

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
    uploads: mockUploads,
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
const signedOut = {
  data: { locals: { patreon: false, subscriber: false } },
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
  mockUploads = [];
  mockGetHeardAboutAsk.mockReset().mockResolvedValue(true);
  mockUseUserLocals.mockReset().mockReturnValue(signedIn);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null));
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('DownloadsPage where-did-you-hear question', () => {
  it('asks a new signed-in account after its download, in place of the deck rating', async () => {
    renderPage();
    await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    );

    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
  });

  it('does not ask before a deck is downloaded', async () => {
    renderPage();
    await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());

    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  it('shows the deck rating to a signed-in account that is not asked', async () => {
    mockGetHeardAboutAsk.mockResolvedValue(false);
    renderPage();
    await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    );

    expect(await screen.findByText(FEEDBACK)).toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  it('shows the deck rating when the ask lookup fails', async () => {
    mockGetHeardAboutAsk.mockRejectedValue(new Error('offline'));
    renderPage();
    await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    );

    expect(await screen.findByText(FEEDBACK)).toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  it('never looks up or asks a signed-out visitor, who still gets the deck rating', () => {
    mockUseUserLocals.mockReturnValue(signedOut);
    renderPage();

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    );

    expect(screen.getByText(FEEDBACK)).toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
    expect(mockGetHeardAboutAsk).not.toHaveBeenCalled();
  });

  it('asks nothing while the session is still loading', () => {
    mockUseUserLocals.mockReturnValue({ data: undefined, isLoading: true });
    renderPage();

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    );

    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  it('does not ask after a deck that was cut at the card limit', async () => {
    mockJobs = [
      buildJob({
        job_reason_failure: JSON.stringify({
          code: 'monthly_limit_partial',
          cards_delivered: 100,
          cards_held_back: 40,
          limit: 100,
        }),
      }),
    ];
    renderPage();
    await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: DECK_NAME })
    );

    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  describe('after an uploaded file', () => {
    const buildUpload = (overrides: Partial<UserUpload> = {}): UserUpload => ({
      id: '11',
      size_mb: 1,
      owner: 7,
      key: 'upload-key.apkg',
      filename: 'Anatomy Notes',
      object_id: 'upload-object',
      created_at: '2026-12-14T11:45:00Z',
      source: null,
      dropped_image_count: 0,
      image_drop_reason: null,
      empty_back_count: 0,
      cards_held_back: null,
      ...overrides,
    });

    const downloadUpload = async () => {
      mockJobs = [];
      renderPage();
      await waitFor(() => expect(mockGetHeardAboutAsk).toHaveBeenCalled());
      fireEvent.click(
        screen.getByRole('link', {
          name: 'Download',
          description: 'Anatomy Notes',
        })
      );
    };

    it('does not ask after an upload that was cut at the card limit', async () => {
      mockUploads = [buildUpload({ cards_held_back: 40 })];
      await downloadUpload();

      expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
    });

    it('does not show the deck rating after an upload cut at the card limit', async () => {
      mockGetHeardAboutAsk.mockResolvedValue(false);
      mockUploads = [buildUpload({ cards_held_back: 40 })];
      await downloadUpload();

      await act(async () => {});

      expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
      expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
    });

    it('still shows the deck rating after an upload that was not cut', async () => {
      mockGetHeardAboutAsk.mockResolvedValue(false);
      mockUploads = [buildUpload({ cards_held_back: null })];
      await downloadUpload();

      expect(await screen.findByText(FEEDBACK)).toBeInTheDocument();
    });

    it('still asks after an upload that was not cut', async () => {
      mockUploads = [buildUpload({ cards_held_back: null })];
      await downloadUpload();

      expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    });

    it('still asks after an upload from before the cut was recorded', async () => {
      mockUploads = [buildUpload({ cards_held_back: undefined })];
      await downloadUpload();

      expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    });
  });
});
