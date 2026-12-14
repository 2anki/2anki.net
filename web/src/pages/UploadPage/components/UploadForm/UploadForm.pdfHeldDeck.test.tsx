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
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { track } from '../../../../lib/analytics/track';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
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

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

vi.mock('./dropWaitPlan', () => ({
  dropWaitDelays: vi.fn(() => []),
}));

const visitorWithoutAccount = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
};

const heldResponse = () => ({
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
});

const pairsDeckResponse = () => ({
  redirected: false,
  status: 200,
  headers: new Headers({
    'Content-Type': 'application/octet-stream',
    'File-Name': encodeURIComponent('slides.apkg'),
    'X-Card-Count': '7',
    'X-Pdf-Fallback': 'pairs',
  }),
  blob: () => Promise.resolve(new Blob(['apkg'])),
});

const HELD_LIVE =
  'All 34 cards are ready. Create a free account to download them.';

function uploadBodies(fetchMock: ReturnType<typeof vi.fn>): FormData[] {
  return fetchMock.mock.calls
    .filter(([url]) => url === '/api/upload/file')
    .map(([, init]) => init.body as FormData);
}

async function uploadSlides() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { container } = render(
    <MemoryRouter initialEntries={['/upload']}>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const fileInput = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(fileInput, 'files', {
    value: [new File(['x'], 'slides.pdf', { type: 'application/pdf' })],
    configurable: true,
  });
  fileInput.removeAttribute('required');
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  return container;
}

function heldLiveText(container: HTMLElement) {
  return container.querySelector('output[aria-live="polite"]')?.textContent;
}

describe('UploadForm signed-out PDF deck held over the anonymous card cap', () => {
  beforeEach(() => {
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
    globalThis.localStorage.clear();
    vi.mocked(track).mockClear();
    vi.mocked(useUserLocals).mockReturnValue({
      data: visitorWithoutAccount,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
  });

  it('shows the sign-up gate for the two-pages-per-card deck, with no layout switch and one upload', async () => {
    const fetchMock = vi.fn().mockResolvedValue(heldResponse());
    vi.stubGlobal('fetch', fetchMock);

    const container = await uploadSlides();

    await waitFor(() => expect(heldLiveText(container)).toBe(HELD_LIVE));
    const bodies = uploadBodies(fetchMock);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].get('pdf-fallback')).toBe('pairs');
    expect(bodies[0].get('claude-ai-flashcards')).not.toBe('true');
    expect(
      screen.queryByRole('button', { name: 'Make one card per page instead' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Two pages per card' })
    ).toBeNull();
  });

  it('shows the sign-up gate when the switch to one card per page comes back held, after exactly one resend', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(pairsDeckResponse())
      .mockResolvedValueOnce(heldResponse());
    vi.stubGlobal('fetch', fetchMock);

    const container = await uploadSlides();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Make one card per page instead',
      })
    );

    await waitFor(() => expect(heldLiveText(container)).toBe(HELD_LIVE));
    const bodies = uploadBodies(fetchMock);
    expect(bodies).toHaveLength(2);
    expect(bodies[1].get('pdf-fallback')).toBe('single');
    expect(bodies[1].get('claude-ai-flashcards')).toBe('false');
    expect(track).toHaveBeenCalledWith('pdf_fallback_switched', {
      mode: 'single',
    });
    expect(
      screen.queryByRole('button', { name: 'Make two pages per card instead' })
    ).toBeNull();
  });
});
