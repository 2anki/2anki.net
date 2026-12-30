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
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

type Locals = ReturnType<typeof useUserLocals>['data'];

const signedOut = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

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

function signIn(data: Locals) {
  vi.mocked(useUserLocals).mockReturnValue({
    data,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi
      .fn()
      .mockResolvedValue({ data, status: 'success', isError: false }),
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

function deckResponse(cards: number) {
  return {
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'File-Name': encodeURIComponent('notes.apkg'),
      'X-Card-Count': String(cards),
    }),
    blob: () => Promise.resolve(new Blob(['apkg'])),
  };
}

const twoLayoutOffers = {
  code: 'choose_word_layout',
  card_count: 6,
  blank_count: 6,
  layouts: [
    {
      layout: 'next-line',
      cards: 3,
      filled: 3,
      sample: { front: 'Frontal bone', back: 'Forms the forehead' },
    },
    {
      layout: 'labels',
      cards: 3,
      filled: 3,
      sample: { front: 'Biceps brachii', back: 'Flexes the elbow' },
    },
  ],
  best: 'next-line',
  saved_layout: null,
  saved_missed: false,
};

const twoLayoutQuestion = jsonAnswer(409, twoLayoutOffers);

function stubServer(answers: unknown[]): Mock {
  const pending = [...answers];
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/upload/file') {
      const answer = pending.length > 1 ? pending.shift() : pending[0];
      return Promise.resolve(answer);
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const uploads = (fetchMock: Mock) =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file');

/**
 * Let every pending promise chain and timer turn run. All fetches are stubbed
 * to resolve in microtasks, so a few macrotask turns, each followed by a
 * microtask drain, is enough for an async resend to land; no wall-clock sleep.
 */
async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 5; turn++) {
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

async function nthUpload(fetchMock: Mock, n: number): Promise<FormData> {
  await waitFor(() =>
    expect(uploads(fetchMock).length).toBeGreaterThanOrEqual(n)
  );
  return uploads(fetchMock)[n - 1][1].body as FormData;
}

/**
 * jsdom does not run a browser's implicit form submission, so emulate the
 * HTML rule: an Enter keydown on a form field that nobody prevented
 * activates the form's default (first submit) button.
 */
function pressEnter(field: HTMLElement) {
  field.focus();
  const proceed = fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });
  if (!proceed) return;
  const form = (field as HTMLInputElement).form;
  const defaultButton = form?.querySelector<HTMLButtonElement>(
    'button[type="submit"], input[type="submit"]'
  );
  defaultButton?.click();
}

async function submitWordFile() {
  const { container } = render(
    <MemoryRouter>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const input = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: [new File(['x'], 'notes.docx')],
    configurable: true,
  });
  input.removeAttribute('required');
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  return container;
}

async function reachPicker() {
  const container = await submitWordFile();
  await screen.findByText("We couldn't tell the questions from the answers");
  return container;
}

function pressEnterOnButton(button: HTMLElement) {
  button.focus();
  fireEvent.keyDown(button, { key: 'Enter' });
  fireEvent.click(button);
}

const LABELS = 'Labels such as Question: and Answer:';
const NEXT_LINE = 'Each question, then its answer below it';

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  localStorage.clear();
  signIn(freeSignedIn);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Word layout picker: Enter on an option', () => {
  it('makes the deck once with the selected layout and does not resend the original upload', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachPicker();
    expect(uploads(fetchMock)).toHaveLength(1);

    const labels = screen.getByRole('radio', { name: LABELS });
    fireEvent.click(labels);
    expect(labels).toBeChecked();
    pressEnter(labels);
    await nthUpload(fetchMock, 2);
    await settle();

    const sent = uploads(fetchMock);
    expect(sent).toHaveLength(2);
    const resend = sent[1][1].body as FormData;
    expect(resend.get('rescue-rule')).toBe('labels');
    expect(resend.has('ask-word-layout')).toBe(false);
    expect(
      await screen.findByText(`Made using: ${LABELS}.`)
    ).toBeInTheDocument();
  });

  it('hands over to the working state once, with the chosen layout', async () => {
    const fetchMock = stubServer([twoLayoutQuestion]);
    const upload = fetchMock.getMockImplementation()!;
    let calls = 0;
    fetchMock.mockImplementation((url: string, init?: unknown) =>
      url === '/api/upload/file' && ++calls > 1
        ? new Promise(() => {})
        : upload(url, init)
    );
    await reachPicker();
    const labels = screen.getByRole('radio', { name: LABELS });
    fireEvent.click(labels);
    pressEnter(labels);
    await nthUpload(fetchMock, 2);
    await settle();
    expect(uploads(fetchMock)).toHaveLength(2);
    expect((uploads(fetchMock)[1][1].body as FormData).get('rescue-rule')).toBe(
      'labels'
    );
    // Same as the button: the picker hands over to the working state, it
    // does not reset to the first option and ask again.
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/couldn't tell the questions/)).toBeNull();
    expect(uploads(fetchMock)).toHaveLength(2);
  });

  it('uses the option chosen with the arrow keys', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachPicker();
    const first = screen.getByRole('radio', { name: NEXT_LINE });
    expect(first).toBeChecked();
    // A browser answers ArrowDown by moving focus and checking the next
    // radio, which arrives as a click on it.
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const labels = screen.getByRole('radio', { name: LABELS });
    fireEvent.click(labels);
    pressEnter(labels);
    await nthUpload(fetchMock, 2);
    await settle();
    expect(uploads(fetchMock)).toHaveLength(2);
    expect((uploads(fetchMock)[1][1].body as FormData).get('rescue-rule')).toBe(
      'labels'
    );
  });

  it('still makes the deck once when Make my deck is clicked', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachPicker();
    fireEvent.click(screen.getByRole('radio', { name: LABELS }));
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    await nthUpload(fetchMock, 2);
    await settle();
    expect(uploads(fetchMock)).toHaveLength(2);
    expect((uploads(fetchMock)[1][1].body as FormData).get('rescue-rule')).toBe(
      'labels'
    );
  });

  it('presses Enter on the Make my deck button without sending twice', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachPicker();
    fireEvent.click(screen.getByRole('radio', { name: LABELS }));
    const button = screen.getByRole('button', { name: 'Make my deck' });
    // A button handles Enter by itself: the browser turns keydown into a click.
    pressEnterOnButton(button);
    await nthUpload(fetchMock, 2);
    await settle();
    expect(uploads(fetchMock)).toHaveLength(2);
  });
});

