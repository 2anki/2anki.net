import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import formStyles from './UploadForm.module.css';
import { track } from '../../../../lib/analytics/track';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { clearPassToken } from '../../../../lib/anonymousPass';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    getUploads: vi.fn().mockResolvedValue([]),
    getHeldDeck: vi.fn().mockResolvedValue(null),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../../../lib/reportClientError', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../lib/reportClientError')
  >()),
  reportClientError: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

vi.mock('./dropWaitPlan', () => ({
  dropWaitDelays: vi.fn(() => []),
}));

type Locals = ReturnType<typeof useUserLocals>['data'];

const signedInFree = {
  user: { id: 1 },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const subscriber = {
  user: { id: 2 },
  locals: { owner: 2, patreon: false, subscriber: true },
  features: {},
} as unknown as Locals;

const passHolder = {
  user: { id: 3 },
  locals: { owner: 3, patreon: false, subscriber: true, passKind: '24h' },
  features: {},
} as unknown as Locals;

const lifetime = {
  user: { id: 4, patreon: true },
  locals: { owner: 4, patreon: true, subscriber: false },
  features: {},
} as unknown as Locals;

const signedOut = {
  user: null,
  locals: {},
  features: {},
} as unknown as Locals;

const usage = (cardsUsed: number) => ({
  cards_used: cardsUsed,
  cards_limit: 100,
  unlimited: false,
  loading: false,
});

function setLocals(data: Locals) {
  vi.mocked(useUserLocals).mockReturnValue({
    data,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
}

function holdUploads() {
  const answers: Array<(response: unknown) => void> = [];
  const fetchMock = vi.fn((url: string) =>
    url === '/api/upload/file'
      ? new Promise((resolve) => answers.push(resolve))
      : Promise.resolve(new Response(null, { status: 204 }))
  );
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    answer: async (response: unknown) => {
      await act(async () => {
        answers[0](response);
      });
    },
  };
}

function deckResponse(extraHeaders: Record<string, string> = {}) {
  return {
    redirected: false,
    status: 200,
    headers: new Headers({
      'Content-Type': 'application/octet-stream',
      'File-Name': encodeURIComponent('Cardiology week 3.apkg'),
      'X-Card-Count': '42',
      ...extraHeaders,
    }),
    blob: () => Promise.resolve(new Blob(['deck'])),
  };
}

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const input = view.container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: null,
    writable: true,
    configurable: true,
  });
  input.removeAttribute('required');
  return view;
}

async function dropFile() {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  const file = new File([new Uint8Array(1024)], 'cardiology.pdf', {
    type: 'application/pdf',
  });
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files: [file] },
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });
}

async function convert(extraHeaders: Record<string, string> = {}) {
  const server = holdUploads();
  const view = renderForm();
  await dropFile();
  await waitFor(() =>
    expect(
      server.fetchMock.mock.calls.filter(([url]) => url === '/api/upload/file')
    ).toHaveLength(1)
  );
  return {
    ...view,
    server,
    finish: () => server.answer(deckResponse(extraHeaders)),
  };
}

const deckDownloads = () =>
  vi.mocked(track).mock.calls.filter(([name]) => name === 'deck_downloaded');

let anchorClick: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  globalThis.localStorage.clear();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
  vi.mocked(track).mockClear();
  vi.mocked(useCardUsage).mockReturnValue(null);
  anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  setLocals(signedInFree);
});

afterEach(() => {
  anchorClick.mockRestore();
  clearPassToken();
  vi.unstubAllGlobals();
});

describe('UploadForm while the deck is made', () => {
  it('says how long it usually takes and draws no progress bar it cannot back', async () => {
    const { container } = await convert();

    expect(screen.getByText('Making your deck')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Images, code blocks, cloze, and formatting carry over. Usually a few seconds.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(container.querySelector('[class*="progressTrack"]')).toBeNull();
  });
});

describe('UploadForm when the deck is ready', () => {
  it('names the deck without its file ending under the ready line', async () => {
    const { finish } = await convert();
    await finish();

    expect(await screen.findByText('Your deck is ready')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Cardiology week 3' })
    ).toBeInTheDocument();
  });

  it('still downloads the deck on its own and counts that download once', async () => {
    const { finish } = await convert();
    await finish();

    await screen.findByText('Your deck is ready');
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(deckDownloads()).toHaveLength(1);
  });

  it('downloads the same deck again from the Download deck button without counting a second download', async () => {
    const { finish } = await convert();
    await finish();

    const button = await screen.findByRole('button', {
      name: 'Download deck',
    });
    expect(button).toHaveClass(formStyles.downloadButton);
    fireEvent.click(button);

    expect(anchorClick).toHaveBeenCalledTimes(2);
    expect(deckDownloads()).toHaveLength(1);
  });

  it('lists the conversion warnings after Make another deck', async () => {
    const { finish } = await convert({ 'X-Warning': 'Two pages were empty.' });
    await finish();

    const warning = await screen.findByText('Two pages were empty.');
    const makeAnother = screen.getByRole('button', {
      name: 'Make another deck',
    });

    expect(
      warning.closest(`.${CSS.escape(formStyles.noticeList)}`)
    ).not.toBeNull();
    expect(
      makeAnother.compareDocumentPosition(warning) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('UploadForm free cards left after a deck', () => {
  it('tells a signed-in free account how many free cards are left this month', async () => {
    vi.mocked(useCardUsage).mockReturnValue(usage(58));
    const { finish } = await convert();
    await finish();

    expect((await screen.findByTestId('free-cards-left')).textContent).toBe(
      '42 of 100 free cards left this month.'
    );
  });

  it('says none are left, not a negative count, once the deck went past the month', async () => {
    let cardsUsed = 90;
    vi.mocked(useCardUsage).mockImplementation(() => usage(cardsUsed));
    const { finish } = await convert();
    cardsUsed = 132;
    await finish();

    expect((await screen.findByTestId('free-cards-left')).textContent).toBe(
      '0 of 100 free cards left this month.'
    );
  });

  it('waits for the usage read instead of showing a stale count', async () => {
    vi.mocked(useCardUsage).mockReturnValue({ ...usage(58), loading: true });
    const { finish } = await convert();
    await finish();

    await screen.findByText('Your deck is ready');
    expect(screen.queryByTestId('free-cards-left')).toBeNull();
  });

  it.each([
    ['a subscriber', subscriber],
    ['a pass holder', passHolder],
    ['a lifetime account', lifetime],
    ['a signed-out visitor', signedOut],
  ])('leaves the line out for %s', async (_who, locals) => {
    setLocals(locals);
    vi.mocked(useCardUsage).mockReturnValue(usage(58));
    const { finish } = await convert();
    await finish();

    await screen.findByText('Your deck is ready');
    expect(screen.queryByTestId('free-cards-left')).toBeNull();
  });
});
