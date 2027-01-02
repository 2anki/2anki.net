import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import '@testing-library/jest-dom';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import UploadForm from './UploadForm';
import { AI_GIFT_QUERY_KEY } from '../../../../lib/hooks/useAiGift';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(() => ({
    data: undefined,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  })),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    getUploads: vi.fn().mockResolvedValue([]),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

vi.mock('./dropWaitPlan', () => ({ dropWaitDelays: vi.fn(() => []) }));

import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { track } from '../../../../lib/analytics/track';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import { storePassToken } from '../../../../lib/anonymousPass';

type Locals = ReturnType<typeof useUserLocals>['data'];

const mockUseUserLocals = vi.mocked(useUserLocals);
const trackMock = vi.mocked(track);

const freeSignedIn = {
  user: { id: 8, email: 'free@example.com' },
  locals: { owner: 8, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const paying = {
  user: { id: 7, email: 'paying@example.com' },
  locals: { owner: 7, patreon: false, subscriber: true, planSource: null },
  features: {},
} as unknown as Locals;

const signedOut = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const passHolder = {
  user: { id: 9, email: 'pass@example.com' },
  locals: {
    owner: 9,
    patreon: false,
    subscriber: true,
    passKind: '120d',
    planSource: null,
  },
  features: {},
} as unknown as Locals;

const signedOutPassHolder = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: true, passKind: '24h' },
  features: {},
} as unknown as Locals;

const usableGift = {
  state: 'claimed',
  credits: 100,
  hasCredits: true,
  validDays: 7,
  endsAt: '2099-12-01T00:00:00.000Z',
  expiresAt: '2099-12-01T00:00:00.000Z',
  firstUsed: false,
  feedbackDue: false,
  inUse: false,
  nextUploadUsesCredits: true,
  switchOnByDefault: false,
};

function setUserLocals(data: Locals) {
  const refetch = vi
    .fn()
    .mockResolvedValue({ data, status: 'success', isError: false });
  mockUseUserLocals.mockReturnValue({
    data,
    isLoading: false,
    error: null,
    isError: false,
    refetch,
  } as unknown as ReturnType<typeof useUserLocals>);
}

function jsonAnswer(status: number, body: unknown) {
  return {
    redirected: false,
    status,
    clone: () => ({ json: () => Promise.resolve(body) }),
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  };
}

function deckResponse(cards: number, headers: Record<string, string> = {}) {
  return {
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'File-Name': encodeURIComponent('notes.apkg'),
      'X-Card-Count': String(cards),
      ...headers,
    }),
    blob: () => Promise.resolve(new Blob(['apkg'])),
  };
}

const wordQuestion = jsonAnswer(409, {
  code: 'choose_word_layout',
  card_count: 6,
  blank_count: 6,
  layouts: [
    {
      layout: 'line-break',
      cards: 3,
      filled: 3,
      sample: { front: 'Frontal bone', back: 'Forms the forehead' },
    },
  ],
  best: 'line-break',
  saved_layout: null,
  saved_missed: false,
});

