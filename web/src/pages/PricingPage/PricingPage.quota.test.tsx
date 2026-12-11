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

type Locals = Record<string, unknown>;

interface Session {
  user: Record<string, unknown>;
  locals: Locals;
  entitlement: {
    passKind: string | null;
    passExpiresAt: string | null;
    planSource: string | null;
  };
  linked_email: string | null;
  features: { kiUI: boolean; ops: boolean; thinDeckAiOffer: boolean };
  autoSyncActive: boolean;
  freePrintAvailable: boolean | null;
  pending_email_change: null;
  claudeCardsByDefault: boolean;
}

const FEATURES = { kiUI: false, ops: false, thinDeckAiOffer: false };
const PASS_EXPIRES_AT = '2099-01-01T00:00:00.000Z';
const NO_PASS = {
  passExpiresAt: null,
  passKind: null,
  semesterRenewalOpen: false,
  semesterRenewalNeedsConfirmedEmail: false,
};
const NO_SUBSCRIPTION = {
  active: false,
  email: undefined,
  linked_email: undefined,
};

function signedOutUser() {
  return {
    email_verified: false,
    ankify_welcome_seen: false,
    signup_country: null,
    chat_consent_at: null,
    created_at: null,
    onboarded_at: null,
  };
}

function signedOutSession(locals: Locals = {}): Session {
  return {
    user: signedOutUser(),
    locals,
    entitlement: {
      passKind: (locals.passKind as string | undefined) ?? null,
      passExpiresAt: (locals.passExpiresAt as string | undefined) ?? null,
      planSource: null,
    },
    linked_email: null,
    features: FEATURES,
    autoSyncActive: false,
    freePrintAvailable: null,
    pending_email_change: null,
    claudeCardsByDefault: false,
  };
}

interface Account {
  id: number;
  patreon?: boolean;
  plan: Locals;
  entitlement: Session['entitlement'];
  autoSyncActive?: boolean;
}

function signedInSession({
  id,
  patreon = false,
  plan,
  entitlement,
  autoSyncActive = false,
}: Account): Session {
  const email = `user${id}@example.com`;
  return {
    user: {
      ...signedOutUser(),
      id,
      name: null,
      patreon,
      email,
      email_verified: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    locals: {
      owner: id,
      email,
      patreon,
      chat_consent_at: null,
      ...plan,
      subscriptionInfo: NO_SUBSCRIPTION,
    },
    entitlement,
    linked_email: null,
    features: FEATURES,
    autoSyncActive,
    freePrintAvailable: true,
    pending_email_change: null,
    claudeCardsByDefault: false,
  };
}

const freeAccount = signedInSession({
  id: 3,
  plan: { subscriber: false, ...NO_PASS, planSource: null },
  entitlement: { passKind: null, passExpiresAt: null, planSource: null },
});

const stripeSubscriber = (id: number, autoSyncActive: boolean) =>
  signedInSession({
    id,
    plan: { subscriber: true, planSource: 'stripe' },
    entitlement: {
      passKind: 'unlimited',
      passExpiresAt: null,
      planSource: 'stripe',
    },
    autoSyncActive,
  });

const passHolder = signedInSession({
  id: 5,
  plan: {
    subscriber: true,
    passExpiresAt: PASS_EXPIRES_AT,
    passKind: '7d',
    semesterRenewalOpen: false,
    semesterRenewalNeedsConfirmedEmail: false,
    planSource: null,
  },
  entitlement: {
    passKind: '7d',
    passExpiresAt: PASS_EXPIRES_AT,
    planSource: null,
  },
});

const lifetimeMember = signedInSession({
  id: 6,
  patreon: true,
  plan: { subscriber: false, ...NO_PASS, planSource: 'lifetime' },
  entitlement: { passKind: null, passExpiresAt: null, planSource: 'lifetime' },
  autoSyncActive: true,
});

const anonymousPassHolder = signedOutSession({
  subscriber: true,
  passKind: '24h',
  passExpiresAt: PASS_EXPIRES_AT,
  anonymousPassId: 'anon-pass-1',
});

const FREE_USAGE = { cards_used: 30, cards_limit: 100, unlimited: false };
const UNLIMITED_USAGE = { cards_used: 0, cards_limit: 100, unlimited: true };

function usageAnswer(session: Session | null, usage: unknown): Response {
  if (session?.user.id == null) {
    return json({ message: 'Authentication required' }, 401);
  }
  return json(usage);
}

function answerWith(session: Session | null, usage: unknown = FREE_USAGE) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/users/debug/locals') {
        return Promise.resolve(
          session == null ? json({ message: 'down' }, 500) : json(session)
        );
      }
      if (url === '/api/users/usage') {
        return Promise.resolve(usageAnswer(session, usage));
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
    answerWith(freeAccount);

    renderPricing(true);

    await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
    expect(paywallShownCalls()[0][1]).toEqual({
      surface: 'pricing_page',
      quota_remaining: 70,
      variant: 'minimal',
    });
  });

  it('asks for the card usage once for a signed-in visitor', async () => {
    answerWith(freeAccount);

    renderPricing(true);

    await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
    expect(usageRequests()).toBe(1);
  });

  it.each([
    ['a paying subscriber', stripeSubscriber(4, false)],
    ['a pass holder', passHolder],
    ['a lifetime member', lifetimeMember],
    ['an Auto Sync subscriber', stripeSubscriber(7, true)],
  ])(
    'asks for the card usage once for %s and sends the unlimited quota',
    async (_who, session) => {
      answerWith(session, UNLIMITED_USAGE);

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

  it.each([
    ['a signed-out visitor', signedOutSession()],
    ['an anonymous pass holder', anonymousPassHolder],
  ])(
    'makes no card usage request for %s and sends the free quota',
    async (_who, session) => {
      answerWith(session);

      renderPricing(false);

      await waitFor(() => expect(paywallShownCalls()).toHaveLength(1));
      expect(paywallShownCalls()[0][1]).toEqual({
        surface: 'pricing_page',
        quota_remaining: 100,
        variant: 'minimal',
      });
      expect(usageRequests()).toBe(0);
    }
  );

  it('leaves the quota out when the session read fails and the counts are unknown', async () => {
    answerWith(null);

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
