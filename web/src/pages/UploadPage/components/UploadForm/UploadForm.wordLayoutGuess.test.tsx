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
import { track } from '../../../../lib/analytics/track';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

type Locals = ReturnType<typeof useUserLocals>['data'];

const mockUseUserLocals = vi.mocked(useUserLocals);
const trackMock = vi.mocked(track);

const freeSignedIn = {
  user: { id: 8, email: 'free@example.com' },
  locals: { owner: 8, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const signedOut = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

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

function setAccountRead(state: 'pending' | 'failed') {
  mockUseUserLocals.mockReturnValue({
    data: undefined,
    isLoading: state === 'pending',
    error: state === 'failed' ? new Error('offline') : null,
    isError: state === 'failed',
    refetch: vi.fn().mockResolvedValue({ data: undefined, isError: true }),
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

const uploadsIn = (fetchMock: Mock) =>
  fetchMock.mock.calls.filter(
    ([calledUrl]) => calledUrl === '/api/upload/file'
  );

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      </QueryClientProvider>
    </MemoryRouter>
  );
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
const COULD_NOT_TELL = /couldn't tell/;
const SWITCH_TITLE = 'Choose how your document is written';
const SWITCH = "Choose how it's written";
const MADE_WITH_TERMS = 'Made using: Term and definition on one line.';
const SIGNED_IN_SINCE =
  "You're signed in now. Choose the file again to save it to your account.";

const liveRegion = (container: HTMLElement) =>
  container.querySelector('output[aria-live="polite"]');

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  localStorage.clear();
  trackMock.mockClear();
  setUserLocals(signedOut);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UploadForm: the layout a visitor without an account got first', () => {
  it('reopens the choice from the deck without saying it could not tell the questions from the answers', async () => {
    stubServer([visitorAnswer(glossaryOffers), deckResponse(4)]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);
    fireEvent.click(await screen.findByRole('button', { name: SWITCH }));

    expect(await screen.findByText(SWITCH_TITLE)).toHaveFocus();
    await waitFor(() =>
      expect(liveRegion(container)?.textContent).toBe(`${SWITCH_TITLE}.`)
    );
    expect(screen.queryByText(COULD_NOT_TELL)).toBeNull();
    expect(screen.queryByText(/nothing on the back/)).toBeNull();
    expect(
      screen.getByText(/is written and 2anki makes the deck again/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('radio', { name: 'Term and definition on one line' })
    ).toBeChecked();
  });

  it('shows the error, with no made-using line or switch, when the guessed resend fails, and a new upload starts clean', async () => {
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      jsonAnswer(500, { message: 'Something went wrong on our side.' }),
      deckResponse(3),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);

    await waitFor(() => expect(uploadsIn(fetchMock)).toHaveLength(2));
    await waitFor(() =>
      expect(liveRegion(container)?.textContent).toBe('Conversion failed.')
    );
    await settle();
    expect(screen.queryByText(MADE_WITH_TERMS)).toBeNull();
    expect(screen.queryByRole('button', { name: SWITCH })).toBeNull();
    expect(screen.queryByText(PICKER_TITLE)).toBeNull();
    expect(
      screen.getByText('Something went wrong on our side.')
    ).toBeInTheDocument();

    await submitFiles(container, ['other.pdf']);
    await waitFor(() => expect(uploadsIn(fetchMock)).toHaveLength(3));
    const fresh = uploadsIn(fetchMock)[2][1].body as FormData;
    expect(fresh.has('rescue-rule')).toBe(false);
    expect(fresh.has('kept-owner')).toBe(false);
    await settle();
    expect(screen.queryByText(MADE_WITH_TERMS)).toBeNull();
    expect(screen.queryByRole('button', { name: SWITCH })).toBeNull();
  });

  it('says the visitor signed in since the upload, without the picker or a third upload, when the guessed resend is refused as owner_changed', async () => {
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      jsonAnswer(409, {
        code: 'owner_changed',
        message:
          'You switched accounts since this file was sent, so nothing was converted. Choose the file again.',
        signed_in: true,
      }),
      deckResponse(4),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);

    const shown = await screen.findAllByText(SIGNED_IN_SINCE);
    expect(
      shown.filter((element) => element.closest('output') == null)
    ).toHaveLength(1);
    await settle();
    expect(screen.queryByText(PICKER_TITLE)).toBeNull();
    expect(screen.queryByText(SWITCH_TITLE)).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(MADE_WITH_TERMS)).toBeNull();
    expect(uploadsIn(fetchMock)).toHaveLength(2);
  });

  it.each(['pending', 'failed'] as const)(
    'asks, with one upload, while the account read is %s',
    async (state) => {
      setAccountRead(state);
      const fetchMock = stubServer([
        visitorAnswer(glossaryOffers),
        deckResponse(4),
      ]);
      const { container } = renderForm();
      await submitFiles(container, ['notes.docx']);

      expect(await screen.findByText(PICKER_TITLE)).toBeInTheDocument();
      await settle();
      expect(uploadsIn(fetchMock)).toHaveLength(1);
      expect(trackMock).not.toHaveBeenCalledWith(
        'word_layout_auto_picked',
        expect.anything()
      );
    }
  );

  it('does not guess for a page showing a free account when the server saw no session', async () => {
    setUserLocals(freeSignedIn);
    const fetchMock = stubServer([
      visitorAnswer(glossaryOffers),
      deckResponse(4),
    ]);
    const { container } = renderForm();
    await submitFiles(container, ['notes.docx']);

    const shown = await screen.findAllByText(SIGNED_IN_SINCE);
    expect(
      shown.filter((element) => element.closest('output') == null)
    ).toHaveLength(1);
    await settle();
    expect(uploadsIn(fetchMock)).toHaveLength(1);
    expect(trackMock).not.toHaveBeenCalledWith(
      'word_layout_auto_picked',
      expect.anything()
    );
    expect(screen.queryByText(MADE_WITH_TERMS)).toBeNull();
  });
});
