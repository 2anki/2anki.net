import { render, screen, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import {
  getPendingUploadStore,
  resetPendingUploadStoreForTests,
} from '../../../../lib/upload/pendingUpload';
import {
  browserSessionForGuestRecord,
  resetLastDeckStoreForTests,
} from '../../../../lib/upload/lastDeck';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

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

const mockUseUserLocals = vi.mocked(useUserLocals);
const mockGet2ankiApi = vi.mocked(get2ankiApi);

const signedOut = {
  user: null,
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
} as unknown as ReturnType<typeof useUserLocals>['data'];

function renderUploadForm(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
    </MemoryRouter>
  );
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

describe('UploadForm guest upload from before uploads carried a session', () => {
  beforeEach(() => {
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem('claude-ai-flashcards', 'false');
    mockUseUserLocals.mockReturnValue({
      data: signedOut,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn().mockResolvedValue({
        data: signedOut,
        status: 'success',
        isError: false,
      }),
    });
  });

  afterEach(() => {
    mockUseUserLocals.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
      getUploads: vi.fn().mockResolvedValue([]),
    } as unknown as ReturnType<typeof get2ankiApi>);
    globalThis.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('offers nothing from a guest upload saved before uploads carried a browser session', async () => {
    expect(browserSessionForGuestRecord()).not.toBeNull();
    await getPendingUploadStore().save({
      files: [new File(['x'], 'lecture.pdf', { type: 'application/pdf' })],
      filename: 'lecture.pdf',
      sizeBytes: 1,
      submittedAt: Date.now(),
      recoveryToken: '5c1d7e2a-9b3f-4a6e-8d2c-7f1e3b9a4c60',
      ownerId: null,
      aiFlag: 'false',
    });
    const getAnonymousRecoveredDeck = vi
      .fn()
      .mockResolvedValue(new Blob(['apkg']));
    mockGet2ankiApi.mockReturnValue({
      startPassCheckout: vi.fn(),
      getUploads: vi.fn().mockResolvedValue([]),
      getHeldDeck: vi.fn().mockResolvedValue(null),
      getAnonymousRecoveredDeck,
    } as unknown as ReturnType<typeof get2ankiApi>);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    );

    renderUploadForm(<UploadForm setErrorMessage={vi.fn()} aiOn={false} />);

    await waitFor(async () =>
      expect(await getPendingUploadStore().load()).toBeNull()
    );
    await settle();
    expect(getAnonymousRecoveredDeck).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });
});
