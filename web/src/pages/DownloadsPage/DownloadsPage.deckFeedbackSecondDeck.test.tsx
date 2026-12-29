import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../lib/interfaces/UserUpload';

const mockUseUserLocals = vi.fn();
const mockTrack = vi.fn();
let mockJobs: JobResponse[] = [];
let mockUploads: UserUpload[] = [];

vi.mock('./hooks/useJobs', () => ({
  default: () => ({
    jobs: mockJobs,
    deleteJob: vi.fn(),
    restartJob: vi.fn(),
    refreshJobs: vi.fn().mockResolvedValue(undefined),
    lastFetchedAt: new Date('2026-12-24T12:00:00Z'),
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

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

import { DownloadsPage } from './DownloadsPage';
import { HAPPY_SCORE_ASK_EVENT } from './components/DeckFeedbackPrompt';

const FEEDBACK = 'Did this deck come out right?';

const signedIn = {
  data: {
    locals: { patreon: false, subscriber: false },
    user: { id: 7, email: 'learner@example.com' },
  },
  isLoading: false,
};

const buildJob = (id: number, title: string): JobResponse => ({
  id: id as JobsId,
  owner: 'owner-1',
  object_id: `page-${id}`,
  status: 'done',
  created_at: new Date('2026-12-24T11:30:00Z'),
  last_edited_time: new Date('2026-12-24T11:30:00Z'),
  title,
  type: 'page',
  job_reason_failure: null,
  card_count: null,
  restartable: false,
  download_key: `deck-${id}.apkg`,
  upload_id: null,
  empty_back_count: 0,
});

const buildUpload = (id: number, filename: string): UserUpload => ({
  id: String(id),
  size_mb: 1,
  owner: 7,
  key: `upload-${id}.apkg`,
  filename,
  object_id: `file-${id}`,
  created_at: '2026-12-24T11:30:00Z',
  source: null,
  dropped_image_count: 0,
  image_drop_reason: null,
  empty_back_count: 0,
  cards_held_back: 0,
  skipped_ai_files: [],
});

const jobArm = {
  label: 'Notion job row',
  install: () => {
    mockJobs = [buildJob(1, 'Deck One'), buildJob(2, 'Deck Two')];
    mockUploads = [];
  },
  deckA: 'Deck One',
  deckB: 'Deck Two',
  askForA: { job_id: 1, upload_id: null },
  askForB: { job_id: 2, upload_id: null },
};

const uploadArm = {
  label: 'uploaded file row',
  install: () => {
    mockJobs = [];
    mockUploads = [buildUpload(11, 'one.apkg'), buildUpload(12, 'two.apkg')];
  },
  deckA: 'one.apkg',
  deckB: 'two.apkg',
  askForA: { job_id: null, upload_id: 11 },
  askForB: { job_id: null, upload_id: 12 },
};

const askEvents = () =>
  mockTrack.mock.calls.filter(([name]) => name === HAPPY_SCORE_ASK_EVENT);

const pageTree = () => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <MemoryRouter initialEntries={['/downloads']}>
      <DownloadsPage setError={vi.fn()} />
    </MemoryRouter>
  </QueryClientProvider>
);

beforeEach(() => {
  localStorage.clear();
  mockTrack.mockClear();
  mockUseUserLocals.mockReturnValue(signedIn);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const body =
      String(input) === '/api/users/me/heard-about' ? { ask: false } : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe.each([jobArm, uploadArm])(
  'DownloadsPage deck rating for an unanswered first deck on a $label',
  (arm) => {
    beforeEach(() => {
      arm.install();
    });

    it('opens a fresh rating for the second deck when the first was not answered', async () => {
      render(pageTree());
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      expect(await screen.findByText(FEEDBACK)).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      expect(await screen.findByText(FEEDBACK)).toBeInTheDocument();
      expect(askEvents()).toEqual([
        [HAPPY_SCORE_ASK_EVENT, arm.askForA],
        [HAPPY_SCORE_ASK_EVENT, arm.askForB],
      ]);
    });
  }
);
