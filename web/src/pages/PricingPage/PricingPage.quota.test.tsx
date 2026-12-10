import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import PricingPage from './PricingPage';
import { track } from '../../lib/analytics/track';
import { resetLastDeckMoveForTests } from '../../lib/backend/getUserLocals';
import { resetLastDeckStoreForTests } from '../../lib/upload/lastDeck';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    baseURL: '/api/',
    startPassCheckout: vi.fn(),
    startUnlimitedCheckout: vi.fn(),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
    claimRecoveryDeck: vi.fn().mockResolvedValue(404),
  }),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn().mockResolvedValue({ subscriptions: [] }),
}));

vi.mock('../../components/TopMessage/TopMessage', () => ({
  default: () => null,
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/hooks/usePricingOrderVariant', () => ({
  usePricingOrderVariant: () => 'minimal',
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const FREE_USAGE = { cards_used: 30, cards_limit: 100, unlimited: false };
const UNLIMITED_USAGE = { cards_used: 0, cards_limit: 100, unlimited: true };

function answerWith(session: () => Response, usage: unknown = FREE_USAGE) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/users/debug/locals') return Promise.resolve(session());
      if (url === '/api/users/usage') {
        return Promise.resolve(json(usage));
      }
      return Promise.resolve(json(null));
    })
  );
}

const usageRequests = () =>
  vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/users/usage')
    .length;

const paywallShownCalls = () =>
  vi.mocked(track).mock.calls.filter(([name]) => name === 'paywall_shown');

function renderPricing(isLoggedIn: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/pricing']}>
        <PricingPage isLoggedIn={isLoggedIn} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  resetLastDeckStoreForTests();
  resetLastDeckMoveForTests();
  vi.mocked(track).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PricingPage paywall_shown quota', () => {
  it('sends the real cards left for a signed-in visitor', async () => {
    answerWith(() =>
      json({
        locals: { owner: 3, patreon: false, subscriber: false },
        linked_email: '',
        user: { id: 3 },
      })
    );

    renderPricing(true);

    await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
    expect(paywallShownCalls()[0][1]).toEqual({
      surface: 'pricing_page',
      quota_remaining: 70,
      variant: 'minimal',
    });
  });

  it('asks for the card usage once for a signed-in visitor', async () => {
    answerWith(() =>
      json({
        locals: { owner: 3, patreon: false, subscriber: false },
        linked_email: '',
        user: { id: 3 },
      })
    );

    renderPricing(true);

    await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
    expect(usageRequests()).toBe(1);
  });

  it.each([
    [
      'a paying subscriber',
      {
        locals: { owner: 4, patreon: false, subscriber: true },
        user: { id: 4, patreon: false },
      },
    ],
    [
      'a pass holder',
      {
        locals: {
          owner: 5,
          patreon: false,
          subscriber: false,
          passKind: '7d',
          passExpiresAt: '2099-01-01T00:00:00.000Z',
        },
        user: { id: 5, patreon: false },
      },
    ],
    [
      'a lifetime member',
      {
        locals: { owner: 6, patreon: true, subscriber: false },
        user: { id: 6, patreon: true },
      },
    ],
    [
      'an Auto Sync subscriber',
      {
        locals: { owner: 7, patreon: false, subscriber: true },
        user: { id: 7, patreon: false },
        autoSyncActive: true,
      },
    ],
  ])(
    'asks for the card usage once for %s and sends the unlimited quota',
    async (_who, session) => {
      answerWith(() => json({ ...session, linked_email: '' }), UNLIMITED_USAGE);

      renderPricing(true);

      await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
      expect(usageRequests()).toBe(1);
      expect(paywallShownCalls()[0][1]).toEqual({
        surface: 'pricing_page',
        quota_remaining: 100,
        variant: 'minimal',
      });
    }
  );

  it('makes no card usage request for a signed-out visitor and sends the free quota', async () => {
    answerWith(() =>
      json({
        user: { email_verified: false, signup_country: null },
        locals: {},
        linked_email: null,
      })
    );

    renderPricing(false);

    await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
    expect(usageRequests()).toBe(0);
    expect(paywallShownCalls()[0][1]).toEqual({
      surface: 'pricing_page',
      quota_remaining: 100,
      variant: 'minimal',
    });
  });

  it('leaves the quota out when the session read fails and the counts are unknown', async () => {
    answerWith(() => json({ message: 'down' }, 500));

    renderPricing(false);

    await waitFor(() => expect(paywallShownCalls()).toHaveLength(1), {
      timeout: 6000,
    });
    expect(paywallShownCalls()[0][1]).toEqual({
      surface: 'pricing_page',
      variant: 'minimal',
    });
  }, 10000);
});
