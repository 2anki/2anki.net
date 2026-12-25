import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';

const mockUseUserLocals = vi.fn();
let mockJobs: JobResponse[] = [];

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

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

import { DownloadsPage } from './DownloadsPage';

const SUPPRESSED_UNTIL_KEY = '2anki_deck_feedback_suppressed_until';
const FEEDBACK = 'Did this deck come out right?';
const FOLLOW_UP = 'Glad it came out right. Anything that would make it better?';
const THANKS = 'Feedback received.';
const DOWNLOAD = 'Download Pharmacology Ch. 4';
const RECEIPT = { id: 7, token: 'tok' };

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

const buildJob = (): JobResponse => ({
  id: 1 as JobsId,
  owner: 'owner-1',
  object_id: 'page-id',
  status: 'done',
  created_at: new Date('2026-12-24T11:30:00Z'),
  last_edited_time: new Date('2026-12-24T11:30:00Z'),
  title: 'Pharmacology Ch. 4',
  type: 'page',
  job_reason_failure: null,
  card_count: null,
  restartable: false,
  download_key: 'deck-abc123.apkg',
  upload_id: null,
  empty_back_count: 0,
});

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const requestsTo = (method: string, path: string) =>
  vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(
      ([input, init]) =>
        String(input).startsWith(path) && (init?.method ?? 'GET') === method
    );

const queryClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

const pageTree = (client: QueryClient) => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/downloads']}>
      <DownloadsPage setError={vi.fn()} />
    </MemoryRouter>
  </QueryClientProvider>
);

beforeEach(() => {
  localStorage.clear();
  mockJobs = [buildJob()];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === '/api/emoji-feedback' && method === 'POST') {
      return jsonResponse(RECEIPT);
    }
    if (url === `/api/emoji-feedback/${RECEIPT.id}` && method === 'PATCH') {
      return new Response(null, { status: 204 });
    }
    if (url === '/api/users/me/heard-about') {
      return jsonResponse({ ask: false });
    }
    return jsonResponse({});
  });
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe.each([
  ['signed-in', signedIn],
  ['signed-out', signedOut],
])('DownloadsPage deck rating for a %s downloader', (_label, locals) => {
  beforeEach(() => {
    mockUseUserLocals.mockReturnValue(locals);
  });

  it('keeps the follow-up and the thanks open through page re-renders after the tap is saved', async () => {
    const client = queryClient();
    const { rerender } = render(pageTree(client));
    fireEvent.click(screen.getByLabelText(DOWNLOAD));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Yes, it worked' })
    );
    await waitFor(() =>
      expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
    );

    rerender(pageTree(client));

    const followUp = screen.getByLabelText(FOLLOW_UP);
    fireEvent.change(followUp, { target: { value: 'add a tag' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(THANKS)).toBeInTheDocument();
    expect(
      requestsTo('PATCH', `/api/emoji-feedback/${RECEIPT.id}`)
    ).toHaveLength(1);

    rerender(pageTree(client));

    expect(screen.getByText(THANKS)).toBeInTheDocument();
  });

  it('does not ask when an earlier answer is still suppressing the rating', async () => {
    localStorage.setItem(SUPPRESSED_UNTIL_KEY, String(Date.now() + 60_000));
    const client = queryClient();
    const { rerender } = render(pageTree(client));
    fireEvent.click(screen.getByLabelText(DOWNLOAD));
    rerender(pageTree(client));

    await waitFor(() =>
      expect(screen.getByLabelText(DOWNLOAD)).toBeInTheDocument()
    );
    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
    expect(requestsTo('POST', '/api/emoji-feedback')).toHaveLength(0);
  });

  it('hides the rating at once when it is dismissed', async () => {
    const client = queryClient();
    const { rerender } = render(pageTree(client));
    fireEvent.click(screen.getByLabelText(DOWNLOAD));
    fireEvent.click(await screen.findByLabelText('Dismiss'));

    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
    rerender(pageTree(client));
    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
  });
});