const CLAUDE = 'Let Claude write the cards';
const REMEMBER = 'Remember this for my Word files';
const callsTo = (fetchMock: Mock, url: string) =>
  fetchMock.mock.calls.filter(([calledUrl]) => calledUrl === url);

describe('Word layout picker: Enter when signed out', () => {
  beforeEach(() => {
    signIn(signedOut);
  });

  it('offers neither Remember nor Claude, so Enter only ever makes an ordinary layout', async () => {
    const visitorQuestion = jsonAnswer(409, twoLayoutOffers);
    visitorQuestion.headers.set('X-Upload-Owner', 'none');
    const fetchMock = stubServer([
      visitorQuestion,
      deckResponse(3),
      deckResponse(3),
    ]);
    await submitWordFile();
    fireEvent.click(
      await screen.findByRole('button', { name: "Choose how it's written" })
    );
    await screen.findByText("We couldn't tell the questions from the answers");
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();

    const labels = screen.getByRole('radio', { name: LABELS });
    fireEvent.click(labels);
    pressEnter(labels);
    expect((await nthUpload(fetchMock, 3)).get('rescue-rule')).toBe('labels');
    await settle();
    expect(uploads(fetchMock)).toHaveLength(3);
  });
});

describe('Word layout picker: Enter when signed in', () => {
  beforeEach(() => {
    signIn(paying);
  });

  async function reachSignedInPicker() {
    const container = await reachPicker();
    expect(
      await screen.findByRole('radio', { name: CLAUDE })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: REMEMBER })
    ).toBeInTheDocument();
    return container;
  }

  async function expectNothingSpent(fetchMock: Mock) {
    await settle();
    expect(uploads(fetchMock)).toHaveLength(1);
    expect(callsTo(fetchMock, '/api/users/me/preferences')).toEqual([]);
    // Only the one upload and the page's own reads may have happened: no AI,
    // chat or credit-spending call (reading the credit balance is fine).
    const spending = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => /\/api\/(ai|chat)|credit/.test(url))
      .filter((url) => !url.includes('/api/ai/credits'));
    expect(spending).toEqual([]);
    // The picker is still asking: nothing handed over to a working state.
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  }

  it('makes the deck once on an ordinary selected radio, without Claude', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachSignedInPicker();
    const labels = screen.getByRole('radio', { name: LABELS });
    fireEvent.click(labels);
    pressEnter(labels);
    await nthUpload(fetchMock, 2);
    await settle();
    expect(uploads(fetchMock)).toHaveLength(2);
    const resend = uploads(fetchMock)[1][1].body as FormData;
    expect(resend.get('rescue-rule')).toBe('labels');
    expect(resend.has('claude-ai-flashcards')).toBe(false);
    expect(callsTo(fetchMock, '/api/users/me/preferences')).toEqual([]);
  });

  it('does not convert, save or spend on Enter in the Remember checkbox', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachSignedInPicker();
    const box = screen.getByRole('checkbox', { name: REMEMBER });
    pressEnter(box);
    fireEvent.click(box);
    pressEnter(box);
    expect(box).toBeChecked();
    await expectNothingSpent(fetchMock);
  });

  it('does not convert, save or spend on Enter in the selected Claude radio', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachSignedInPicker();
    const claude = screen.getByRole('radio', { name: CLAUDE });
    fireEvent.click(claude);
    expect(claude).toBeChecked();
    pressEnter(claude);
    await expectNothingSpent(fetchMock);
  });

  it('does nothing on an ordinary radio while Claude is the chosen option', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachSignedInPicker();
    fireEvent.click(screen.getByRole('radio', { name: CLAUDE }));
    pressEnter(screen.getByRole('radio', { name: LABELS }));
    expect(screen.getByRole('radio', { name: CLAUDE })).toBeChecked();
    await expectNothingSpent(fetchMock);
  });

  it('still sends Claude only through the explicit Make my deck button', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachSignedInPicker();
    fireEvent.click(screen.getByRole('radio', { name: CLAUDE }));
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    const resend = await nthUpload(fetchMock, 2);
    expect(resend.get('claude-ai-flashcards')).toBe('true');
    expect(uploads(fetchMock)).toHaveLength(2);
  });

  it('adds no second send when Enter is held down on an ordinary radio', async () => {
    const fetchMock = stubServer([twoLayoutQuestion, deckResponse(3)]);
    await reachSignedInPicker();
    const labels = screen.getByRole('radio', { name: LABELS });
    fireEvent.click(labels);
    labels.focus();
    fireEvent.keyDown(labels, { key: 'Enter', repeat: true });
    await settle();
    expect(uploads(fetchMock)).toHaveLength(1);
    pressEnter(labels);
    await nthUpload(fetchMock, 2);
    await settle();
    expect(uploads(fetchMock)).toHaveLength(2);
  });
});
