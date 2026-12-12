import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import UploadForm from './UploadForm';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import {
  eachVisitor,
  type PopulationSkips,
} from '../../../../test/visitorStates';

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

const PAID: PopulationSkips[keyof PopulationSkips] =
  'unreachable: a paying account has no monthly card limit, so the server never cuts its deck';

const SKIPS: PopulationSkips = {
  'signed-out':
    'unreachable: a signed-out upload over the cap gets the sign-up gate or the limit wall, never a cut deck',
  'free-over-limit':
    'unreachable: an account with no cards left this month gets the limit wall, not a cut deck',
  pro: PAID,
  pass: PAID,
  'ios-subscriber': PAID,
  'auto-sync': PAID,
  lifetime: PAID,
};

async function uploadACutDeck(query: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      redirected: false,
      status: 200,
      headers: new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="deck.apkg"',
        'X-Card-Count': '42',
        'X-Cards-Held-Back': '300',
      }),
      blob: () => Promise.resolve(new Blob(['fake'])),
    })
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { container } = render(
    <MemoryRouter initialEntries={[`/upload${query}`]}>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const fileInput = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(fileInput, 'files', {
    value: [new File(['x'], 'notes.html')],
    configurable: true,
  });
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await screen.findByRole('button', { name: 'Make another deck' });
}

describe('UploadForm deck cut at the monthly limit, per visitor', () => {
  beforeEach(() => {
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  eachVisitor(SKIPS)(
    'tells %s on %s the deck was cut short',
    async (_visitor, _arrival, query, state) => {
      vi.mocked(useUserLocals).mockReturnValue({
        data: state.userLocals,
        isLoading: false,
        error: null,
        isError: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useUserLocals>);
      vi.mocked(useCardUsage).mockReturnValue(state.cardUsage);

      await uploadACutDeck(query);

      expect(screen.getAllByText(/\b(?:300|342)\b/).length).toBeGreaterThan(0);
    }
  );
});
