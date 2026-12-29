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
import { clearPassToken } from '../../../../lib/anonymousPass';
import {
  getPendingUploadStore,
  resetPendingUploadStoreForTests,
} from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import { HANDOFF_FILE_STATE_KEY } from '../../../../lib/deckUpload/deckUploadAnswer';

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

const signedInFree = {
  user: { id: 1, email: 'free@example.com' },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as ReturnType<typeof useUserLocals>['data'];

const deck = {
  redirected: false,
  status: 200,
  headers: new Headers({
    'Content-Type': 'application/octet-stream',
    'File-Name': encodeURIComponent('Cardiology week 3.apkg'),
    'X-Card-Count': '42',
  }),
  blob: () => Promise.resolve(new Blob(['deck'])),
};

let anchorClick: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetPendingUploadStoreForTests();
  resetLastDeckStoreForTests();
  globalThis.localStorage.clear();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:deck');
  anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  vi.mocked(useUserLocals).mockReturnValue({
    data: signedInFree,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url === '/api/upload/file'
        ? Promise.resolve(deck)
        : Promise.resolve(new Response(null, { status: 204 }))
    )
  );
  submitEmojiFeedback.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  anchorClick.mockRestore();
  clearPassToken();
  vi.unstubAllGlobals();
});

function renderForm(
  initialEntries?: Parameters<typeof MemoryRouter>[0]['initialEntries']
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <MemoryRouter initialEntries={initialEntries}>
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

async function rateTheDeck() {
  await screen.findByText('Your deck is ready');
  fireEvent.click(screen.getByRole('button', { name: 'Enraged' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
}

describe('UploadForm rating a deck from a file it did not pick itself', () => {
  it('sends the format of a file handed over from another page', async () => {
    const handedOver = new File([new Uint8Array(1024)], 'export.zip', {
      type: 'application/zip',
    });
    renderForm([
      { pathname: '/upload', state: { [HANDOFF_FILE_STATE_KEY]: handedOver } },
    ]);

    await rateTheDeck();

    await waitFor(() =>
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        '/upload',
        undefined,
        'free@example.com',
        { fileFormat: 'zip', outcome: 'success' }
      )
    );
  });

  it('sends the format of a saved upload resumed after a reload', async () => {
    const saved = new File([new Uint8Array(1024)], 'biochem.pdf', {
      type: 'application/pdf',
    });
    await getPendingUploadStore().save({
      files: [saved],
      filename: saved.name,
      sizeBytes: saved.size,
      submittedAt: Date.now(),
      recoveryToken: null,
      ownerId: 1,
      aiFlag: null,
    });
    renderForm();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    });
    await rateTheDeck();

    await waitFor(() =>
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        '/upload',
        undefined,
        'free@example.com',
        { fileFormat: 'pdf', outcome: 'success' }
      )
    );
  });
});
