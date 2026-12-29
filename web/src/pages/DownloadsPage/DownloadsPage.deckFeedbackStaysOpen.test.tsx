import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
let tapSaveGate: Promise<void> | null = null;
let followUpGate: Promise<void> | null = null;
let followUpStatus = 204;
let failedTapSaves = 0;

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

const SUPPRESSED_UNTIL_KEY = '2anki_deck_feedback_suppressed_until';
const FAR_FUTURE = String(Date.parse('2999-01-01T00:00:00Z'));
const FEEDBACK = 'Did this deck come out right?';
const FOLLOW_UP = 'Glad it came out right. Anything that would make it better?';
const THANKS = 'Feedback received.';
const RECEIPT = { id: 7, token: 'tok' };
const DRAFT = 'the images are missing';
const SENDING = 'Sending';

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

interface DeckArm {
  label: string;
  install: () => void;
  deckA: string;
  deckB: string;
  cutDeck: string;
  askForA: { job_id: number | null; upload_id: number | null };
  askForB: { job_id: number | null; upload_id: number | null };
}

const jobArm: DeckArm = {
  label: 'Notion job row',
  install: () => {
    mockJobs = [
      buildJob(1, 'Pharmacology Ch. 4'),
      buildJob(2, 'Renal Physiology'),
      {
        ...buildJob(3, 'Endocrinology'),
        job_reason_failure: JSON.stringify({
          code: 'monthly_limit_partial',
          cards_delivered: 100,
          cards_held_back: 40,
          limit: 100,
        }),
      },
    ];
    mockUploads = [];
  },
  deckA: 'Pharmacology Ch. 4',
  deckB: 'Renal Physiology',
  cutDeck: 'Endocrinology',
  askForA: { job_id: 1, upload_id: null },
  askForB: { job_id: 2, upload_id: null },
};

const uploadArm: DeckArm = {
  label: 'uploaded file row',
  install: () => {
    mockJobs = [];
    mockUploads = [
      buildUpload(11, 'Cardiology.apkg'),
      buildUpload(12, 'Neurology.apkg'),
      { ...buildUpload(13, 'Endocrinology.apkg'), cards_held_back: 40 },
    ];
  },
  deckA: 'Cardiology.apkg',
  deckB: 'Neurology.apkg',
  cutDeck: 'Endocrinology.apkg',
  askForA: { job_id: null, upload_id: 11 },
  askForB: { job_id: null, upload_id: 12 },
};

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

const sentBody = (method: string, path: string): unknown =>
  JSON.parse(String(requestsTo(method, path)[0]?.[1]?.body));

const holdUntilReleased = () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
};

const askEvents = () =>
  mockTrack.mock.calls.filter(([name]) => name === HAPPY_SCORE_ASK_EVENT);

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
  mockTrack.mockClear();
  jobArm.install();
  tapSaveGate = null;
  followUpGate = null;
  followUpStatus = 204;
  failedTapSaves = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === '/api/emoji-feedback' && method === 'POST') {
      if (tapSaveGate != null) await tapSaveGate;
      if (failedTapSaves > 0) {
        failedTapSaves -= 1;
        return new Response(null, { status: 500 });
      }
      return jsonResponse(RECEIPT);
    }
    if (url === `/api/emoji-feedback/${RECEIPT.id}` && method === 'PATCH') {
      if (followUpGate != null) await followUpGate;
      return new Response(null, { status: followUpStatus });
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
    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: jobArm.deckA })
    );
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
    localStorage.setItem(SUPPRESSED_UNTIL_KEY, FAR_FUTURE);
    const client = queryClient();
    const { rerender } = render(pageTree(client));
    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: jobArm.deckA })
    );
    rerender(pageTree(client));

    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: 'Download',
          description: jobArm.deckA,
        })
      ).toBeInTheDocument()
    );
    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
    expect(requestsTo('POST', '/api/emoji-feedback')).toHaveLength(0);
    expect(askEvents()).toHaveLength(0);
  });

  it('keeps the draft and records one ask when another deck is downloaded mid-answer', async () => {
    const client = queryClient();
    const { rerender } = render(pageTree(client));
    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: jobArm.deckA })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Yes, it worked' })
    );
    fireEvent.change(screen.getByLabelText(FOLLOW_UP), {
      target: { value: DRAFT },
    });
    await waitFor(() =>
      expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
    );

    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: jobArm.deckB })
    );
    rerender(pageTree(client));

    expect(screen.getByLabelText(FOLLOW_UP)).toHaveValue(DRAFT);
    expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, jobArm.askForA]]);
  });

  it('hides the rating at once when it is dismissed', async () => {
    const client = queryClient();
    const { rerender } = render(pageTree(client));
    fireEvent.click(
      screen.getByRole('link', { name: 'Download', description: jobArm.deckA })
    );
    fireEvent.click(await screen.findByLabelText('Dismiss'));

    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
    rerender(pageTree(client));
    expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
  });
});