function stubServer(
  answers: unknown[],
  credits: Record<string, unknown> | null = null
): Mock {
  const pending = [...answers];
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/ai/credits') {
      return Promise.resolve(
        new Response(JSON.stringify(credits ?? {}), {
          status: credits == null ? 404 : 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    if (url === '/api/upload/file') {
      const answer = pending.length > 1 ? pending.shift() : pending[0];
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const callsTo = (fetchMock: Mock, url: string) =>
  fetchMock.mock.calls.filter(([calledUrl]) => calledUrl === url);

async function nthUpload(fetchMock: Mock, n: number): Promise<FormData> {
  await waitFor(() =>
    expect(
      callsTo(fetchMock, '/api/upload/file').length
    ).toBeGreaterThanOrEqual(n)
  );
  return callsTo(fetchMock, '/api/upload/file')[n - 1][1].body as FormData;
}

function renderForm(gift: unknown = null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (gift != null) {
    queryClient.setQueryData([...AI_GIFT_QUERY_KEY, true], gift);
  }
  const tree = (aiOn = false) => (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={aiOn} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(tree());
  return {
    ...view,
    rerenderForm: (aiOn = false) => view.rerender(tree(aiOn)),
  };
}

async function submitFiles(container: HTMLElement, names: string[]) {
  const input = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: names.map((name) => new File(['x'], name)),
    configurable: true,
  });
  input.removeAttribute('required');
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

const PICKER_TITLE = "We couldn't tell the questions from the answers";
const CLAUDE = 'Let AI write the cards';

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  localStorage.clear();
  trackMock.mockClear();
  setUserLocals(freeSignedIn);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UploadForm: how a Word file is written', () => {
  it('asks the server to check a single Word file, and only that', async () => {
    const fetchMock = stubServer([deckResponse(3), deckResponse(3)]);
    const { container, unmount } = renderForm();
    await submitFiles(container, ['notes.docx']);
    expect((await nthUpload(fetchMock, 1)).get('ask-word-layout')).toBe('true');
    unmount();

    const others = stubServer([deckResponse(3)]);
    const second = renderForm();
    await submitFiles(second.container, ['notes.docx', 'more.docx']);
    expect((await nthUpload(others, 1)).has('ask-word-layout')).toBe(false);
    second.unmount();

    const pdf = stubServer([deckResponse(3)]);
    const third = renderForm();
    await submitFiles(third.container, ['notes.pdf']);
    expect((await nthUpload(pdf, 1)).has('ask-word-layout')).toBe(false);
  });

  it('shows the question inside the drop zone and announces it', async () => {
    stubServer([wordQuestion]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    expect(await screen.findByText(PICKER_TITLE)).toHaveFocus();
    expect(
      screen.getByRole('radio', {
        name: 'Question and answer in one paragraph, on separate lines',
      })
    ).toBeChecked();
    expect(screen.getByText('notes.docx')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText(
          "We couldn't tell the questions from the answers. Choose how your document is written."
        )
      ).toBeInTheDocument()
    );
  });

  it('sends the same file again with the picked layout, without asking, and says how it was made', async () => {
    document.documentElement.dataset.auth = '1';
    const fetchMock = stubServer([wordQuestion, deckResponse(3)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Remember this for my Word files',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('rescue-rule')).toBe('line-break');
    expect(resend.has('ask-word-layout')).toBe(false);
    expect((resend.get('pakker') as File).name).toBe('notes.docx');
    expect(
      await screen.findByText(
        'Made using: Question and answer in one paragraph, on separate lines.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/Saved for your Word files\./)).toBeInTheDocument();
    const preferenceSave = callsTo(fetchMock, '/api/users/me/preferences');
    expect(
      preferenceSave.map(([, init]) => JSON.parse(String(init.body)))
    ).toContainEqual({ cardOptions: { 'word-layout': 'line-break' } });
    expect(localStorage.getItem('word-layout')).toBeNull();
    delete document.documentElement.dataset.auth;
  });

  it('makes a glossary with term and definition on one line and says so', async () => {
    const glossaryQuestion = jsonAnswer(409, {
      code: 'choose_word_layout',
      card_count: 4,
      blank_count: 4,
      layouts: [
        {
          layout: 'next-line',
          cards: 2,
          filled: 2,
          sample: {
            front: 'Frontal bone - Forms the forehead',
            back: 'Biceps brachii - Flexes the elbow',
          },
        },
        {
          layout: 'term-definition',
          cards: 4,
          filled: 4,
          sample: { front: 'Frontal bone', back: 'Forms the forehead' },
        },
      ],
      best: 'term-definition',
      saved_layout: null,
      saved_missed: false,
    });
    const fetchMock = stubServer([glossaryQuestion, deckResponse(4)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    const option = await screen.findByRole('radio', {
      name: 'Term and definition on one line',
    });
    expect(option).toBeChecked();
    expect(
      option.closest('label')?.querySelector('[id$="-hint"]')?.textContent
    ).toBe('Frontal bone → Forms the forehead');
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('rescue-rule')).toBe('term-definition');
    expect(
      await screen.findByText('Made using: Term and definition on one line.')
    ).toBeInTheDocument();
  });

  it('downloads the deck as it is with today’s notice', async () => {
    const fetchMock = stubServer([
      wordQuestion,
      deckResponse(6, { 'X-Blank-Back-Count': '6' }),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Download it as it is' })
    );
    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('word-layout')).toBe('as-is');
    expect(resend.has('ask-word-layout')).toBe(false);
    expect(
      await screen.findByText(
        /6 cards have no answer, so their backs are blank/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Made using/)).toBeNull();
  });

  it('shows today’s notice and no extra line when the picked layout is still mostly blank', async () => {
    stubServer([wordQuestion, deckResponse(3, { 'X-Blank-Back-Count': '3' })]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make my deck' })
    );
    expect(
      await screen.findByText(
        /3 cards have no answer, so their backs are blank/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Made using/)).toBeNull();
    expect(screen.queryByText(PICKER_TITLE)).toBeNull();
  });

  it.each([
    [
      'still mostly blank',
      () => deckResponse(3, { 'X-Blank-Back-Count': '3' }),
    ],
    [
      'refused',
      () => jsonAnswer(500, { code: 'unknown', message: 'Something broke' }),
    ],
  ])(
    'does not remember the layout when the second conversion is %s',
    async (_label, second) => {
      document.documentElement.dataset.auth = '1';
      const fetchMock = stubServer([wordQuestion, second()]);
      const { container } = renderForm();
      await submitFiles(container, ['notes.docx']);
      fireEvent.click(
        await screen.findByRole('checkbox', {
          name: 'Remember this for my Word files',
        })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
      await nthUpload(fetchMock, 2);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(callsTo(fetchMock, '/api/users/me/preferences')).toEqual([]);
      expect(screen.queryByText(/Saved for your Word files/)).toBeNull();
      delete document.documentElement.dataset.auth;
    }
  );

  it('does not remember the layout when the deck is only found again in My decks', async () => {
    document.documentElement.dataset.auth = '1';
    vi.mocked(get2ankiApi).mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      getUploads: vi.fn().mockResolvedValue([
        {
          key: 'deck-key',
          filename: 'notes.apkg',
          created_at: new Date(Date.now() + 1000).toISOString(),
        },
      ]),
    } as unknown as ReturnType<typeof get2ankiApi>);
    const fetchMock = stubServer([
      wordQuestion,
      new TypeError('Failed to fetch'),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Remember this for my Word files',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    await nthUpload(fetchMock, 2);
    await waitFor(() =>
      expect(
        container.querySelector('a[href="/api/download/u/deck-key"]')
      ).not.toBeNull()
    );
    expect(callsTo(fetchMock, '/api/users/me/preferences')).toEqual([]);
    expect(screen.queryByText(/Made using/)).toBeNull();
    expect(screen.queryByText(/Saved for your Word files/)).toBeNull();
    delete document.documentElement.dataset.auth;
  });

  it('goes back to the drop zone for a different file', async () => {
    stubServer([wordQuestion]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Try a different file' })
    );
    expect(screen.queryByText(PICKER_TITLE)).toBeNull();
  });

  it.each<[string, Locals, Record<string, unknown> | null, boolean, unknown?]>([
    ['a free account without credits', freeSignedIn, null, false],
    [
      'a free account holding a usable gift',
      freeSignedIn,
      null,
      true,
      usableGift,
    ],
    ['a signed-in pass holder', passHolder, null, true],
    [
      'a free account whose bought credits pay for uploads',
      freeSignedIn,
      {
        credits: 500,
        used: 0,
        allowance: 500,
        usable: true,
        boughtCreditsPayUploads: true,
        windowEnd: null,
        resets: 'month',
      },
      true,
    ],
    ['a paying account', paying, null, true],
  ])(
    'offers Claude to %s: %s',
    async (_label, locals, credits, offered, gift) => {
      setUserLocals(locals);
      stubServer([wordQuestion], credits);
      const { container } = renderForm(gift);
      await submitFiles(container, ['notes.docx']);
      await screen.findByText(PICKER_TITLE);
      if (offered) {
        expect(
          await screen.findByRole('radio', { name: CLAUDE })
        ).toBeInTheDocument();
      } else {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
        });
        expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();
      }
    }
  );

  it('sends Claude the file when Claude is picked', async () => {
    setUserLocals(paying);
    const fetchMock = stubServer([wordQuestion, deckResponse(9)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(await screen.findByRole('radio', { name: CLAUDE }));
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('claude-ai-flashcards')).toBe('true');
    expect(resend.has('ask-word-layout')).toBe(false);
    expect(resend.has('rescue-rule')).toBe(false);
  });

  it.each([
    ['no stored choice', null, "Your document goes to Anthropic's API."],
    [
      'a stored Anthropic choice',
      'anthropic',
      "Your document goes to Anthropic's API.",
    ],
    ['a stored Gemini choice', 'gemini', "Your document goes to Google's API."],
  ])(
    'names the AI provider from the session for %s',
    async (_label, chosen, line) => {
      setUserLocals({
        ...paying,
        aiProviders: { offered: ['anthropic', 'gemini'], chosen },
      } as unknown as Locals);
      stubServer([wordQuestion]);
      const { container } = renderForm();
      await submitFiles(container, ['notes.docx']);

      const option = await screen.findByRole('radio', { name: CLAUDE });
      expect(option.closest('label')).toHaveTextContent(line);
    }
  );

  it('shows the no-fit state with the AI block for a free account', async () => {
    stubServer([
      jsonAnswer(409, {
        code: 'choose_word_layout',
        card_count: 4,
        blank_count: 4,
        layouts: [],
        best: null,
        saved_layout: null,
        saved_missed: false,
      }),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    expect(
      await screen.findAllByText(
        "We couldn't find the answers in this document"
      )
    ).not.toHaveLength(0);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Get AI cards with a paid plan' })
    ).toBeInTheDocument();
  });
});

describe('UploadForm: a Word file no layout fits', () => {
  const NO_FIT_TITLE = "We couldn't find the answers in this document";
  const AS_IS = 'Download it as it is';
  const noFitBody = {
    code: 'choose_word_layout',
    card_count: 5,
    blank_count: 5,
    layouts: [],
    best: null,
    saved_layout: null,
    saved_missed: false,
  };

  it.each([
    ['a visitor without an account', signedOut, null, undefined, false],
    ['a free account', freeSignedIn, null, undefined, false],
    ['a paying account', paying, null, undefined, true],
    ['a signed-in pass holder', passHolder, null, undefined, true],
    ['a signed-out pass holder', signedOutPassHolder, null, undefined, false],
    [
      'a free account holding a usable gift',
      freeSignedIn,
      null,
      usableGift,
      true,
    ],
    [
      'a free account whose bought credits pay for uploads',
      freeSignedIn,
      {
        credits: 500,
        used: 0,
        allowance: 500,
        usable: true,
        boughtCreditsPayUploads: true,
        windowEnd: null,
        resets: 'month',
      },
      undefined,
      true,
    ],
  ])(
    'makes the deck as it is for %s, sending nothing to Claude without a click',
    async (_label, locals, credits, gift, claudeButtonShown) => {
      setUserLocals(locals);
      const question = jsonAnswer(409, noFitBody);
      if (locals?.user == null) question.headers.set('X-Upload-Owner', 'none');
      const fetchMock = stubServer(
        [question, deckResponse(5, { 'X-Blank-Back-Count': '5' })],
        credits
      );
      const { container } = renderForm(gift);
      await submitFiles(container, ['notes.docx']);
      expect((await screen.findAllByText(NO_FIT_TITLE)).length).toBeGreaterThan(
        0
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(screen.queryByRole('button', { name: CLAUDE }) != null).toBe(
        claudeButtonShown
      );
      expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();
      expect(
        screen
          .queryByRole('link', { name: 'Get AI cards with a paid plan' })
          ?.getAttribute('href') ?? null
      ).toBe(claudeButtonShown ? null : '/pricing/');
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: AS_IS }));
      const resend = await nthUpload(fetchMock, 2);
      expect(resend.get('word-layout')).toBe('as-is');
      expect(resend.get('claude-ai-flashcards') ?? 'false').toBe('false');
      expect(resend.has('ask-word-layout')).toBe(false);
      expect(resend.has('rescue-rule')).toBe(false);
      expect(
        await screen.findByText(
          /5 cards have no answer, so their backs are blank/
        )
      ).toBeInTheDocument();
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(2);
    }
  );

  it('sends the file to Claude only when a paying account clicks the Claude button', async () => {
    setUserLocals(paying);
    const fetchMock = stubServer([jsonAnswer(409, noFitBody), deckResponse(9)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(await screen.findByRole('button', { name: CLAUDE }));
    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('claude-ai-flashcards')).toBe('true');
    expect(resend.has('word-layout')).toBe(false);
    expect(resend.has('ask-word-layout')).toBe(false);
    expect(resend.has('rescue-rule')).toBe(false);
  });

  it('still offers a free account a paid plan, as a link to pricing only', async () => {
    setUserLocals(freeSignedIn);
    stubServer([jsonAnswer(409, noFitBody)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findAllByText(NO_FIT_TITLE);
    expect(
      screen.getByRole('link', { name: 'Get AI cards with a paid plan' })
    ).toHaveAttribute('href', '/pricing/');
  });
});

const glossaryOffers = {
  code: 'choose_word_layout',
  card_count: 4,
  blank_count: 4,
  layouts: [
    {
      layout: 'next-line',
      cards: 2,
      filled: 2,
      sample: {
        front: 'Frontal bone - Forms the forehead',
        back: 'Biceps brachii - Flexes the elbow',
      },
    },
    {
      layout: 'term-definition',
      cards: 4,
      filled: 4,
      sample: { front: 'Frontal bone', back: 'Forms the forehead' },
    },
  ],
  best: 'term-definition',
  saved_layout: null,
  saved_missed: false,
};

function visitorAnswer(body: unknown) {
  const answer = jsonAnswer(409, body);
  answer.headers.set('X-Upload-Owner', 'none');
  return answer;
}

const pairsOnlyQuestion = visitorAnswer({
  code: 'choose_word_layout',
  card_count: 4,
  blank_count: 4,
  layouts: [
    {
      layout: 'next-line',
      cards: 2,
      filled: 2,
      sample: { front: 'Frontal bone', back: 'Forms the forehead' },
    },
  ],
  best: 'next-line',
  saved_layout: null,
  saved_missed: false,
});

const noFitQuestion = visitorAnswer({
  code: 'choose_word_layout',
  card_count: 4,
  blank_count: 4,
  layouts: [],
  best: null,
  saved_layout: null,
  saved_missed: false,
});

const SWITCH = "Choose how it's written";
const MADE_WITH_TERMS = 'Made using: Term and definition on one line.';

describe('UploadForm: a Word file from a visitor without an account', () => {
  beforeEach(() => {
    setUserLocals(signedOut);
  });

  it('makes the deck with the best layout first instead of asking', async () => {
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      deckResponse(4),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);

    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('rescue-rule')).toBe('term-definition');
    expect(resend.has('ask-word-layout')).toBe(false);
    expect(resend.get('kept-owner')).toBe('none');
    expect((resend.get('pakker') as File).name).toBe('notes.docx');
    expect(await screen.findByText(MADE_WITH_TERMS)).toBeInTheDocument();
    expect(screen.queryByText(PICKER_TITLE)).toBeNull();
    expect(trackMock).toHaveBeenCalledWith('word_layout_auto_picked', {
      layout: 'term-definition',
    });
    expect(trackMock).not.toHaveBeenCalledWith(
      'word_layout_choice_shown',
      expect.anything()
    );
  });

  it('opens the question from the deck, without a remember box or Claude, and keeps it as it is from there', async () => {
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      deckResponse(4),
      deckResponse(4, { 'X-Blank-Back-Count': '4' }),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(await screen.findByRole('button', { name: SWITCH }));

    expect(
      await screen.findByText('Choose how your document is written')
    ).toBeInTheDocument();
    expect(trackMock).toHaveBeenCalledWith('word_layout_switch_opened', {
      layout: 'term-definition',
    });
    expect(
      screen.getByRole('radio', { name: 'Term and definition on one line' })
    ).toBeChecked();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Download it as it is' })
    );
    const third = await nthUpload(fetchMock, 3);
    expect(third.get('word-layout')).toBe('as-is');
    expect(third.has('rescue-rule')).toBe(false);
    expect(third.has('ask-word-layout')).toBe(false);
    expect(
      await screen.findByText(
        /4 cards have no answer, so their backs are blank/
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SWITCH })).toBeNull();
  });

  it('makes the deck again with the layout picked from the deck', async () => {
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      deckResponse(4),
      deckResponse(2),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(await screen.findByRole('button', { name: SWITCH }));
    fireEvent.click(
      await screen.findByRole('radio', {
        name: 'Each question, then its answer below it',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    expect((await nthUpload(fetchMock, 3)).get('rescue-rule')).toBe(
      'next-line'
    );
    expect(
      await screen.findByText(
        'Made using: Each question, then its answer below it.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SWITCH })).toBeNull();
  });

  it.each([
    ['only paragraph pairs fit', pairsOnlyQuestion],
    ['no layout fits', noFitQuestion],
  ])('still asks when %s, with one upload', async (_label, question) => {
    const fetchMock = stubServer([question, deckResponse(4)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    expect(
      (await screen.findAllByText(/We couldn't (tell|find)/)).length
    ).toBeGreaterThan(0);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('asks a signed-out pass holder, and offers no Claude as that needs sign-in', async () => {
    setUserLocals(signedOutPassHolder);
    storePassToken('cs_word_pass');
    const fetchMock = stubServer([visitorAnswer(glossaryOffers)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findByText(PICKER_TITLE);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('asks when the answer does not say which session sent the upload', async () => {
    const fetchMock = stubServer([
      jsonAnswer(409, glossaryOffers),
      deckResponse(4),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findByText(PICKER_TITLE);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });

  it('asks when the server says the upload came from an account', async () => {
    const fromAccount = jsonAnswer(409, glossaryOffers);
    fromAccount.headers.set('X-Upload-Owner', '8');
    const fetchMock = stubServer([fromAccount, deckResponse(4)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    expect(
      await screen.findByText(/Choose how your document is written\./)
    ).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    expect(trackMock).not.toHaveBeenCalledWith(
      'word_layout_auto_picked',
      expect.anything()
    );
  });

  it('shows the sign-up gate and no switch when the deck is held', async () => {
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      {
        redirected: false,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: () =>
          Promise.resolve({
            kind: 'held',
            cardCount: 21,
            cardsHeldBack: 13,
            totalCards: 34,
          }),
      },
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    expect((await nthUpload(fetchMock, 2)).get('rescue-rule')).toBe(
      'term-definition'
    );
    await waitFor(() =>
      expect(
        container.querySelector('output[aria-live="polite"]')?.textContent
      ).toBe('All 34 cards are ready. Create a free account to download them.')
    );
    expect(screen.queryByRole('button', { name: SWITCH })).toBeNull();
    expect(screen.queryByText(MADE_WITH_TERMS)).toBeNull();
  });

  it('still asks a free account', async () => {
    setUserLocals(freeSignedIn);
    const fetchMock = stubServer([jsonAnswer(409, glossaryOffers)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findByText(PICKER_TITLE);
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
  });
});

describe('the blank backs notice by format', () => {
  it.each([
    ['notes.csv', 'Put each answer in the column next to its question'],
    ['notes.xlsx', 'Put each answer in the column next to its question'],
    ['notes.tsv', 'Put each answer in the column next to its question'],
    ['notes.md', 'Put each question in a bullet with its answer indented'],
    ['notes.txt', 'Put each question in a bullet with its answer indented'],
  ])('fits %s', async (name, advice) => {
    stubServer([deckResponse(5, { 'X-Blank-Back-Count': '5' })]);
    const { container } = renderForm();
    await submitFiles(container, [name]);
    expect(await screen.findByText(new RegExp(advice))).toBeInTheDocument();
  });
});

describe('UploadForm: changing the AI provider on the Word question', () => {
  const offering = (locals: Locals, chosen: string | null, offered: string[]) =>
    ({ ...locals, aiProviders: { offered, chosen } }) as unknown as Locals;
  const BOTH = ['anthropic', 'openai'];
  const change = () => screen.queryByRole('button', { name: /^Change AI/ });
  const claudeRadio = () => screen.getByRole('radio', { name: /^Let AI/ });

  it.each([
    ['one provider', offering(paying, null, ['anthropic'])],
    ['a signed-out visitor', offering(signedOut, null, BOTH)],
    ['a free account AI is not offered to', offering(freeSignedIn, null, BOTH)],
  ])('shows no change for %s', async (_label, locals) => {
    setUserLocals(locals);
    stubServer([wordQuestion]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findByText(PICKER_TITLE);
    expect(change()).toBeNull();
  });

  it('names the new company, drops the AI pick, and keeps the file', async () => {
    setUserLocals(offering(paying, null, BOTH));
    const setAiProvider = vi.fn(async () => {
      setUserLocals(offering(paying, 'openai', BOTH));
      return 'saved' as const;
    });
    const api = vi.mocked(get2ankiApi);
    const original = api.getMockImplementation();
    api.mockReturnValue({
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      setAiProvider,
    } as unknown as ReturnType<typeof get2ankiApi>);
    try {
      const fetchMock = stubServer([wordQuestion, deckResponse(3)]);
      const { container, rerenderForm } = renderForm();
      await submitFiles(container, ['notes.docx']);
      await screen.findByText(PICKER_TITLE);
      fireEvent.click(claudeRadio());
      expect(claudeRadio()).toBeChecked();

      fireEvent.click(change()!);
      fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
      await screen.findByText(/^AI is off for uploads/);
      rerenderForm();
      expect(screen.getByText(/^Saved\. OpenAI writes/)).toBeInTheDocument();
      expect(
        await screen.findByText(/Your document goes to OpenAI's API/)
      ).toBeInTheDocument();
      expect(setAiProvider).toHaveBeenCalledWith('openai');
      expect(claudeRadio()).not.toBeChecked();
      expect(screen.getByText('notes.docx')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
      const resend = await nthUpload(fetchMock, 2);
      expect(resend.get('rescue-rule')).toBe('line-break');
      expect(resend.get('claude-ai-flashcards')).toBe('false');
      expect(resend.getAll('ai-provider')).toEqual(['openai']);
      expect((resend.get('pakker') as File).name).toBe('notes.docx');
    } finally {
      api.mockImplementation(original!);
    }
  });

  it('stops saying AI is off on the Word question once AI is turned on on the page', async () => {
    const original = vi.mocked(get2ankiApi).getMockImplementation();
    withSetAiProvider(async () => {
      setUserLocals(offering(paying, 'openai', BOTH));
      return 'saved' as const;
    });
    try {
      setUserLocals(offering(paying, null, BOTH));
      stubServer([wordQuestion]);
      const { container, rerenderForm } = renderForm();
      await submitFiles(container, ['notes.docx']);
      await screen.findByText(PICKER_TITLE);
      fireEvent.click(change()!);
      fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
      await screen.findByText(/^AI is off for uploads/);

      rerenderForm(true);
      expect(screen.queryByText(/^AI is off for uploads/)).toBeNull();
    } finally {
      vi.mocked(get2ankiApi).mockImplementation(original!);
    }
  });

  const withSetAiProvider = (setAiProvider: () => Promise<'saved'>) =>
    vi.mocked(get2ankiApi).mockReturnValue({
      getUploads: vi.fn().mockResolvedValue([]),
      getCheckoutPrices: vi.fn().mockResolvedValue(null),
      setAiProvider,
    } as unknown as ReturnType<typeof get2ankiApi>);

  it('names the company the layout question showed when reading the account again names another', async () => {
    setUserLocals(offering(paying, null, BOTH));
    const fetchMock = stubServer([wordQuestion, deckResponse(3)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findByText(PICKER_TITLE);
    mockUseUserLocals.mock.results.at(-1)?.value.refetch.mockResolvedValue({
      data: offering(paying, 'openai', BOTH),
      status: 'success',
      isError: false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    const resend = await nthUpload(fetchMock, 2);
    expect(resend.getAll('ai-provider')).toEqual(['anthropic']);
  });

  it('cannot send the AI pick while the company is being saved', async () => {
    const original = vi.mocked(get2ankiApi).getMockImplementation();
    let finishSave: (result: 'saved') => void = () => undefined;
    withSetAiProvider(
      () =>
        new Promise<'saved'>((resolve) => {
          finishSave = resolve;
        })
    );
    try {
      setUserLocals(offering(paying, null, BOTH));
      const fetchMock = stubServer([wordQuestion, deckResponse(3)]);
      const { container } = renderForm();
      await submitFiles(container, ['notes.docx']);
      await screen.findByText(PICKER_TITLE);
      fireEvent.click(claudeRadio());
      fireEvent.click(change()!);
      fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));

      expect(
        screen.getByRole('button', { name: 'Make my deck' })
      ).toBeDisabled();
      await act(async () => finishSave('saved'));
      await waitFor(() => expect(claudeRadio()).not.toBeChecked());
      expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);
    } finally {
      vi.mocked(get2ankiApi).mockImplementation(original!);
    }
  });

  const switchToOpenAiOnAnotherDevice = () => {
    const switched = offering(paying, 'openai', BOTH);
    mockUseUserLocals.mock.results
      .at(-1)
      ?.value.refetch.mockImplementation(async () => {
        setUserLocals(switched);
        return { data: switched, status: 'success', isError: false };
      });
  };

  it('holds the AI pick, asks for it again by its label, and then sends the file to the new company', async () => {
    setUserLocals(offering(paying, null, BOTH));
    const fetchMock = stubServer([wordQuestion, deckResponse(3)]);
    const { container, rerenderForm } = renderForm();
    await submitFiles(container, ['notes.docx']);
    await screen.findByText(PICKER_TITLE);
    fireEvent.click(claudeRadio());
    switchToOpenAiOnAnotherDevice();
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    await screen.findByRole('alert');
    rerenderForm();

    expect(screen.getByRole('alert')).toHaveTextContent(
      `Nothing was sent because your AI provider changed. To send this file to OpenAI, choose "${CLAUDE}" again.`
    );
    expect(claudeRadio()).not.toBeChecked();
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);

    fireEvent.click(claudeRadio());
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    const resend = await nthUpload(fetchMock, 2);
    expect(resend.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resend.getAll('ai-provider')).toEqual(['openai']);
    expect(resend.get('rescue-rule')).toBeNull();
  });

  it('says to try again when no layout fits, and the next tap sends the file to the new company', async () => {
    setUserLocals(offering(paying, null, BOTH));
    const fetchMock = stubServer([
      jsonAnswer(409, {
        code: 'choose_word_layout',
        card_count: 6,
        blank_count: 6,
        layouts: [],
        best: null,
        saved_layout: null,
        saved_missed: false,
      }),
      deckResponse(3),
    ]);
    const { container, rerenderForm } = renderForm();
    await submitFiles(container, ['notes.docx']);
    const offer = await screen.findByRole('button', { name: CLAUDE });
    switchToOpenAiOnAnotherDevice();
    fireEvent.click(offer);
    await screen.findByRole('alert');
    rerenderForm();

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Nothing was sent because your AI provider changed. Try again to send this file to OpenAI.'
    );
    expect(callsTo(fetchMock, '/api/upload/file')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: CLAUDE }));
    const resend = await nthUpload(fetchMock, 2);
    expect(resend.getAll('claude-ai-flashcards')).toEqual(['true']);
    expect(resend.getAll('ai-provider')).toEqual(['openai']);
  });
});
