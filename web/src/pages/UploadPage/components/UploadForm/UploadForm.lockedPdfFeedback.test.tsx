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

const signedInFree = {
  user: { id: 1, email: 'free@example.com' },
  locals: { owner: 1, patreon: false, subscriber: false },
  features: {},
} as unknown as ReturnType<typeof useUserLocals>['data'];

const needsPassword = {
  redirected: false,
  status: 400,
  headers: new Headers({ 'Content-Type': 'application/json' }),
  clone: () => ({
    json: () =>
      Promise.resolve({ error: 'needs_password', reason: 'missing_password' }),
  }),
};

const unlockedDeck = {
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
    vi.fn((url: string) => {
      if (url === '/api/upload/file') return Promise.resolve(needsPassword);
      if (url === '/api/upload/retry-with-credential') {
        return Promise.resolve(unlockedDeck);
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    })
  );
});

afterEach(() => {
  anchorClick.mockRestore();
  clearPassToken();
  vi.unstubAllGlobals();
});

async function dropLockedPdf() {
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

describe('UploadForm rating a deck made from a password-unlocked PDF', () => {
  it('sends no file format for a deck made from a password-unlocked PDF', async () => {
    submitEmojiFeedback.mockReset().mockResolvedValue(null);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: null,
      writable: true,
      configurable: true,
    });
    input.removeAttribute('required');
    await dropLockedPdf();

    fireEvent.change(await screen.findByLabelText('PDF password'), {
      target: { value: 'open-sesame' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    });
    await screen.findByText('Your deck is ready');

    fireEvent.click(screen.getByRole('button', { name: 'Enraged' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));

    await waitFor(() =>
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        '/upload',
        undefined,
        'free@example.com',
        { fileFormat: null, outcome: 'success' }
      )
    );
  });
});