describe.each([jobArm, uploadArm])(
  'DownloadsPage deck rating across decks on a $label',
  (arm) => {
    beforeEach(() => {
      mockUseUserLocals.mockReturnValue(signedIn);
      arm.install();
    });

    it('keeps the follow-up open when the page re-renders for the same deck', async () => {
      const client = queryClient();
      const { rerender } = render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );

      rerender(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      rerender(pageTree(client));

      expect(screen.getByLabelText(FOLLOW_UP)).toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });

    it('records one ask, for the first deck, when a second deck is downloaded after a dismiss', async () => {
      const client = queryClient();
      render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(await screen.findByLabelText('Dismiss'));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      await waitFor(() =>
        expect(
          screen.getByRole('link', { name: 'Download', description: arm.deckB })
        ).toBeInTheDocument()
      );
      expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });

    it('neither asks nor thanks for the second deck after the first tap is saved', async () => {
      const client = queryClient();
      render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(await screen.findByText(THANKS)).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      await waitFor(() =>
        expect(screen.queryByText(THANKS)).not.toBeInTheDocument()
      );
      expect(screen.queryByLabelText(FOLLOW_UP)).not.toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });

    it('records one ask and keeps the follow-up when a second deck is downloaded while the tap is saving', async () => {
      const tapSave = holdUntilReleased();
      tapSaveGate = tapSave.gate;
      const client = queryClient();
      const { rerender } = render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).toBeNull();

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );
      rerender(pageTree(client));

      expect(screen.getByLabelText(FOLLOW_UP)).toBeInTheDocument();
      expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);

      tapSave.release();
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      expect(screen.getByLabelText(FOLLOW_UP)).toBeInTheDocument();
      expect(requestsTo('POST', '/api/emoji-feedback')).toHaveLength(1);
      expect(sentBody('POST', '/api/emoji-feedback')).toMatchObject(
        arm.askForA
      );
    });

    it.each([
      ['another deck', (a: DeckArm) => a.deckB],
      ['a deck cut at the card limit', (a: DeckArm) => a.cutDeck],
    ])(
      'keeps a half-typed comment when %s is downloaded after the tap is saved',
      async (_label, nextDeck) => {
        const client = queryClient();
        const { rerender } = render(pageTree(client));
        fireEvent.click(
          screen.getByRole('link', { name: 'Download', description: arm.deckA })
        );
        fireEvent.click(
          await screen.findByRole('button', { name: 'Yes, it worked' })
        );
        await waitFor(() =>
          expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
        );
        fireEvent.change(screen.getByLabelText(FOLLOW_UP), {
          target: { value: DRAFT },
        });

        fireEvent.click(
          screen.getByRole('link', {
            name: 'Download',
            description: nextDeck(arm),
          })
        );
        rerender(pageTree(client));

        expect(screen.getByLabelText(FOLLOW_UP)).toHaveValue(DRAFT);
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(await screen.findByText(THANKS)).toBeInTheDocument();
        expect(
          sentBody('PATCH', `/api/emoji-feedback/${RECEIPT.id}`)
        ).toMatchObject({ comment: DRAFT });
        expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
      }
    );

    it('asks again for the newer deck when it is downloaded before any tap', async () => {
      render(pageTree(queryClient()));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      expect(await screen.findByText(FEEDBACK)).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      await waitFor(() =>
        expect(askEvents()).toEqual([
          [HAPPY_SCORE_ASK_EVENT, arm.askForA],
          [HAPPY_SCORE_ASK_EVENT, arm.askForB],
        ])
      );
      expect(screen.getByText(FEEDBACK)).toBeInTheDocument();
    });

    it('keeps the draft for the first deck when the tap save failed and another deck is downloaded', async () => {
      failedTapSaves = 1;
      const client = queryClient();
      const { rerender } = render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      await waitFor(() =>
        expect(requestsTo('POST', '/api/emoji-feedback')).toHaveLength(1)
      );
      fireEvent.change(screen.getByLabelText(FOLLOW_UP), {
        target: { value: DRAFT },
      });

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );
      rerender(pageTree(client));

      expect(screen.getByLabelText(FOLLOW_UP)).toHaveValue(DRAFT);
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(await screen.findByText(THANKS)).toBeInTheDocument();
      const posts = requestsTo('POST', '/api/emoji-feedback');
      expect(posts).toHaveLength(2);
      expect(JSON.parse(String(posts[1]?.[1]?.body))).toMatchObject({
        ...arm.askForA,
        comment: DRAFT,
      });
    });

    it('keeps the picked reason and the draft of a negative rating when another deck is downloaded', async () => {
      const client = queryClient();
      const { rerender } = render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Something was off' })
      );
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );
      fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
      fireEvent.change(screen.getByLabelText('What went wrong?'), {
        target: { value: DRAFT },
      });

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );
      rerender(pageTree(client));

      expect(
        screen.getByRole('button', { name: 'Empty deck' })
      ).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByLabelText('What went wrong?')).toHaveValue(DRAFT);
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(
        await screen.findByText("We'll look at this deck.")
      ).toBeInTheDocument();
      expect(
        sentBody('PATCH', `/api/emoji-feedback/${RECEIPT.id}`)
      ).toMatchObject({ comment: `[empty_deck] ${DRAFT}` });
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });

    it('shows the thanks when another deck is downloaded while the comment is sending', async () => {
      const followUp = holdUntilReleased();
      followUpGate = followUp.gate;
      const client = queryClient();
      render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );
      fireEvent.change(screen.getByLabelText(FOLLOW_UP), {
        target: { value: DRAFT },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(await screen.findByText(SENDING)).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );
      followUp.release();

      expect(await screen.findByText(THANKS)).toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });

    it('keeps the retry when another deck is downloaded after the comment fails to send', async () => {
      followUpStatus = 500;
      const client = queryClient();
      render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(retry).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      expect(
        screen.getByRole('button', { name: 'Try again' })
      ).toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });

    it('asks nothing for the next deck after the follow-up is dismissed', async () => {
      const client = queryClient();
      render(pageTree(client));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Yes, it worked' })
      );
      await waitFor(() =>
        expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).not.toBeNull()
      );
      fireEvent.click(screen.getByLabelText('Dismiss'));

      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckB })
      );

      expect(screen.queryByText(FEEDBACK)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(FOLLOW_UP)).not.toBeInTheDocument();
      expect(askEvents()).toEqual([[HAPPY_SCORE_ASK_EVENT, arm.askForA]]);
    });
  }
);

const jobArmOfType = (type: string, label: string): DeckArm => ({
  ...jobArm,
  label,
  install: () => {
    mockJobs = [{ ...buildJob(1, jobArm.deckA), type }];
    mockUploads = [];
  },
});

describe.each([
  [jobArm, 'notion'],
  [jobArmOfType('upload', 'uploaded file job row'), null],
  [jobArmOfType('mcp', 'MCP job row'), null],
  [uploadArm, null],
])('DownloadsPage negative rating on a $label', (arm, fileFormat) => {
  it.each([
    ['signed-in', signedIn],
    ['signed-out', signedOut],
  ])(
    'sends what the deck was made from and that it converted, %s',
    async (_label, locals) => {
      mockUseUserLocals.mockReturnValue(locals);
      arm.install();
      render(pageTree(queryClient()));
      fireEvent.click(
        screen.getByRole('link', { name: 'Download', description: arm.deckA })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Something was off' })
      );

      await waitFor(() =>
        expect(requestsTo('POST', '/api/emoji-feedback')).toHaveLength(1)
      );
      expect(sentBody('POST', '/api/emoji-feedback')).toMatchObject({
        rating: 1,
        file_format: fileFormat,
        outcome: 'success',
      });
    }
  );
});
