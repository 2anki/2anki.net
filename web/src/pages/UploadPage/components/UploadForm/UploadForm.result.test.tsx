import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import formStyles from './UploadForm.module.css';
import { track } from '../../../../lib/analytics/track';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { clearPassToken } from '../../../../lib/anonymousPass';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

vi.mock('./helpers/sendUpload');

const { submitEmojiFeedback } = vi.hoisted(() => ({
  submitEmojiFeedback: vi.fn(),
}));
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
    submitEmojiFeedback,
  })),
}));

vi.mock('../../../../lib/reportClientError', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../lib/reportClientError')
  >()),
  reportClientError: vi.fn(),
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

vi.mock('./dropWaitPlan', () => ({
  dropWaitDelays: vi.fn(() => []),
}));

type Locals = ReturnType<typeof useUserLocals>['data'];

const signedInFree = {
  user: { id: 1, email: 'free@example.com' },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as Locals;

const subscriber = {
  user: { id: 2, email: 'sub@example.com' },
  locals: { owner: 2, patreon: false, subscriber: true },
  features: {},
} as unknown as Locals;

const passHolder = {
  user: { id: 3, email: 'pass@example.com' },
  locals: { owner: 3, patreon: false, subscriber: true, passKind: '24h' },
  features: {},
} as unknown as Locals;

const lifetime = {
  user: { id: 4, email: 'life@example.com', patreon: true },
  locals: { owner: 4, patreon: true, subscriber: false },
  features: {},
} as unknown as Locals;

const signedOut = {
  user: null,
  locals: {},
  features: {},
} as unknown as Locals;

type UsageReply =
  | { kind: 'used'; cards: number }
  | { kind: 'failed' }
  | { kind: 'pending' };

const used = (cards: number): UsageReply => ({ kind: 'used', cards });

let usageReply: UsageReply = used(0);

function answerUsage(): Promise<Response> {
  if (usageReply.kind === 'pending') return new Promise(() => {});
  if (usageReply.kind === 'failed') {
    return Promise.resolve(new Response('{}', { status: 500 }));
  }
  return Promise.resolve(
    new Response(
      JSON.stringify({
        cards_used: usageReply.cards,
        cards_limit: 100,
        unlimited: false,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  );
}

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
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/upload/file') {
      return new Promise((resolve) => answers.push(resolve));
    }
    if (url === '/api/users/usage') return answerUsage();
    return Promise.resolve(new Response(null, { status: 204 }));
  });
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

const callsTo = (fetchMock: ReturnType<typeof vi.fn>, url: string) =>
  fetchMock.mock.calls.filter(([called]) => called === url);

async function convert(extraHeaders: Record<string, string> = {}) {
  const server = holdUploads();
  const view = renderForm();
  await dropFile();
  await waitFor(() =>
    expect(callsTo(server.fetchMock, '/api/upload/file')).toHaveLength(1)
  );
  return {
    ...view,
    server,
    finish: () => server.answer(deckResponse(extraHeaders)),
  };
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

const deckDownloads = () =>
  vi.mocked(track).mock.calls.filter(([name]) => name === 'deck_downloaded');

function expectAboveMakeAnother(offer: HTMLElement) {
  const makeAnother = screen.getByRole('button', {
    name: 'Make another deck',
  });
  expect(
    offer.compareDocumentPosition(makeAnother) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
}

let anchorClick: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  globalThis.localStorage.clear();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
  vi.mocked(track).mockClear();
  usageReply = used(0);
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
  it('moves an activity track under the heading and says how long it usually takes', async () => {
    const { container } = await convert();

    const heading = screen.getByText('Making your deck');
    const activity = container.querySelector('[data-testid="activity-track"]');
    expect(activity).toHaveAttribute('aria-hidden', 'true');
    expect(
      heading.compareDocumentPosition(activity as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      screen.getByText(
        'Images, code blocks, cloze, and formatting carry over. Usually a few seconds.'
      )
    ).toBeInTheDocument();
  });

  it('claims no percent it cannot back while the deck is built', async () => {
    await convert();

    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('stops the activity track for people who ask for reduced motion', () => {
    const css = readFileSync(join(__dirname, 'UploadForm.module.css'), 'utf8');
    const reduced = css.slice(
      css.lastIndexOf('@media (prefers-reduced-motion: reduce)')
    );

    expect(css).toMatch(/\.activityFill \{[^}]*animation: activitySlide/);
    expect(reduced).toMatch(/\.activityFill \{[^}]*animation: none !important/);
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

  it.each([
    ['a signed-in free account', signedInFree],
    ['a subscriber', subscriber],
    ['a pass holder', passHolder],
  ])(
    'gives %s the Download deck button in place of the old fallback link',
    async (_who, locals) => {
      setLocals(locals);
      const { finish } = await convert();
      await finish();

      const button = await screen.findByRole('button', {
        name: 'Download deck',
      });
      expect(button).toHaveClass(formStyles.downloadButton);
      expect(
        screen.queryByRole('region', {
          name: 'Create a free account to save your decks',
        })
      ).toBeNull();
      fireEvent.click(button);
      expect(anchorClick).toHaveBeenCalledTimes(2);
    }
  );

  it('keeps the account offer the one filled action for a signed-out visitor, with Download deck as the secondary button', async () => {
    setLocals(signedOut);
    const { finish } = await convert();
    await finish();

    await screen.findByRole('region', {
      name: 'Create a free account to save your decks',
    });
    const button = screen.getByRole('button', { name: 'Download deck' });
    expect(button).toHaveClass(formStyles.secondaryButton);
    expect(button).not.toHaveClass(formStyles.downloadButton);
    fireEvent.click(button);
    expect(anchorClick).toHaveBeenCalledTimes(2);
  });

  it('offers one way to download again, not the button and a late fallback link', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { finish } = await convert();
      await finish();
      await screen.findByText('Your deck is ready');
      await act(async () => {
        vi.advanceTimersByTime(3500);
      });

      expect(
        screen
          .getAllByRole('button', { name: /Download/ })
          .map((b) => b.textContent)
      ).toEqual(['Download deck']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a deck with no cards to the empty-deck screen and its own download, never the ready screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { finish } = await convert({ 'X-Card-Count': '0' });
      await finish();
      await screen.findByText(/No cards found in/);
      await act(async () => {
        vi.advanceTimersByTime(3500);
      });

      expect(screen.queryByText('Your deck is ready')).toBeNull();
      expect(
        screen
          .getAllByRole('button', { name: /download/i })
          .map((button) => button.textContent)
      ).toEqual(['Download empty deck']);
      expect(anchorClick).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the multiple-choice cards and opens their preview from the ready screen', async () => {
    const { finish } = await convert({ 'X-MCQ-Count': '3' });
    await finish();

    const badge = await screen.findByRole('button', {
      name: '3 multiple choice',
    });
    expect(badge).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(badge);

    expect(badge).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Preview')).toBeInTheDocument();
  });

  it('lists the conversion warnings under the download', async () => {
    const { finish } = await convert({ 'X-Warning': 'Two pages were empty.' });
    await finish();

    const warning = await screen.findByText('Two pages were empty.');
    const download = screen.getByRole('button', { name: 'Download deck' });

    expect(
      warning.closest(`.${CSS.escape(formStyles.noticeList)}`)
    ).not.toBeNull();
    expect(
      download.compareDocumentPosition(warning) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('UploadForm rating the deck it just made', () => {
  it.each([
    ['signed-in free', signedInFree, 'free@example.com'],
    ['signed-out', signedOut, undefined],
    ['subscriber', subscriber, 'sub@example.com'],
    ['pass holder', passHolder, 'pass@example.com'],
    ['lifetime', lifetime, 'life@example.com'],
  ])(
    'sends the uploaded file format and a successful outcome, %s',
    async (_label, locals, email) => {
      setLocals(locals);
      submitEmojiFeedback.mockReset().mockResolvedValue(null);
      const { finish } = await convert();
      await finish();
      await screen.findByText('Your deck is ready');

      fireEvent.click(screen.getByRole('button', { name: 'Enraged' }));
      fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));

      await waitFor(() =>
        expect(submitEmojiFeedback).toHaveBeenCalledWith(
          1,
          '/upload',
          undefined,
          email,
          { fileFormat: 'pdf', outcome: 'success' }
        )
      );
    }
  );

  it('sends no file format for a sample deck made after a PDF upload', async () => {
    setLocals(signedOut);
    submitEmojiFeedback.mockReset().mockResolvedValue(null);
    const server = holdUploads();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} sample />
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
    await dropFile();
    await waitFor(() =>
      expect(callsTo(server.fetchMock, '/api/upload/file')).toHaveLength(1)
    );
    await server.answer(deckResponse());
    await screen.findByText('Your deck is ready');

    fireEvent.click(screen.getByRole('button', { name: 'Make another deck' }));
    server.fetchMock.mockImplementation((url: string) => {
      if (url === '/api/upload/sample') {
        return Promise.resolve(deckResponse() as unknown as Response);
      }
      if (url === '/api/users/usage') return answerUsage();
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Try a sample' })
    );
    await screen.findByText('Your deck is ready');

    fireEvent.click(screen.getByRole('button', { name: 'Enraged' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));

    await waitFor(() =>
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        '/upload',
        undefined,
        undefined,
        { fileFormat: null, outcome: 'success' }
      )
    );
  });

  it('sends no file format for a deck made from a Dropbox pick', async () => {
    setLocals(signedOut);
    submitEmojiFeedback.mockReset().mockResolvedValue(null);
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:1',
            name: 'pharm.pdf',
            bytes: 200,
            icon: 'page_white_acrobat',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/pharm.pdf',
            linkType: 'direct',
          },
        ]);
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/upload/dropbox') {
          return Promise.resolve(deckResponse() as unknown as Response);
        }
        if (url === '/api/users/usage') return answerUsage();
        return Promise.resolve(new Response(null, { status: 204 }));
      })
    );
    const { container } = renderForm();
    const chooser = Array.from(container.querySelectorAll('button')).find((b) =>
      /dropbox/i.test(b.textContent ?? '')
    );
    expect(chooser).toBeDefined();
    await act(async () => {
      chooser!.click();
    });
    await screen.findByText('Your deck is ready');

    fireEvent.click(screen.getByRole('button', { name: 'Enraged' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));

    await waitFor(() =>
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        '/upload',
        undefined,
        undefined,
        { fileFormat: null, outcome: 'success' }
      )
    );
    process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
    delete (window as unknown as { Dropbox?: unknown }).Dropbox;
  });
});

describe('UploadForm keeps every offer above Make another deck', () => {
  it('puts the monthly-limit partial offer above Make another deck', async () => {
    const { finish } = await convert({
      'X-Cards-Held-Back': '300',
      'X-Held-For-Plan': '1',
    });
    await finish();

    expectAboveMakeAnother(
      await screen.findByRole('region', {
        name: 'Cards held back by the monthly limit',
      })
    );
  });

  it('puts the account offer for a signed-out visitor above Make another deck', async () => {
    setLocals(signedOut);
    const { finish } = await convert();
    await finish();

    expectAboveMakeAnother(
      await screen.findByRole('region', {
        name: 'Create a free account to save your decks',
      })
    );
  });
});

describe('UploadForm free cards left after a deck', () => {
  it('tells a signed-in free account how many free cards are left, read after the deck', async () => {
    usageReply = used(10);
    const { finish } = await convert();
    usageReply = used(52);
    await finish();

    expect((await screen.findByTestId('free-cards-left')).textContent).toBe(
      '48 of 100 free cards left this month.'
    );
  });

  it('says none are left, not a negative count, once the deck went past the month', async () => {
    usageReply = used(90);
    const { finish } = await convert();
    usageReply = used(132);
    await finish();

    expect((await screen.findByTestId('free-cards-left')).textContent).toBe(
      '0 of 100 free cards left this month.'
    );
  });

  it('shows no count while the read after the deck is still out, rather than the one from before it', async () => {
    usageReply = used(10);
    const { finish } = await convert();
    usageReply = { kind: 'pending' };
    await finish();

    await screen.findByText('Your deck is ready');
    await settle();
    expect(screen.queryByTestId('free-cards-left')).toBeNull();
  });

  it('shows no count when the read after the deck fails, rather than a made-up 100 of 100', async () => {
    usageReply = used(10);
    const { finish } = await convert();
    usageReply = { kind: 'failed' };
    await finish();

    await screen.findByText('Your deck is ready');
    await settle();
    expect(screen.queryByTestId('free-cards-left')).toBeNull();
  });

  it('leaves the line out when the month ran out partway through the deck', async () => {
    usageReply = used(60);
    const { finish } = await convert({
      'X-Cards-Held-Back': '300',
      'X-Held-For-Plan': '1',
    });
    usageReply = used(100);
    await finish();

    await screen.findByText('This deck has 42 of 342 cards');
    await settle();
    expect(screen.queryByTestId('free-cards-left')).toBeNull();
  });

  it.each([
    ['a subscriber', subscriber],
    ['a pass holder', passHolder],
    ['a lifetime account', lifetime],
    ['a signed-out visitor', signedOut],
  ])('leaves the line out for %s', async (_who, locals) => {
    setLocals(locals);
    usageReply = used(42);
    const { finish } = await convert();
    await finish();

    await screen.findByText('Your deck is ready');
    await settle();
    expect(screen.queryByTestId('free-cards-left')).toBeNull();
  });
});
