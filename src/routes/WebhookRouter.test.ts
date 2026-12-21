import { vi, type Mock } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { InMemoryUserPassRepository } from '../data_layer/UserPassRepository';
import { InMemoryAnonymousPassRepository } from '../data_layer/AnonymousPassRepository';
import { InMemoryRefundedPaymentIntentsRepository } from '../data_layer/RefundedPaymentIntentsRepository';
import { InMemoryAiCreditGrantsRepository } from '../data_layer/AiCreditGrantsRepository';
import { emailHash } from '../lib/emailHash';
import { purchaseTransactionId } from '../lib/analytics/purchaseTransactionId';
import * as stripeIntegrationMock from '../lib/integrations/stripe';

process.env.THE_HASHING_SECRET = 'test-secret-for-jest';

const mockUpsert = vi.fn();
const inMemoryRefundedRepo = new InMemoryRefundedPaymentIntentsRepository();
const inMemoryRepo = new InMemoryUserPassRepository(
  inMemoryRefundedRepo.refunded
);

const mockAnonInsert = vi.fn();
const mockAnonFindById = vi.fn().mockResolvedValue(null);
const mockAnonClaim = vi.fn().mockResolvedValue(true);
const mockUpsertAbsolute = vi.fn();
const mockPassClaimTokenInsert = vi.fn().mockResolvedValue({ id: 1 });
const inMemoryAnonRepo = new InMemoryAnonymousPassRepository(
  inMemoryRefundedRepo.refunded
);

const {
  mockCustomersRetrieve,
  mockSessionsRetrieve,
  mockSessionsList,
  mockResolveAccountForStripePayer,
  mockUpdateStoreSubscription,
  mockResolveAccountForSubscription,
  mockDeactivateSubscriptionRow,
  mockLatestSubscriptionState,
} = vi.hoisted(() => ({
  mockCustomersRetrieve: vi.fn(),
  mockSessionsRetrieve: vi.fn(),
  mockSessionsList: vi.fn().mockResolvedValue({ data: [] }),
  mockResolveAccountForStripePayer: vi.fn().mockResolvedValue(null),
  mockUpdateStoreSubscription: vi
    .fn()
    .mockResolvedValue({ status: 'linked', resolvedUserId: 1 }),
  mockResolveAccountForSubscription: vi.fn().mockResolvedValue(null),
  mockDeactivateSubscriptionRow: vi.fn().mockResolvedValue(1),
  mockLatestSubscriptionState: vi.fn(
    async (subscription: unknown) => subscription
  ),
}));

vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    webhooks: {
      constructEvent: vi.fn((_body: Buffer, _sig: string) => mockWebhookEvent),
    },
    customers: { retrieve: mockCustomersRetrieve },
    checkout: {
      sessions: { retrieve: mockSessionsRetrieve, list: mockSessionsList },
    },
  }),
  getCustomerId: vi.fn().mockReturnValue('cus_abc'),
  extractProductId: vi.fn().mockReturnValue('prod_test'),
  normalizeEmail: (e: string | null) =>
    e == null ? null : e.toLowerCase().trim(),
  updateStoreSubscription: mockUpdateStoreSubscription,
  resolveAccountForSubscription: mockResolveAccountForSubscription,
  resolveAccountForStripePayer: mockResolveAccountForStripePayer,
  deactivateSubscriptionRow: mockDeactivateSubscriptionRow,
  latestSubscriptionState: mockLatestSubscriptionState,
}));

vi.mock('../data_layer', () => ({ getDatabase: vi.fn() }));

const mockDeactivateDeveloperSubscription = vi.fn().mockResolvedValue(0);
vi.mock('../data_layer/DeveloperSubscriptionsRepository', () => ({
  DeveloperSubscriptionsRepository: vi.fn().mockImplementation(function () {
    return {
      deactivateBySubscriptionId: mockDeactivateDeveloperSubscription,
    };
  }),
}));

const mockClaimSession = vi.fn().mockResolvedValue(true);
const mockIsMarketingOptedOut = vi.fn().mockResolvedValue(false);
const mockHasLifetimeOrActiveSubscription = vi.fn().mockResolvedValue(false);
const mockHasSendSince = vi.fn().mockResolvedValue(false);
const mockReleaseSession = vi.fn().mockResolvedValue(undefined);
vi.mock('../data_layer/AbandonedCheckoutRecoveryRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      claimSession: mockClaimSession,
      isMarketingOptedOut: mockIsMarketingOptedOut,
      hasLifetimeOrActiveSubscription: mockHasLifetimeOrActiveSubscription,
      hasSendSince: mockHasSendSince,
      releaseSession: mockReleaseSession,
    };
  }),
}));

const mockSendAbandonedCheckoutRecoveryEmail = vi
  .fn()
  .mockResolvedValue({ suppressed: false });
const mockSendAnonymousPassClaimEmail = vi.fn().mockResolvedValue(undefined);
vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn().mockReturnValue({
    sendAbandonedCheckoutRecoveryEmail: mockSendAbandonedCheckoutRecoveryEmail,
    sendConversionEmail: vi.fn(),
    sendConversionLinkEmail: vi.fn(),
    sendContactEmail: vi.fn(),
    sendSubscriptionCancelledEmail: vi.fn(),
    sendSubscriptionScheduledCancellationEmail: vi.fn(),
    sendMagicLinkEmail: vi.fn(),
    sendInactivityWarningEmail: vi.fn(),
    sendParserCanaryAlert: vi.fn(),
    sendNotionReconnectEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendPassClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendAnonymousPassClaimEmail: mockSendAnonymousPassClaimEmail,
    sendSubscriptionRecoveryEmail: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../data_layer/UserPassRepository', async () => {
  const { InMemoryUserPassRepository: Mem } = await vi.importActual<
    typeof import('../data_layer/UserPassRepository')
  >('../data_layer/UserPassRepository');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return {
        upsertWithExtension: mockUpsert,
        upsertWithAbsoluteExpiry: mockUpsertAbsolute,
        findByPaymentIntentId: (paymentIntentId: string) =>
          inMemoryRepo.findByPaymentIntentId(paymentIntentId),
        endByPaymentIntentId: (paymentIntentId: string, now: Date) =>
          inMemoryRepo.endByPaymentIntentId(paymentIntentId, now),
        findActive: (userId: number, now: Date) =>
          inMemoryRepo.findActive(userId, now),
      };
    }),
    InMemoryUserPassRepository: Mem,
  };
});

vi.mock('../data_layer/AnonymousPassRepository', async () => {
  const { InMemoryAnonymousPassRepository: AnonMem } = await vi.importActual<
    typeof import('../data_layer/AnonymousPassRepository')
  >('../data_layer/AnonymousPassRepository');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return {
        insert: mockAnonInsert,
        findById: mockAnonFindById,
        claim: mockAnonClaim,
        findByPaymentIntentId: (paymentIntentId: string) =>
          inMemoryAnonRepo.findByPaymentIntentId(paymentIntentId),
        endByPaymentIntentId: (paymentIntentId: string, now: Date) =>
          inMemoryAnonRepo.endByPaymentIntentId(paymentIntentId, now),
      };
    }),
    InMemoryAnonymousPassRepository: AnonMem,
  };
});

vi.mock('../data_layer/RefundedPaymentIntentsRepository', async () => {
  const actual = await vi.importActual<
    typeof import('../data_layer/RefundedPaymentIntentsRepository')
  >('../data_layer/RefundedPaymentIntentsRepository');
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return inMemoryRefundedRepo;
    }),
  };
});

vi.mock('../data_layer/PassClaimTokensRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { insert: mockPassClaimTokenInsert };
  }),
}));

const mockUpdatePatreonByEmail = vi.fn();
const mockGetByEmail = vi.fn().mockResolvedValue(null);
const mockGetById = vi.fn().mockResolvedValue(undefined);
vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      updatePatreonByEmail: mockUpdatePatreonByEmail,
      getByEmail: mockGetByEmail,
      getById: mockGetById,
    };
  }),
}));

const mockInsertPackGrant = vi.fn();
const inMemoryGrants = new InMemoryAiCreditGrantsRepository();
vi.mock('../data_layer/AiCreditGrantsRepository', async () => {
  const actual = await vi.importActual<
    typeof import('../data_layer/AiCreditGrantsRepository')
  >('../data_layer/AiCreditGrantsRepository');
  return {
    ...actual,
    AiCreditGrantsRepository: vi.fn().mockImplementation(function () {
      return {
        insertPackGrant: mockInsertPackGrant,
        findPackGrantByPaymentIntent: (paymentIntentId: string) =>
          inMemoryGrants.findPackGrantByPaymentIntent(paymentIntentId),
        findPackGrantBySessionId: (sessionId: string) =>
          inMemoryGrants.findPackGrantBySessionId(sessionId),
        linkPaymentIntent: (grantId: number, paymentIntentId: string) =>
          inMemoryGrants.linkPaymentIntent(grantId, paymentIntentId),
        applyPackRefund: (
          update: Parameters<typeof inMemoryGrants.applyPackRefund>[0]
        ) => inMemoryGrants.applyPackRefund(update),
      };
    }),
  };
});

const packSpendUsd = { value: 0 };
vi.mock('../data_layer/createPackRefundStore', () => {
  const active = (now: Date) =>
    inMemoryGrants.grants
      .map((grant, index) => ({ grant, id: index + 1 }))
      .filter(({ grant }) => grant.expiresAt.getTime() > now.getTime());
  const sum = async (_userId: number, now: Date) =>
    active(now).reduce((total, { grant }) => total + grant.amountCredits, 0);
  const left = async (_userId: number, now: Date) =>
    active(now).map(({ grant, id }) => ({
      id,
      expiresAt: grant.expiresAt,
      creditsLeft: grant.amountCredits,
    }));
  const readers = {
    getPlanInputs: async () => ({
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: sum,
    sumActivePurchasedCredits: sum,
    activeGrantsLeft: left,
    activePurchasedGrantsLeft: left,
    activeGrantWindow: async (_userId: number, now: Date) =>
      active(now).length === 0
        ? null
        : {
            windowStart: new Date(now.getTime() - 24 * 60 * 60 * 1000),
            windowEnd: new Date(now.getTime() + 89 * 24 * 60 * 60 * 1000),
          },
    userCostSince: async () => packSpendUsd.value,
    userCostSplitSince: async () => ({
      costUsd: packSpendUsd.value,
      boughtCredits: 0,
    }),
  };
  return {
    createPackRefundStore: () => ({
      grants: inMemoryGrants,
      withAccountLock: <T>(
        _userId: number,
        run: (scope: {
          grants: typeof inMemoryGrants;
          readers: typeof readers;
          limitStatementsTo: (ms: number) => Promise<void>;
        }) => Promise<T>
      ) =>
        run({
          grants: inMemoryGrants,
          readers,
          limitStatementsTo: async () => undefined,
        }),
    }),
  };
});

vi.mock('../lib/misc/hashToken', () => ({
  __esModule: true,
  default: (s: string) => `hashed:${s}`,
}));

vi.mock('../services/GA4Service', () => ({
  sendPurchaseEvent: vi.fn().mockResolvedValue(undefined),
}));

const mockSinkRecord = vi.fn();
vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: mockSinkRecord }),
}));

const mockTrack = vi.fn();
vi.mock('../services/events/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

const mockRecordError = vi.fn().mockResolvedValue(undefined);
vi.mock('../data_layer/UserVisibleErrorsRepository', () => ({
  UserVisibleErrorsRepository: vi.fn().mockImplementation(function () {
    return {
      record: vi.fn().mockResolvedValue(undefined),
      countBySurfaceAndCode: vi.fn().mockResolvedValue([]),
    };
  }),
}));
vi.mock('../usecases/observability/RecordUserVisibleErrorUseCase', () => ({
  RecordUserVisibleErrorUseCase: vi.fn().mockImplementation(function () {
    return {
      execute: mockRecordError,
    };
  }),
}));

let mockWebhookEvent: {
  type: string;
  data: {
    object: Record<string, unknown>;
    previous_attributes?: Record<string, unknown>;
  };
};

async function buildServer() {
  const { default: WebhooksRouter } = await import('./WebhookRouter');
  const app = express();
  app.use(WebhooksRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

function makePassSessionEvent(overrides: Record<string, unknown> = {}) {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test',
        amount_total: 400,
        currency: 'usd',
        customer: null,
        payment_intent: 'pi_test_123',
        metadata: { user_id: '42', pass_kind: '24h' },
        ...overrides,
      },
    },
  };
}

describe('WebhookRouter — pass grant', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('grants 24h pass on checkout.session.completed with pass_kind=24h', async () => {
    mockWebhookEvent = makePassSessionEvent();
    mockUpsert.mockResolvedValue({
      id: 1,
      user_id: 42,
      kind: '24h',
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      stripe_payment_intent_id: 'pi_test_123',
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      42,
      '24h',
      24 * 60 * 60 * 1000,
      'pi_test_123',
      expect.any(Date)
    );
  });

  it('grants an ordinary Semester Pass for a leftover Day Pass credit session', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_credit',
      amount_total: 2300,
      metadata: {
        user_id: '42',
        pass_kind: '120d',
        surface: 'day_pass_credit',
        day_pass_credit: '1',
      },
    });
    mockUpsert.mockResolvedValue({
      id: 2,
      user_id: 42,
      kind: '120d',
      expires_at: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000),
      stripe_payment_intent_id: 'pi_test_123',
    });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      42,
      '120d',
      120 * 24 * 60 * 60 * 1000,
      'pi_test_123',
      expect.any(Date)
    );
    expect(info).toHaveBeenCalledWith('pass.granted', expect.anything());
    expect(info).not.toHaveBeenCalledWith(
      'pass.day_pass_credit.redeemed',
      expect.anything()
    );
  });

  it.each([
    ['granted consent', { anon_id_consent: 'granted' }, 'anon-signed-in'],
    ['gave no consent', {}, null],
  ])(
    'grants a signed-in pass whose buyer %s, keeping the user and the anon id only under consent on checkout_completed',
    async (_label, consentMeta, expectedAnonymousId) => {
      mockWebhookEvent = makePassSessionEvent({
        metadata: {
          user_id: '42',
          pass_kind: '24h',
          anon_id: 'anon-signed-in',
          ...consentMeta,
        },
      });
      mockUpsert.mockResolvedValue({
        id: 1,
        user_id: 42,
        kind: '24h',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        stripe_payment_intent_id: 'pi_test_123',
      });

      const res = await postWebhook();
      expect(res.status).toBe(200);
      expect(mockUpsert).toHaveBeenCalledWith(
        42,
        '24h',
        24 * 60 * 60 * 1000,
        'pi_test_123',
        expect.any(Date)
      );
      expect(mockTrack).toHaveBeenCalledWith(
        'checkout_completed',
        expect.objectContaining({
          userId: 42,
          anonymousId: expectedAnonymousId,
        })
      );
    }
  );

  it('grants 7d pass on checkout.session.completed with pass_kind=7d', async () => {
    mockWebhookEvent = makePassSessionEvent({
      metadata: { user_id: '7', pass_kind: '7d' },
      payment_intent: 'pi_7d',
    });
    mockUpsert.mockResolvedValue({
      id: 2,
      user_id: 7,
      kind: '7d',
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      stripe_payment_intent_id: 'pi_7d',
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      7,
      '7d',
      7 * 24 * 60 * 60 * 1000,
      'pi_7d',
      expect.any(Date)
    );
  });

  it('grants 120d Semester Pass on checkout.session.completed with pass_kind=120d', async () => {
    mockWebhookEvent = makePassSessionEvent({
      metadata: { user_id: '99', pass_kind: '120d' },
      payment_intent: 'pi_120d',
    });
    mockUpsert.mockResolvedValue({
      id: 3,
      user_id: 99,
      kind: '120d',
      expires_at: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000),
      stripe_payment_intent_id: 'pi_120d',
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      99,
      '120d',
      120 * 24 * 60 * 60 * 1000,
      'pi_120d',
      expect.any(Date)
    );
  });

  it('returns 200 without calling upsert when user_id metadata is missing', async () => {
    mockWebhookEvent = makePassSessionEvent({ metadata: { pass_kind: '24h' } });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'pass.webhook.missing_metadata',
      expect.anything()
    );
    warnSpy.mockRestore();
  });

  it('returns 200 without calling upsert when user_id is not a valid integer', async () => {
    mockWebhookEvent = makePassSessionEvent({
      metadata: { user_id: 'not-a-number', pass_kind: '24h' },
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('logs pass.granted with hashed payment intent (not raw)', async () => {
    mockWebhookEvent = makePassSessionEvent();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    mockUpsert.mockResolvedValue({
      id: 1,
      user_id: 42,
      kind: '24h',
      expires_at: expiresAt,
      stripe_payment_intent_id: 'pi_test_123',
    });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    await postWebhook();
    const passGrantedCall = infoSpy.mock.calls.find(
      ([msg]) => msg === 'pass.granted'
    );
    expect(passGrantedCall).toBeDefined();
    const logData = passGrantedCall?.[1] as Record<string, unknown>;
    expect(logData.payment_intent_id_hash).toBe('hashed:pi_test_123');
    expect(logData).not.toHaveProperty('pi_test_123');
    infoSpy.mockRestore();
  });

  it('does not call upsert for non-pass checkout sessions', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_lifetime',
          amount_total: 9600,
          currency: 'usd',
          customer: 'cus_abc',
          payment_intent: null,
          metadata: { user_id: '1' },
        },
      },
    };

    mockSessionsRetrieve.mockResolvedValueOnce({
      id: 'cs_lifetime',
      line_items: { data: [] },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({ userId: 1, anonymousId: null })
    );
  });

  it('persists anonymous pass on checkout.session.completed with pass_anonymous=1', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_anon_test',
          amount_total: 400,
          currency: 'usd',
          customer: null,
          payment_intent: 'pi_anon_456',
          customer_details: { email: 'Buyer@Example.com' },
          metadata: { pass_kind: '24h', pass_anonymous: '1' },
        },
      },
    };
    mockAnonInsert.mockResolvedValue({
      pass: {
        id: 1,
        stripe_session_id: 'cs_anon_test',
        kind: '24h',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        payment_intent_id: 'pi_anon_456',
      },
      inserted: true,
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockAnonInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        stripeSessionId: 'cs_anon_test',
        kind: '24h',
        paymentIntentId: 'pi_anon_456',
        buyerEmailHash: emailHash('buyer@example.com'),
      })
    );
    const insertedExpiry = (
      mockAnonInsert.mock.calls[0][0] as {
        expiresAt: Date;
      }
    ).expiresAt;
    const daysOut =
      (insertedExpiry.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(daysOut).toBeGreaterThan(29);
    expect(daysOut).toBeLessThanOrEqual(30);
  });

  it('emails a claim link to the buyer when a newly granted anonymous pass has an email', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_anon_email',
          amount_total: 400,
          currency: 'usd',
          customer: null,
          payment_intent: 'pi_anon_email',
          customer_details: { email: 'buyer@example.com' },
          metadata: { pass_kind: '7d', pass_anonymous: '1' },
        },
      },
    };
    mockAnonInsert.mockResolvedValue({
      pass: {
        id: 55,
        stripe_session_id: 'cs_anon_email',
        kind: '7d',
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        payment_intent_id: 'pi_anon_email',
      },
      inserted: true,
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockPassClaimTokenInsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: null, anonymous_pass_id: 55 })
    );
    expect(mockSendAnonymousPassClaimEmail).toHaveBeenCalledWith(
      'buyer@example.com',
      expect.stringContaining('/account/claim?token='),
      'Week Pass'
    );
  });

  it('does not re-send the claim email when the anonymous pass already existed', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_anon_retry',
          amount_total: 400,
          currency: 'usd',
          customer: null,
          payment_intent: 'pi_anon_retry',
          customer_details: { email: 'buyer@example.com' },
          metadata: { pass_kind: '24h', pass_anonymous: '1' },
        },
      },
    };
    mockAnonInsert.mockResolvedValue({
      pass: {
        id: 55,
        stripe_session_id: 'cs_anon_retry',
        kind: '24h',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        payment_intent_id: 'pi_anon_retry',
      },
      inserted: false,
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockSendAnonymousPassClaimEmail).not.toHaveBeenCalled();
    expect(mockPassClaimTokenInsert).not.toHaveBeenCalled();
  });

  it('sends one claim email when Stripe delivers the same checkout twice at once', async () => {
    inMemoryAnonRepo.clear();
    mockAnonInsert.mockImplementation(
      (params: Parameters<typeof inMemoryAnonRepo.insert>[0]) =>
        inMemoryAnonRepo.insert(params)
    );
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_anon_twice',
          amount_total: 400,
          currency: 'usd',
          customer: null,
          payment_intent: 'pi_anon_twice',
          customer_details: { email: 'buyer@example.com' },
          metadata: { pass_kind: '24h', pass_anonymous: '1' },
        },
      },
    };

    const responses = await Promise.all([postWebhook(), postWebhook()]);

    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(mockAnonInsert).toHaveBeenCalledTimes(2);
    expect(mockSendAnonymousPassClaimEmail).toHaveBeenCalledTimes(1);
    expect(mockPassClaimTokenInsert).toHaveBeenCalledTimes(1);
    mockAnonInsert.mockReset();
  });

  it('returns 200 and skips anonymous insert when payment_intent is missing', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_anon_nopi',
          amount_total: 400,
          currency: 'usd',
          customer: null,
          payment_intent: null,
          metadata: { pass_kind: '24h', pass_anonymous: '1' },
        },
      },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockAnonInsert).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  describe('signed-out pass auto-link by checkout email', () => {
    function makeAnonPassWithAccountEmail(accountEmail: string | undefined) {
      const customFields =
        accountEmail === undefined
          ? []
          : [
              {
                key: 'account_email',
                type: 'text',
                text: { value: accountEmail },
              },
            ];
      return {
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_anon_link',
            amount_total: 400,
            currency: 'usd',
            customer: null,
            payment_intent: 'pi_anon_link',
            customer_details: { email: 'buyer@example.com' },
            metadata: { pass_kind: '24h', pass_anonymous: '1' },
            custom_fields: customFields,
          },
        },
      };
    }

    const grantedAnonPass = {
      id: 77,
      stripe_session_id: 'cs_anon_link',
      kind: '24h' as const,
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      payment_intent_id: 'pi_anon_link',
      claimed_by_user_id: null,
      buyer_email_hash: null,
    };

    it('links the pass to a matching account and skips the claim email', async () => {
      mockWebhookEvent = makeAnonPassWithAccountEmail('  Owner@Example.com  ');
      mockAnonInsert.mockResolvedValue({
        pass: grantedAnonPass,
        inserted: true,
      });
      mockAnonFindById.mockResolvedValue(grantedAnonPass);
      mockGetByEmail.mockResolvedValue({ id: 501 });
      mockAnonClaim.mockResolvedValue(true);
      mockUpsertAbsolute.mockResolvedValue({
        id: 9,
        user_id: 501,
        kind: '24h',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        stripe_payment_intent_id: 'pi_anon_link',
      });

      const res = await postWebhook();
      expect(res.status).toBe(200);
      expect(mockGetByEmail).toHaveBeenCalledWith('Owner@Example.com');
      expect(mockAnonClaim).toHaveBeenCalledWith(77, 501);
      expect(mockUpsertAbsolute).toHaveBeenCalledWith(
        501,
        '24h',
        expect.any(Date),
        'pi_anon_link'
      );
      expect(mockSendAnonymousPassClaimEmail).not.toHaveBeenCalled();
      expect(mockPassClaimTokenInsert).not.toHaveBeenCalled();
      expect(mockTrack).toHaveBeenCalledWith('pass_account_email_autolinked', {
        userId: 501,
        props: { kind: '24h' },
      });
    });

    it('falls back to the claim email when the account email matches no user', async () => {
      mockWebhookEvent = makeAnonPassWithAccountEmail('nobody@example.com');
      mockAnonInsert.mockResolvedValue({
        pass: grantedAnonPass,
        inserted: true,
      });
      mockAnonFindById.mockResolvedValue(grantedAnonPass);
      mockGetByEmail.mockResolvedValue(null);

      const res = await postWebhook();
      expect(res.status).toBe(200);
      expect(mockUpsertAbsolute).not.toHaveBeenCalled();
      expect(mockAnonClaim).not.toHaveBeenCalled();
      expect(mockTrack).not.toHaveBeenCalledWith(
        'pass_account_email_autolinked',
        expect.anything()
      );
      expect(mockSendAnonymousPassClaimEmail).toHaveBeenCalledWith(
        'buyer@example.com',
        expect.stringContaining('/account/claim?token='),
        'Day Pass'
      );
    });

    it('ignores a blank account email and keeps the existing claim flow', async () => {
      mockWebhookEvent = makeAnonPassWithAccountEmail('   ');
      mockAnonInsert.mockResolvedValue({
        pass: grantedAnonPass,
        inserted: true,
      });

      const res = await postWebhook();
      expect(res.status).toBe(200);
      expect(mockGetByEmail).not.toHaveBeenCalled();
      expect(mockUpsertAbsolute).not.toHaveBeenCalled();
      expect(mockSendAnonymousPassClaimEmail).toHaveBeenCalled();
    });

    it('links exactly once when the webhook is delivered twice', async () => {
      mockWebhookEvent = makeAnonPassWithAccountEmail('owner@example.com');
      mockAnonInsert
        .mockResolvedValueOnce({ pass: grantedAnonPass, inserted: true })
        .mockResolvedValueOnce({ pass: grantedAnonPass, inserted: false });
      mockAnonFindById.mockResolvedValue(grantedAnonPass);
      mockGetByEmail.mockResolvedValue({ id: 501 });
      mockAnonClaim.mockResolvedValue(true);
      mockUpsertAbsolute.mockResolvedValue({
        id: 9,
        user_id: 501,
        kind: '24h',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        stripe_payment_intent_id: 'pi_anon_link',
      });

      await postWebhook();
      await postWebhook();

      expect(mockUpsertAbsolute).toHaveBeenCalledTimes(1);
      expect(
        mockTrack.mock.calls.filter(
          ([name]) => name === 'pass_account_email_autolinked'
        )
      ).toHaveLength(1);
      expect(mockSendAnonymousPassClaimEmail).not.toHaveBeenCalled();
    });
  });
});

describe('WebhookRouter — checkout_completed funnel join', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('emits checkout_completed with anonymousId from session metadata', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_join',
          mode: 'subscription',
          metadata: {
            user_id: '42',
            anon_id: 'anon-uuid-123',
            anon_id_consent: 'granted',
          },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({ userId: 42, anonymousId: 'anon-uuid-123' })
    );
  });

  it.each([
    ['granted consent', { anon_id_consent: 'granted' }, 'anon-uuid-456'],
    ['gave no consent', {}, null],
  ])(
    'records an anonymous pass whose buyer %s, with the anonymous id on checkout_completed only under consent',
    async (_label, consentMeta, expectedAnonymousId) => {
      mockWebhookEvent = {
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_anon_join',
            mode: 'payment',
            payment_intent: 'pi_anon_join',
            metadata: {
              pass_kind: '24h',
              pass_anonymous: '1',
              anon_id: 'anon-uuid-456',
              ...consentMeta,
            },
          },
        },
      };
      mockAnonInsert.mockResolvedValue({
        pass: {
          id: 1,
          stripe_session_id: 'cs_anon_join',
          kind: '24h',
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
          payment_intent_id: 'pi_anon_join',
        },
        inserted: true,
      });

      const res = await postWebhook();
      expect(res.status).toBe(200);
      expect(mockAnonInsert).toHaveBeenCalledWith(
        expect.objectContaining({ stripeSessionId: 'cs_anon_join' })
      );
      expect(mockTrack).toHaveBeenCalledWith(
        'checkout_completed',
        expect.objectContaining({
          userId: null,
          anonymousId: expectedAnonymousId,
        })
      );
    }
  );

  it('keeps the user but not the anon id on checkout_completed for a subscription session created before the consent marker existed', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_pre_marker',
          mode: 'subscription',
          metadata: { user_id: '42', anon_id: 'anon-uuid-123' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({ userId: 42, anonymousId: null })
    );
  });

  it('marks checkout_completed as recovered when the session was recovered', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_recovered',
          mode: 'subscription',
          recovered_from: 'cs_expired_original',
          metadata: { user_id: '42' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({
        props: expect.objectContaining({ recovered: true }),
      })
    );
  });

  it('omits the recovered prop for a non-recovered session', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_not_recovered',
          mode: 'subscription',
          recovered_from: null,
          metadata: { user_id: '42' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const [, options] = mockTrack.mock.calls.find(
      (c) => c[0] === 'checkout_completed'
    ) as [string, { props: Record<string, unknown> }];
    expect(options.props).not.toHaveProperty('recovered');
  });

  it('emits checkout_completed even when no pricing_variant is set', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_no_variant',
          mode: 'subscription',
          metadata: { user_id: '7' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({ userId: 7, anonymousId: null })
    );
  });

  it('emits checkout_completed with anonymousId null when no anon_id metadata', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_no_anon',
          mode: 'subscription',
          metadata: { user_id: '9', pricing_variant: 'minimal' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({
        userId: 9,
        anonymousId: null,
        props: expect.objectContaining({ variant: 'minimal' }),
      })
    );
  });

  it('carries the connector limit kind and arm from session metadata onto checkout_completed', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_connector_labels',
          mode: 'payment',
          metadata: {
            user_id: '12',
            pass_kind: '24h',
            pricing_variant: 'mcp-day-first',
            connector_kind: 'held',
            connector_arm: 'b',
          },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({
        userId: 12,
        props: expect.objectContaining({
          variant: 'mcp-day-first',
          limit_kind: 'held',
          arm: 'b',
        }),
      })
    );
  });

  it.each([
    [
      'a pass session with made-up connector labels',
      'payment',
      { pass_kind: '24h', connector_kind: 'evil', connector_arm: 'z' },
    ],
    [
      'a pass session with no connector labels',
      'payment',
      { pass_kind: '24h' },
    ],
    ['a subscription session with no connector labels', 'subscription', {}],
  ])('records no limit kind or arm for %s', async (_label, mode, metadata) => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_no_connector_labels',
          mode,
          metadata: { user_id: '12', ...metadata },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const completed = mockTrack.mock.calls.find(
      ([name]) => name === 'checkout_completed'
    );
    expect(completed?.[1]).toMatchObject({ userId: 12 });
    expect(completed?.[1].props).not.toHaveProperty('limit_kind');
    expect(completed?.[1].props).not.toHaveProperty('arm');
  });

  it('carries the connector pricing variant from session metadata onto checkout_completed', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_connector',
          mode: 'payment',
          metadata: {
            user_id: '12',
            pass_kind: '24h',
            pricing_variant: 'mcp-day-first',
            surface: 'pricing_page',
          },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({
        userId: 12,
        props: expect.objectContaining({
          plan: '24h',
          variant: 'mcp-day-first',
          surface: 'pricing_page',
        }),
      })
    );
  });

  it('emits checkout_completed with surface when session metadata carries it', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_surface',
          mode: 'subscription',
          metadata: { user_id: '11', surface: 'pricing_page' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({
        userId: 11,
        props: expect.objectContaining({ surface: 'pricing_page' }),
      })
    );
  });

  it.each(['control', 'pass_first'])(
    'carries the %s arm of the pass-first test from session metadata onto checkout_completed',
    async (arm) => {
      mockWebhookEvent = {
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_pass_first',
            mode: 'payment',
            metadata: {
              pass_kind: '24h',
              pass_anonymous: '1',
              surface: 'anonymous-gate',
              pass_first_arm: arm,
            },
          },
        },
      };

      const res = await postWebhook();
      expect(res.status).toBe(200);
      expect(mockTrack).toHaveBeenCalledWith(
        'checkout_completed',
        expect.objectContaining({
          props: expect.objectContaining({
            surface: 'anonymous-gate',
            pass_first_arm: arm,
          }),
        })
      );
    }
  );

  it.each([
    ['no arm', {}],
    ['an arm the test never assigns', { pass_first_arm: 'treatment' }],
  ])(
    'puts no pass-first arm on checkout_completed for a session with %s',
    async (_label, extra) => {
      mockWebhookEvent = {
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_no_arm',
            mode: 'payment',
            metadata: {
              pass_kind: '24h',
              pass_anonymous: '1',
              surface: 'anonymous-gate',
              ...extra,
            },
          },
        },
      };

      const res = await postWebhook();
      expect(res.status).toBe(200);
      const call = mockTrack.mock.calls.find(
        ([name]) => name === 'checkout_completed'
      );
      expect(call?.[1].props).not.toHaveProperty('pass_first_arm');
    }
  );

  it('emits checkout_completed with the interval a subscription was bought on', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_interval',
          mode: 'subscription',
          metadata: { user_id: '13', surface: 'limit-wall', interval: 'year' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({
        userId: 13,
        props: expect.objectContaining({
          surface: 'limit-wall',
          interval: 'year',
        }),
      })
    );
  });

  it('omits interval from checkout_completed props for a pass purchase', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_pass_no_interval',
          mode: 'payment',
          metadata: { user_id: '14', pass_kind: '24h' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const call = mockTrack.mock.calls.find(
      (c) => c[0] === 'checkout_completed'
    );
    expect(call?.[1].props.interval).toBeUndefined();
  });

  it('omits surface from checkout_completed props when metadata lacks it', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_no_surface',
          mode: 'subscription',
          metadata: { user_id: '12' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const call = mockTrack.mock.calls.find(
      (c) => c[0] === 'checkout_completed'
    );
    expect(call?.[1].props.surface).toBeUndefined();
  });
});

describe('WebhookRouter — credit pack grant', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertPackGrant.mockResolvedValue(true);
  });

  function makeCreditPackEvent(overrides: Record<string, unknown> = {}) {
    return {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_pack_1',
          amount_total: 500,
          currency: 'usd',
          customer: 'cus_abc',
          payment_intent: 'pi_pack_1',
          metadata: { credit_pack: '1', user_id: '42' },
          ...overrides,
        },
      },
    };
  }

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('grants 250 credits with a 90-day expiry keyed on the session id', async () => {
    mockWebhookEvent = makeCreditPackEvent();

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockInsertPackGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        amountCredits: 250,
        stripeSessionId: 'cs_pack_1',
        paymentIntentId: 'pi_pack_1',
      })
    );
    const { expiresAt } = mockInsertPackGrant.mock.calls[0][0] as {
      expiresAt: Date;
    };
    const daysOut = (expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(daysOut).toBeGreaterThan(89);
    expect(daysOut).toBeLessThanOrEqual(90);
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({ userId: 42, anonymousId: null })
    );
  });

  it('grants the same pack for a purchase started on the photo page', async () => {
    mockWebhookEvent = makeCreditPackEvent({
      metadata: { credit_pack: '1', user_id: '42', surface: 'credits_photo' },
    });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(mockInsertPackGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        amountCredits: 250,
        stripeSessionId: 'cs_pack_1',
      })
    );
  });

  it('records the purchase event only when a row was actually inserted', async () => {
    mockWebhookEvent = makeCreditPackEvent();

    await postWebhook();

    expect(mockTrack).toHaveBeenCalledWith(
      'credits_purchase_completed',
      expect.objectContaining({ userId: 42, props: { credits: 250 } })
    );
  });

  it('inserts once and does not double-count when the webhook is redelivered', async () => {
    mockWebhookEvent = makeCreditPackEvent();
    mockInsertPackGrant
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await postWebhook();
    await postWebhook();

    expect(mockInsertPackGrant).toHaveBeenCalledTimes(2);
    expect(
      mockTrack.mock.calls.filter(
        ([name]) => name === 'credits_purchase_completed'
      )
    ).toHaveLength(1);
  });

  it('answers 500 when the grant fails so Stripe delivers again', async () => {
    mockWebhookEvent = makeCreditPackEvent();
    mockInsertPackGrant.mockRejectedValueOnce(new Error('db down'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const failed = await postWebhook();
    const redelivered = await postWebhook();

    expect(failed.status).toBe(500);
    expect(redelivered.status).toBe(200);
    expect(errorSpy).toHaveBeenCalledWith(
      'credits.webhook.grant_failed',
      expect.any(Error)
    );
    errorSpy.mockRestore();
  });

  it('skips the grant when user_id metadata is missing', async () => {
    mockWebhookEvent = makeCreditPackEvent({ metadata: { credit_pack: '1' } });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockInsertPackGrant).not.toHaveBeenCalled();
    expect(mockTrack).toHaveBeenCalledWith(
      'checkout_completed',
      expect.objectContaining({ userId: null, anonymousId: null })
    );
    warnSpy.mockRestore();
  });

  it('skips the grant when amount_total is below the pack price', async () => {
    mockWebhookEvent = makeCreditPackEvent({ amount_total: 100 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockInsertPackGrant).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('does not grant a pack for a non-pack lifetime session', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_lifetime',
          amount_total: 9600,
          currency: 'usd',
          customer: 'cus_abc',
          payment_intent: null,
          metadata: { user_id: '1' },
        },
      },
    };

    mockSessionsRetrieve.mockResolvedValueOnce({
      id: 'cs_lifetime',
      line_items: { data: [] },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockInsertPackGrant).not.toHaveBeenCalled();
  });
});

describe('WebhookRouter — customer.subscription.deleted', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    mockCustomersRetrieve.mockResolvedValue({
      id: 'cus_abc',
      email: 'billing@example.com',
    });
    mockWebhookEvent = {
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_abc',
          customer: 'cus_abc',
          status: 'canceled',
          items: { data: [{ price: { product: 'prod_test' } }] },
        },
      },
    };
  });

  function postWebhookDeleted() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('deactivates a subscription paid under an email that is not the account email', async () => {
    // The supported linked_email shape: the payer email has no users row, but
    // the subscription resolves to a real account.
    mockGetByEmail.mockResolvedValue(null);
    mockResolveAccountForSubscription.mockResolvedValue({
      id: 7,
      email: 'account@example.com',
    });

    const res = await postWebhookDeleted();

    expect(res.status).toBe(200);
    expect(mockUpdateStoreSubscription).toHaveBeenCalled();
  });

  it('deactivates a subscription whose payer email is the account email', async () => {
    mockGetByEmail.mockResolvedValue({ id: 7, email: 'billing@example.com' });
    mockResolveAccountForSubscription.mockResolvedValue({
      id: 7,
      email: 'billing@example.com',
    });

    const res = await postWebhookDeleted();

    expect(res.status).toBe(200);
    expect(mockUpdateStoreSubscription).toHaveBeenCalled();
  });

  it('only ends the row of a customer that resolves to no account at all', async () => {
    mockGetByEmail.mockResolvedValue(null);
    mockResolveAccountForSubscription.mockResolvedValue(null);

    const res = await postWebhookDeleted();

    expect(res.status).toBe(200);
    expect(mockUpdateStoreSubscription).not.toHaveBeenCalled();
    expect(mockDeactivateSubscriptionRow).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ id: expect.any(String) })
    );
  });

  it('deactivates the developer tier even when no account resolves', async () => {
    mockGetByEmail.mockResolvedValue(null);
    mockResolveAccountForSubscription.mockResolvedValue(null);

    const res = await postWebhookDeleted();

    // Deactivation is keyed on the subscription id and needs no account.
    // Nothing sweeps subscriptions_developer, so a row skipped here would keep
    // granting a paid tier forever.
    expect(res.status).toBe(200);
    expect(mockDeactivateDeveloperSubscription).toHaveBeenCalled();
  });

  it('deactivates the developer tier when an account does resolve', async () => {
    const res = await postWebhookDeleted();

    expect(res.status).toBe(200);
    expect(mockDeactivateDeveloperSubscription).toHaveBeenCalled();
  });
});

describe('WebhookRouter — lifetime product-ID allowlist', () => {
  const LIFETIME_PRODUCT_ID = 'prod_lifetime_abc';

  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.LIFETIME_PRICE_IDS = LIFETIME_PRODUCT_ID;
    mockCustomersRetrieve.mockResolvedValue({
      id: 'cus_abc',
      email: 'user@example.com',
    });
    mockUpdatePatreonByEmail.mockResolvedValue(1);
  });

  afterEach(() => {
    delete process.env.LIFETIME_PRICE_IDS;
  });

  function makeLifetimeEvent(productId: string | undefined) {
    return {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_lifetime_test',
          amount_total: 9600,
          currency: 'usd',
          customer: 'cus_abc',
          payment_intent: null,
          metadata: {},
        },
      },
    };
  }

  function postWebhookLifetime() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('grants lifetime access when product is in LIFETIME_PRICE_IDS and amount meets threshold', async () => {
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).toHaveBeenCalledWith(
      'user@example.com',
      true
    );
  });

  it.each([
    [
      'the line items cannot be read',
      () =>
        mockSessionsRetrieve.mockRejectedValueOnce(new Error('stripe down')),
    ],
    [
      'the account update fails',
      () =>
        mockUpdatePatreonByEmail.mockRejectedValueOnce(new Error('db down')),
    ],
  ])('answers 500 when %s so Stripe delivers again', async (_name, fail) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);
    fail();

    const failed = await postWebhookLifetime();
    const redelivered = await postWebhookLifetime();

    expect(failed.status).toBe(500);
    expect(redelivered.status).toBe(200);
    expect(mockUpdatePatreonByEmail).toHaveBeenLastCalledWith(
      'user@example.com',
      true
    );
    errorSpy.mockRestore();
  });

  it('unlocks a guest lifetime purchase from the session email', async () => {
    const stripeIntegration = stripeIntegrationMock as unknown as {
      getCustomerId: Mock;
    };
    stripeIntegration.getCustomerId.mockReturnValueOnce(undefined);
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    const event = makeLifetimeEvent(LIFETIME_PRODUCT_ID);
    Object.assign(event.data.object, {
      customer: null,
      customer_details: { email: 'guest@example.com' },
    });
    mockWebhookEvent = event;

    const res = await postWebhookLifetime();

    expect(res.status).toBe(200);
    expect(mockCustomersRetrieve).not.toHaveBeenCalled();
    expect(mockUpdatePatreonByEmail).toHaveBeenCalledWith(
      'guest@example.com',
      true
    );
  });

  it('retries an unmatched high-value subscription checkout when Stripe cannot be read', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockSessionsRetrieve
      .mockRejectedValueOnce(new Error('stripe down'))
      .mockResolvedValueOnce({
        id: 'cs_lifetime_test',
        line_items: { data: [{ price: { product: 'prod_annual' } }] },
      });
    const event = makeLifetimeEvent(undefined);
    Object.assign(event.data.object, {
      mode: 'subscription',
      metadata: { user_id: '1', interval: 'year' },
    });
    mockWebhookEvent = event;

    const failed = await postWebhookLifetime();
    const redelivered = await postWebhookLifetime();

    expect(failed.status).toBe(500);
    expect(redelivered.status).toBe(200);
    expect(mockUpdatePatreonByEmail).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('logs an unlocked lifetime purchase without the payer address', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    try {
      const res = await postWebhookLifetime();

      expect(res.status).toBe(200);
      expect(infoSpy).toHaveBeenCalledWith(
        '[webhook] checkout.session.completed: unlocked lifetime access',
        { email_hash: 'hashed:user@example.com', rows_updated: 1 }
      );
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('logs a lifetime purchase with no email without the customer id', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockCustomersRetrieve.mockResolvedValue({ id: 'cus_abc', email: null });
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    try {
      const res = await postWebhookLifetime();

      expect(res.status).toBe(200);
      expect(errorSpy).toHaveBeenCalledWith(
        '[webhook] checkout.session.completed: lifetime customer has no email; quota not unlocked',
        { customer_id_hash: 'hashed:cus_abc' }
      );
      expect(mockUpdatePatreonByEmail).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('does not grant lifetime access when product is NOT in LIFETIME_PRICE_IDS', async () => {
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: 'prod_some_other_thing' } }] },
    });
    mockWebhookEvent = makeLifetimeEvent('prod_some_other_thing');

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).not.toHaveBeenCalled();
  });

  it('does not grant lifetime access when LIFETIME_PRICE_IDS is not configured', async () => {
    delete process.env.LIFETIME_PRICE_IDS;
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).not.toHaveBeenCalled();
  });

  it('grants lifetime access when the allowlist holds the price ID rather than the product ID', async () => {
    process.env.LIFETIME_PRICE_IDS = 'price_lifetime_abc';
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: {
        data: [
          { price: { id: 'price_lifetime_abc', product: LIFETIME_PRODUCT_ID } },
        ],
      },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).toHaveBeenCalledWith(
      'user@example.com',
      true
    );
  });

  it('reports an unmatched high-value checkout instead of skipping it silently', async () => {
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: {
        data: [{ price: { id: 'price_other', product: 'prod_other' } }],
      },
    });
    mockWebhookEvent = makeLifetimeEvent('prod_other');

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).not.toHaveBeenCalled();
    expect(mockRecordError).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'stripe_provisioning',
        code: 'unmatched_high_value_payment',
      })
    );
  });

  it('logs an unmatched high-value checkout under the session hash, never the session id', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: {
        data: [{ price: { id: 'price_other', product: 'prod_other' } }],
      },
    });
    mockWebhookEvent = makeLifetimeEvent('prod_other');

    const res = await postWebhookLifetime();

    expect(res.status).toBe(200);
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('matched no entry in LIFETIME_PRICE_IDS');
    expect(logged).toContain(purchaseTransactionId('cs_lifetime_test'));
    expect(logged).not.toContain('cs_lifetime_test');
    errorSpy.mockRestore();
  });

  it('reports an unmatched high-value checkout even when the allowlist is unset', async () => {
    delete process.env.LIFETIME_PRICE_IDS;
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: {
        data: [
          { price: { id: 'price_lifetime_abc', product: LIFETIME_PRODUCT_ID } },
        ],
      },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).not.toHaveBeenCalled();
    expect(mockRecordError).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'stripe_provisioning',
        code: 'unmatched_high_value_payment',
      })
    );
  });

  it('does not report an unmatched payment when the grant succeeds', async () => {
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: {
        data: [
          { price: { id: 'price_lifetime_abc', product: LIFETIME_PRODUCT_ID } },
        ],
      },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockRecordError).not.toHaveBeenCalled();
  });

  it('supports multiple comma-separated product IDs in LIFETIME_PRICE_IDS', async () => {
    process.env.LIFETIME_PRICE_IDS = `prod_other,${LIFETIME_PRODUCT_ID},prod_another`;
    mockSessionsRetrieve.mockResolvedValue({
      id: 'cs_lifetime_test',
      line_items: { data: [{ price: { product: LIFETIME_PRODUCT_ID } }] },
    });
    mockWebhookEvent = makeLifetimeEvent(LIFETIME_PRODUCT_ID);

    const res = await postWebhookLifetime();
    expect(res.status).toBe(200);
    expect(mockUpdatePatreonByEmail).toHaveBeenCalledWith(
      'user@example.com',
      true
    );
  });
});

describe('WebhookRouter — checkout.session.expired', () => {
  let server: http.Server;
  let url: string;

  function checkoutExpiredProps(): unknown[] {
    return mockSinkRecord.mock.calls
      .map(([row]) => row as { name: string; props: unknown })
      .filter((row) => row.name === 'checkout_expired')
      .map((row) => row.props);
  }

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    mockClaimSession.mockResolvedValue(true);
  });

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('sends recovery email when session has customer_details.email and claim wins', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_abc',
          customer_details: { email: 'buyer@example.com' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockClaimSession).toHaveBeenCalledWith(
      'cs_expired_abc',
      'buyer@example.com',
      expect.any(String),
      null
    );
    expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
      'buyer@example.com',
      expect.any(String)
    );
  });

  it.each<[string, Record<string, string> | null]>([
    ['a subscription checkout', { plan: 'unlimited', interval: 'month' }],
    ['a credit pack', { credit_pack: '1', user_id: '42' }],
    ['an anonymous pass', { pass_kind: '24h', pass_anonymous: '1' }],
    ['a Day Pass', { pass_kind: '24h', user_id: '42' }],
    ['a Week Pass', { pass_kind: '7d', user_id: '42' }],
    [
      'a leftover Day Pass credit',
      { pass_kind: '120d', user_id: '42', day_pass_credit: '1' },
    ],
    ['no metadata at all', null],
  ])(
    'still sends the recovery email when %s checkout expires',
    async (_label, metadata) => {
      mockWebhookEvent = {
        type: 'checkout.session.expired',
        data: {
          object: {
            id: 'cs_expired_other',
            customer_details: { email: 'buyer@example.com' },
            metadata,
          },
        },
      };

      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(mockClaimSession).toHaveBeenCalledWith(
        'cs_expired_other',
        'buyer@example.com',
        expect.any(String),
        null
      );
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
        'buyer@example.com',
        expect.any(String)
      );
    }
  );

  it('still sends the recovery email when an ordinary pass checkout expires', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_pass',
          customer_details: { email: 'buyer@example.com' },
          metadata: { pass_kind: '120d', user_id: '42' },
        },
      },
    };

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
      'buyer@example.com',
      expect.any(String)
    );
  });

  describe('a signed-in buyer who already holds a pass', () => {
    const markedPassCheckout = {
      pass_kind: '7d',
      user_id: '42',
      pass_buyer_authenticated: '1',
    };

    beforeEach(() => {
      inMemoryRepo.clear();
      inMemoryRepo.seed({
        user_id: 42,
        kind: '7d',
        expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000),
        stripe_payment_intent_id: 'pi_active_holder',
      });
      mockGetById.mockImplementation(async (id: string) =>
        id === '42' ? { id: 42, email: 'holder@example.com' } : undefined
      );
    });

    afterEach(() => {
      inMemoryRepo.clear();
      mockGetById.mockReset();
      mockGetById.mockResolvedValue(undefined);
    });

    function expire(
      metadata: Record<string, string> | null,
      email = 'holder@example.com'
    ) {
      mockWebhookEvent = {
        type: 'checkout.session.expired',
        data: {
          object: {
            id: 'cs_expired_holder',
            customer_details: { email },
            metadata,
          },
        },
      };
      return postWebhook();
    }

    it('does not send the recovery email for a marked pass checkout whose account holds an active pass', async () => {
      const res = await expire(markedPassCheckout);

      expect(res.status).toBe(200);
      expect(mockGetById).toHaveBeenCalledWith('42');
      expect(mockClaimSession).not.toHaveBeenCalled();
      expect(mockSendAbandonedCheckoutRecoveryEmail).not.toHaveBeenCalled();
    });

    it('records the skipped recovery email for the active pass holder', async () => {
      await expire(markedPassCheckout);

      expect(checkoutExpiredProps()).toEqual([
        {
          kind: 'pass',
          pass_kind: '7d',
          buyer_signed_in: true,
          recovery: 'skipped',
          skip_reason: 'active_pass',
        },
      ]);
    });

    it.each<[string, Record<string, string> | null]>([
      ['the session is unmarked', { pass_kind: '7d', user_id: '42' }],
      ['the session is anonymous', { pass_kind: '24h', pass_anonymous: '1' }],
      [
        'the session is a credit pack',
        { credit_pack: '1', user_id: '42', pass_buyer_authenticated: '1' },
      ],
      ['the session has no metadata', null],
    ])('still sends when %s', async (_label, metadata) => {
      const res = await expire(metadata);

      expect(res.status).toBe(200);
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
        'holder@example.com',
        expect.any(String)
      );
    });

    it('still sends when the recipient is not the account email', async () => {
      const res = await expire(markedPassCheckout, 'other@example.com');

      expect(res.status).toBe(200);
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
        'other@example.com',
        expect.any(String)
      );
    });

    it('still sends when the pass was refunded', async () => {
      await inMemoryRepo.endByPaymentIntentId('pi_active_holder', new Date());

      const res = await expire(markedPassCheckout);

      expect(res.status).toBe(200);
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
        'holder@example.com',
        expect.any(String)
      );
    });

    it('still sends when the account lookup fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockGetById.mockRejectedValueOnce(new Error('db down'));

      const res = await expire(markedPassCheckout);

      expect(res.status).toBe(200);
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
        'holder@example.com',
        expect.any(String)
      );
    });
  });

  it('passes the Stripe recovery URL and expiry through to the claim', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_recovery',
          customer_details: { email: 'buyer@example.com' },
          after_expiration: {
            recovery: {
              enabled: true,
              url: 'https://buy.stripe.com/r/live_abc123',
              expires_at: 1781913600,
            },
          },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockClaimSession).toHaveBeenCalledWith(
      'cs_expired_recovery',
      'buyer@example.com',
      expect.any(String),
      {
        url: 'https://buy.stripe.com/r/live_abc123',
        expiresAt: new Date(1781913600 * 1000),
      }
    );
  });

  it('passes a null recovery when Stripe omits the recovery URL', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_no_url',
          customer_details: { email: 'buyer@example.com' },
          after_expiration: {
            recovery: { enabled: true, url: null, expires_at: null },
          },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockClaimSession).toHaveBeenCalledWith(
      'cs_expired_no_url',
      'buyer@example.com',
      expect.any(String),
      null
    );
  });

  it('does not send email when claim is a no-op (duplicate delivery)', async () => {
    mockClaimSession.mockResolvedValue(false);
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_dup',
          customer_details: { email: 'buyer@example.com' },
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockClaimSession).toHaveBeenCalledWith(
      'cs_expired_dup',
      'buyer@example.com',
      expect.any(String),
      null
    );
    expect(mockSendAbandonedCheckoutRecoveryEmail).not.toHaveBeenCalled();
  });

  it('skips with warn log when session has no email', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_noemail',
          customer_details: null,
          customer_email: null,
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockClaimSession).not.toHaveBeenCalled();
    expect(mockSendAbandonedCheckoutRecoveryEmail).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'checkout.session.expired.no_email',
      expect.objectContaining({ session_id_hash: expect.any(String) })
    );
    warnSpy.mockRestore();
  });

  it('returns 401 when Stripe signature verification fails', async () => {
    const { getStripe } = stripeIntegrationMock as unknown as {
      getStripe: Mock;
    };
    getStripe.mockReturnValueOnce({
      webhooks: {
        constructEvent: vi.fn(() => {
          throw new Error(
            'No signatures found matching the expected signature for payload'
          );
        }),
      },
    });

    const res = await postWebhook();
    expect(res.status).toBe(401);
    expect(mockClaimSession).not.toHaveBeenCalled();
    expect(mockSendAbandonedCheckoutRecoveryEmail).not.toHaveBeenCalled();
  });

  describe('the checkout_expired event', () => {
    afterEach(() => {
      mockSinkRecord.mockReset();
      vi.restoreAllMocks();
    });

    function expireSession(object: Record<string, unknown>) {
      mockWebhookEvent = {
        type: 'checkout.session.expired',
        data: {
          object: {
            id: 'cs_expired_event',
            customer_details: { email: 'buyer@example.com' },
            ...object,
          },
        },
      };
      return postWebhook();
    }

    it.each<
      [string, Record<string, unknown>, Record<string, string | boolean | null>]
    >([
      [
        'an anonymous Day Pass',
        {
          mode: 'payment',
          metadata: { pass_kind: '24h', pass_anonymous: '1' },
        },
        { kind: 'pass', pass_kind: '24h', buyer_signed_in: false },
      ],
      [
        'a Week Pass bought while signed in',
        {
          mode: 'payment',
          metadata: {
            pass_kind: '7d',
            user_id: '42',
            pass_buyer_authenticated: '1',
          },
        },
        { kind: 'pass', pass_kind: '7d', buyer_signed_in: true },
      ],
      [
        'a subscription',
        {
          mode: 'subscription',
          metadata: { user_id: '42', interval: 'month' },
        },
        { kind: 'subscription', pass_kind: null, buyer_signed_in: true },
      ],
      [
        'a credit pack',
        { mode: 'payment', metadata: { credit_pack: '1', user_id: '42' } },
        { kind: 'credit_pack', pass_kind: null, buyer_signed_in: true },
      ],
      [
        'a session with no metadata',
        { mode: 'payment', metadata: null },
        { kind: 'unknown', pass_kind: null, buyer_signed_in: false },
      ],
    ])(
      'records one event for %s whose recovery email sent',
      async (_label, object, expected) => {
        const res = await expireSession(object);

        expect(res.status).toBe(200);
        expect(checkoutExpiredProps()).toEqual([
          { ...expected, recovery: 'sent', skip_reason: null },
        ]);
      }
    );

    it('records the skip when the claim was already taken', async () => {
      mockClaimSession.mockResolvedValue(false);

      const res = await expireSession({
        mode: 'payment',
        metadata: { pass_kind: '24h', pass_anonymous: '1' },
      });

      expect(res.status).toBe(200);
      expect(checkoutExpiredProps()).toEqual([
        {
          kind: 'pass',
          pass_kind: '24h',
          buyer_signed_in: false,
          recovery: 'skipped',
          skip_reason: 'already_claimed',
        },
      ]);
    });

    it('records a Stripe redelivery after a sent email as recently_sent and sends once', async () => {
      mockSendAbandonedCheckoutRecoveryEmail.mockClear();
      const session = {
        mode: 'payment',
        metadata: { pass_kind: '24h', pass_anonymous: '1' },
      };

      const first = await expireSession(session);
      mockHasSendSince.mockResolvedValueOnce(true);
      const redelivered = await expireSession(session);

      expect([first.status, redelivered.status]).toEqual([200, 200]);
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledTimes(1);
      expect(checkoutExpiredProps()).toEqual([
        {
          kind: 'pass',
          pass_kind: '24h',
          buyer_signed_in: false,
          recovery: 'sent',
          skip_reason: null,
        },
        {
          kind: 'pass',
          pass_kind: '24h',
          buyer_signed_in: false,
          recovery: 'skipped',
          skip_reason: 'recently_sent',
        },
      ]);
    });

    it('records the skip when the recovery email is suppressed', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      mockSendAbandonedCheckoutRecoveryEmail.mockResolvedValueOnce({
        suppressed: true,
      });

      const res = await expireSession({
        mode: 'subscription',
        metadata: { user_id: '42', interval: 'month' },
      });

      expect(res.status).toBe(200);
      expect(mockReleaseSession).toHaveBeenCalledWith('cs_expired_event');
      expect(checkoutExpiredProps()).toEqual([
        {
          kind: 'subscription',
          pass_kind: null,
          buyer_signed_in: true,
          recovery: 'skipped',
          skip_reason: 'suppressed',
        },
      ]);
    });

    it('records the skip when the session has no email', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const res = await expireSession({
        mode: 'subscription',
        customer_details: null,
        customer_email: null,
        metadata: { user_id: '42' },
      });

      expect(res.status).toBe(200);
      expect(checkoutExpiredProps()).toEqual([
        {
          kind: 'subscription',
          pass_kind: null,
          buyer_signed_in: true,
          recovery: 'skipped',
          skip_reason: 'no_email',
        },
      ]);
    });

    it('still answers 200 and sends the recovery email when the event write throws', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockSinkRecord.mockImplementation((row: { name: string }) => {
        if (row.name === 'checkout_expired') {
          throw new TypeError('sink down');
        }
      });

      const res = await expireSession({
        mode: 'payment',
        metadata: { pass_kind: '24h', pass_anonymous: '1' },
      });

      expect(res.status).toBe(200);
      expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
        'buyer@example.com',
        expect.any(String)
      );
      expect(warn).toHaveBeenCalledWith(
        'checkout.session.expired.event_failed',
        { error: 'TypeError' }
      );
    });

    it('records no event when the recovery step fails, so the Stripe retry records it', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockIsMarketingOptedOut.mockRejectedValueOnce(new Error('db down'));

      const res = await expireSession({ mode: 'payment', metadata: null });

      expect(res.status).toBe(500);
      expect(checkoutExpiredProps()).toEqual([]);
    });
  });

  it('uses customer_email as fallback when customer_details.email is absent', async () => {
    mockWebhookEvent = {
      type: 'checkout.session.expired',
      data: {
        object: {
          id: 'cs_expired_fallback',
          customer_details: null,
          customer_email: 'fallback@example.com',
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockClaimSession).toHaveBeenCalledWith(
      'cs_expired_fallback',
      'fallback@example.com',
      expect.any(String),
      null
    );
    expect(mockSendAbandonedCheckoutRecoveryEmail).toHaveBeenCalledWith(
      'fallback@example.com',
      expect.any(String)
    );
  });
});

describe('WebhookRouter — stripe signature invalid error recording', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('records stripe_webhook_signature_invalid when signature check fails', async () => {
    const { getStripe } = stripeIntegrationMock as unknown as {
      getStripe: Mock;
    };
    getStripe.mockReturnValueOnce({
      webhooks: {
        constructEvent: vi.fn(() => {
          throw new Error(
            'No signatures found matching the expected signature for payload'
          );
        }),
      },
    });

    const res = await fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'bad_sig',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(401);
    expect(mockRecordError).toHaveBeenCalledWith({
      userId: null,
      surface: 'stripe_webhook',
      code: 'stripe_webhook_signature_invalid',
      context: expect.objectContaining({ message: expect.any(String) }),
    });
  });

  it('does not include raw signature header in the context', async () => {
    const { getStripe } = stripeIntegrationMock as unknown as {
      getStripe: Mock;
    };
    getStripe.mockReturnValueOnce({
      webhooks: {
        constructEvent: vi.fn(() => {
          throw new Error('Signature verification failed');
        }),
      },
    });

    await fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'raw_secret_sig',
      },
      body: JSON.stringify({}),
    });

    const callArgs = mockRecordError.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    const context = callArgs.context as Record<string, unknown>;
    expect(context).not.toHaveProperty('raw_secret_sig');
    expect(context).not.toHaveProperty('stripe-signature');
    expect(Object.keys(context)).toEqual(['message']);
  });
});

describe('WebhookRouter — customer.subscription.created', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    mockCustomersRetrieve.mockResolvedValue({
      id: 'cus_abc',
      email: 'subscriber@example.com',
    });
  });

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('calls updateStoreSubscription when a new subscription is created with active status', async () => {
    const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
      updateStoreSubscription: Mock;
    };
    mockWebhookEvent = {
      type: 'customer.subscription.created',
      data: {
        object: {
          id: 'sub_new_123',
          customer: 'cus_abc',
          status: 'active',
          items: { data: [{ price: { product: 'prod_unlimited' } }] },
          cancel_at_period_end: false,
          cancel_at: null,
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockCustomersRetrieve).toHaveBeenCalledWith('cus_abc');
    expect(updateStoreSubscription).toHaveBeenCalledWith(
      undefined,
      { id: 'cus_abc', email: 'subscriber@example.com' },
      expect.objectContaining({ id: 'sub_new_123', status: 'active' })
    );
  });

  it.each([
    ['customer.subscription.created'],
    ['customer.subscription.updated'],
  ])(
    'writes the state Stripe holds now when a late %s says active',
    async (type) => {
      const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
        updateStoreSubscription: Mock;
      };
      const lateCopy = {
        id: 'sub_ended_1',
        customer: 'cus_abc',
        status: 'active',
        items: { data: [{ price: { product: 'prod_unlimited' } }] },
        cancel_at_period_end: false,
        cancel_at: null,
      };
      mockLatestSubscriptionState.mockResolvedValueOnce({
        ...lateCopy,
        status: 'canceled',
      });
      mockWebhookEvent = { type, data: { object: lateCopy } };

      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(mockLatestSubscriptionState).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sub_ended_1' })
      );
      expect(updateStoreSubscription).toHaveBeenCalledWith(
        undefined,
        { id: 'cus_abc', email: 'subscriber@example.com' },
        expect.objectContaining({ id: 'sub_ended_1', status: 'canceled' })
      );
    }
  );

  it.each([
    ['records', 'past_due', 'active', 1],
    ['does not record', 'active', 'canceled', 0],
  ])(
    '%s an unlinked payment on an update when the copy says %s and Stripe says %s',
    async (_verb, eventStatus, currentStatus, alerts) => {
      const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
        updateStoreSubscription: Mock;
      };
      updateStoreSubscription.mockResolvedValueOnce({
        status: 'unlinked',
        resolvedUserId: null,
      });
      const eventCopy = {
        id: 'sub_unlinked_upd',
        customer: 'cus_abc',
        status: eventStatus,
        items: { data: [{ price: { product: 'prod_unlimited' } }] },
        cancel_at_period_end: false,
        cancel_at: null,
      };
      mockLatestSubscriptionState.mockResolvedValueOnce({
        ...eventCopy,
        status: currentStatus,
      });
      mockWebhookEvent = {
        type: 'customer.subscription.updated',
        data: { object: eventCopy },
      };

      const res = await postWebhook();

      expect(res.status).toBe(200);
      const unlinkedAlerts = mockRecordError.mock.calls.filter(
        ([input]) => (input as { code?: string }).code === 'unlinked_payment'
      );
      expect(unlinkedAlerts).toHaveLength(alerts);
    }
  );

  it('writes the ended state when a late update for an Auto Sync plan says active', async () => {
    const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
      updateStoreSubscription: Mock;
    };
    const previousAutoSync = process.env.AUTO_SYNC_PRODUCT_ID;
    process.env.AUTO_SYNC_PRODUCT_ID = 'prod_auto_sync';
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const lateCopy = {
      id: 'sub_auto_sync_ended',
      customer: 'cus_abc',
      status: 'active',
      items: { data: [{ price: { product: 'prod_auto_sync' } }] },
      cancel_at_period_end: false,
      cancel_at: null,
    };
    mockLatestSubscriptionState.mockResolvedValueOnce({
      ...lateCopy,
      status: 'canceled',
    });
    mockWebhookEvent = {
      type: 'customer.subscription.updated',
      data: { object: lateCopy },
    };

    try {
      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(updateStoreSubscription).toHaveBeenCalledWith(
        undefined,
        { id: 'cus_abc', email: 'subscriber@example.com' },
        expect.objectContaining({
          id: 'sub_auto_sync_ended',
          status: 'canceled',
          items: { data: [{ price: { product: 'prod_auto_sync' } }] },
        })
      );
    } finally {
      infoSpy.mockRestore();
      if (previousAutoSync == null) {
        delete process.env.AUTO_SYNC_PRODUCT_ID;
      } else {
        process.env.AUTO_SYNC_PRODUCT_ID = previousAutoSync;
      }
    }
  });

  it('answers an error and writes nothing when Stripe cannot say the current state', async () => {
    const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
      updateStoreSubscription: Mock;
    };
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockLatestSubscriptionState.mockRejectedValueOnce(
      Object.assign(new Error('Too many requests'), { code: 'rate_limit' })
    );
    mockWebhookEvent = {
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_busy_1',
          customer: 'cus_abc',
          status: 'active',
          items: { data: [{ price: { product: 'prod_unlimited' } }] },
          cancel_at_period_end: false,
          cancel_at: null,
        },
      },
    };

    try {
      const res = await postWebhook();

      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(updateStoreSubscription).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('records an unlinked_payment alert when no account resolves', async () => {
    const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
      updateStoreSubscription: Mock;
    };
    updateStoreSubscription.mockResolvedValueOnce({
      status: 'unlinked',
      resolvedUserId: null,
    });
    mockWebhookEvent = {
      type: 'customer.subscription.created',
      data: {
        object: {
          id: 'sub_orphan_1',
          customer: 'cus_abc',
          status: 'active',
          items: { data: [{ price: { product: 'prod_unlimited' } }] },
          cancel_at_period_end: false,
          cancel_at: null,
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(mockRecordError).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'stripe_provisioning',
        code: 'unlinked_payment',
      })
    );
  });

  it('logs a scheduled cancellation with no hash when the customer has no email', async () => {
    mockCustomersRetrieve.mockResolvedValue({ id: 'cus_abc', email: null });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    mockWebhookEvent = {
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_cancelling_2',
          customer: 'cus_abc',
          status: 'active',
          items: { data: [{ price: { product: 'prod_unlimited' } }] },
          cancel_at_period_end: true,
          cancel_at: 1_800_000_000,
        },
        previous_attributes: { cancel_at_period_end: false },
      },
    };

    try {
      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(infoSpy).toHaveBeenCalledWith(
        'Subscription cancellation scheduled',
        { email_hash: null, access_until: '2027-01-15T08:00:00.000Z' }
      );
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('provisions an update with no new cancellation and logs no cancellation', async () => {
    const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
      updateStoreSubscription: Mock;
    };
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    mockWebhookEvent = {
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_renewed_1',
          customer: 'cus_abc',
          status: 'active',
          items: { data: [{ price: { product: 'prod_unlimited' } }] },
          cancel_at_period_end: false,
          cancel_at: null,
        },
        previous_attributes: { current_period_end: 1_790_000_000 },
      },
    };

    try {
      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(updateStoreSubscription).toHaveBeenCalledWith(
        undefined,
        { id: 'cus_abc', email: 'subscriber@example.com' },
        expect.objectContaining({ id: 'sub_renewed_1', status: 'active' })
      );
      expect(infoSpy).not.toHaveBeenCalledWith(
        'Subscription cancellation scheduled',
        expect.anything()
      );
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('logs a scheduled cancellation without the payer address', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    mockWebhookEvent = {
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_cancelling_1',
          customer: 'cus_abc',
          status: 'active',
          items: { data: [{ price: { product: 'prod_unlimited' } }] },
          cancel_at_period_end: true,
          cancel_at: 1_800_000_000,
        },
        previous_attributes: { cancel_at_period_end: false },
      },
    };

    try {
      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(infoSpy).toHaveBeenCalledWith(
        'Subscription cancellation scheduled',
        {
          email_hash: 'hashed:subscriber@example.com',
          access_until: '2027-01-15T08:00:00.000Z',
        }
      );
      const loggedText = infoSpy.mock.calls
        .map((call) => (typeof call[0] === 'string' ? call[0] : ''))
        .join('\n');
      expect(loggedText).not.toContain('subscriber@example.com');
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('returns 200 and skips provisioning when customer ID is absent', async () => {
    const { updateStoreSubscription } = stripeIntegrationMock as unknown as {
      updateStoreSubscription: Mock;
    };
    const { getCustomerId } = stripeIntegrationMock as unknown as {
      getCustomerId: Mock;
    };
    getCustomerId.mockReturnValueOnce(undefined);
    mockWebhookEvent = {
      type: 'customer.subscription.created',
      data: {
        object: {
          id: 'sub_no_customer',
          customer: null,
          status: 'active',
          items: { data: [] },
          cancel_at_period_end: false,
          cancel_at: null,
        },
      },
    };

    const res = await postWebhook();
    expect(res.status).toBe(200);
    expect(updateStoreSubscription).not.toHaveBeenCalled();
  });
});

describe('WebhookRouter — ad-click attribution and GA4 purchase for passes', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('copies the ad click metadata onto checkout_completed and ignores junk', async () => {
    mockWebhookEvent = makePassSessionEvent({
      metadata: {
        user_id: '42',
        pass_kind: '24h',
        gclid: 'Cj0abc',
        utm_source: 'Google',
        utm_campaign: 'notion',
        fbclid: 'nope',
      },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const call = mockTrack.mock.calls.find(
      (c) => c[0] === 'checkout_completed'
    );
    expect(call?.[1]).toMatchObject({
      userId: 42,
      props: {
        plan: '24h',
        gclid: 'Cj0abc',
        utm_source: 'google',
        utm_campaign: 'notion',
      },
    });
    expect(call?.[1].props).not.toHaveProperty('fbclid');
  });

  it('carries the session id, value and currency on a paid ad-attributed purchase', async () => {
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_paid_ad',
      payment_status: 'paid',
      amount_total: 600,
      currency: 'usd',
      metadata: { user_id: '42', pass_kind: '24h', gclid: 'Cj0abc' },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const call = mockTrack.mock.calls.find(
      (c) => c[0] === 'checkout_completed'
    );
    expect(call?.[1].props).toMatchObject({
      gclid: 'Cj0abc',
      order_source: 'stripe_webhook',
      order_id: 'cs_paid_ad',
      value_cents: 600,
      currency: 'usd',
    });
  });

  it('omits the purchase props when the session is not paid', async () => {
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_unpaid_ad',
      payment_status: 'unpaid',
      metadata: { user_id: '42', pass_kind: '24h', gclid: 'Cj0abc' },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const call = mockTrack.mock.calls.find(
      (c) => c[0] === 'checkout_completed'
    );
    expect(call?.[1].props).not.toHaveProperty('order_id');
    expect(call?.[1].props).not.toHaveProperty('value_cents');
  });

  it('sends the GA4 purchase once for a paid pass session instead of returning early', async () => {
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_pass_ga4',
      payment_status: 'paid',
      metadata: { user_id: '42', pass_kind: '24h', ga_client_id: '1.2' },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const { sendPurchaseEvent } = await import('../services/GA4Service');
    expect(sendPurchaseEvent).toHaveBeenCalledTimes(1);
    expect(sendPurchaseEvent).toHaveBeenCalledWith({
      transactionId: 'cs_pass_ga4',
      valueCents: 400,
      currency: 'usd',
      clientId: '1.2',
    });
  });

  it('passes the GA session id from metadata to the purchase event', async () => {
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_pass_ga4_session',
      payment_status: 'paid',
      metadata: {
        user_id: '42',
        pass_kind: '24h',
        ga_client_id: '1.2',
        ga_session_id: '1744000000',
      },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const { sendPurchaseEvent } = await import('../services/GA4Service');
    expect(sendPurchaseEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: '1.2',
        sessionId: '1744000000',
      })
    );
  });

  it('does not send a GA4 purchase when checkout recorded no ga_client_id', async () => {
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_pass_no_consent',
      payment_status: 'paid',
      metadata: { user_id: '42', pass_kind: '24h' },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const { sendPurchaseEvent } = await import('../services/GA4Service');
    expect(sendPurchaseEvent).not.toHaveBeenCalled();
  });

  it('does not send a GA4 purchase for a session that is not paid yet', async () => {
    mockWebhookEvent = makePassSessionEvent({
      id: 'cs_pass_unpaid',
      payment_status: 'unpaid',
      metadata: { user_id: '42', pass_kind: '24h' },
    });

    const res = await postWebhook();
    expect(res.status).toBe(200);
    const { sendPurchaseEvent } = await import('../services/GA4Service');
    expect(sendPurchaseEvent).not.toHaveBeenCalled();
  });
});

describe('WebhookRouter — charge.refunded', () => {
  let server: http.Server;
  let url: string;
  const DAY_MS = 24 * 60 * 60 * 1000;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    inMemoryRepo.clear();
    inMemoryAnonRepo.clear();
    inMemoryRefundedRepo.clear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeChargeRefundedEvent(overrides: Record<string, unknown> = {}) {
    return {
      type: 'charge.refunded',
      data: {
        object: {
          id: 'ch_test',
          object: 'charge',
          amount: 900,
          amount_refunded: 900,
          refunded: true,
          payment_intent: 'pi_refund',
          ...overrides,
        },
      },
    };
  }

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  it('ends a running account pass on a full refund', async () => {
    inMemoryRepo.seed({
      user_id: 42,
      kind: '7d',
      expires_at: new Date(Date.now() + 7 * DAY_MS),
      stripe_payment_intent_id: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent();

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(await inMemoryRepo.findActive(42, new Date())).toBeNull();
    const pass = await inMemoryRepo.findByPaymentIntentId('pi_refund');
    expect(pass?.expires_at.getTime()).toBeLessThanOrEqual(Date.now());
    expect(mockSinkRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pass_refunded',
        user_id: 42,
        props: { kind: '7d', full: true, access_ended: true },
      })
    );
  });

  it('ends an anonymous pass on a full refund', async () => {
    await inMemoryAnonRepo.insert({
      stripeSessionId: 'cs_anon',
      kind: '24h',
      expiresAt: new Date(Date.now() + DAY_MS),
      paymentIntentId: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent();

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(await inMemoryAnonRepo.findActive('cs_anon', new Date())).toBeNull();
    expect(mockSinkRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pass_refunded',
        user_id: null,
        props: { kind: '24h', full: true, access_ended: true },
      })
    );
  });

  it('treats amount_refunded >= amount as a full refund', async () => {
    inMemoryRepo.seed({
      user_id: 42,
      kind: '24h',
      expires_at: new Date(Date.now() + DAY_MS),
      stripe_payment_intent_id: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent({ refunded: false });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(await inMemoryRepo.findActive(42, new Date())).toBeNull();
  });

  it('accepts an expanded payment_intent object', async () => {
    inMemoryRepo.seed({
      user_id: 42,
      kind: '24h',
      expires_at: new Date(Date.now() + DAY_MS),
      stripe_payment_intent_id: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent({
      payment_intent: { id: 'pi_refund', object: 'payment_intent' },
    });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(await inMemoryRepo.findActive(42, new Date())).toBeNull();
  });

  it('leaves the pass running on a partial refund', async () => {
    const expiresAt = new Date(Date.now() + 7 * DAY_MS);
    inMemoryRepo.seed({
      user_id: 42,
      kind: '7d',
      expires_at: expiresAt,
      stripe_payment_intent_id: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent({
      refunded: false,
      amount_refunded: 300,
    });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    const pass = await inMemoryRepo.findActive(42, new Date());
    expect(pass?.expires_at).toEqual(expiresAt);
    expect(mockSinkRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pass_refunded',
        props: { kind: '7d', full: false, access_ended: false },
      })
    );
  });

  it('returns 200 and changes nothing for an unknown payment intent', async () => {
    const expiresAt = new Date(Date.now() + 7 * DAY_MS);
    inMemoryRepo.seed({
      user_id: 42,
      kind: '7d',
      expires_at: expiresAt,
      stripe_payment_intent_id: 'pi_other',
    });
    mockWebhookEvent = makeChargeRefundedEvent({
      payment_intent: 'pi_subscription_invoice',
    });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    const pass = await inMemoryRepo.findActive(42, new Date());
    expect(pass?.expires_at).toEqual(expiresAt);
    expect(mockSinkRecord).not.toHaveBeenCalled();
    expect(mockUpdateStoreSubscription).not.toHaveBeenCalled();
    expect(mockDeactivateDeveloperSubscription).not.toHaveBeenCalled();
  });

  it('is idempotent when Stripe redelivers the same refund', async () => {
    inMemoryRepo.seed({
      user_id: 42,
      kind: '24h',
      expires_at: new Date(Date.now() + DAY_MS),
      stripe_payment_intent_id: 'pi_refund',
    });
    await inMemoryAnonRepo.insert({
      stripeSessionId: 'cs_anon',
      kind: '24h',
      expiresAt: new Date(Date.now() + DAY_MS),
      paymentIntentId: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent();

    const first = await postWebhook();
    const endedAt = (await inMemoryRepo.findByPaymentIntentId('pi_refund'))
      ?.expires_at;
    const [anonEnded] =
      await inMemoryAnonRepo.findByPaymentIntentId('pi_refund');
    const anonEndedAt = anonEnded.expires_at;
    const second = await postWebhook();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const pass = await inMemoryRepo.findByPaymentIntentId('pi_refund');
    expect(pass?.expires_at).toEqual(endedAt);
    const [anon] = await inMemoryAnonRepo.findByPaymentIntentId('pi_refund');
    expect(anon.expires_at).toEqual(anonEndedAt);
    expect(mockSinkRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: 'pass_refunded',
        props: { kind: '24h', full: true, access_ended: false },
      })
    );
  });

  it('returns 500 so Stripe retries when ending the pass fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(inMemoryRepo, 'findByPaymentIntentId').mockRejectedValueOnce(
      new Error('db down')
    );
    mockWebhookEvent = makeChargeRefundedEvent();

    const res = await postWebhook();

    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledWith('pass.refund.failed', 'Error');
  });

  it('ends the pass once a partial refund is followed by one covering the rest', async () => {
    inMemoryRepo.seed({
      user_id: 42,
      kind: '7d',
      expires_at: new Date(Date.now() + 7 * DAY_MS),
      stripe_payment_intent_id: 'pi_refund',
    });

    mockWebhookEvent = makeChargeRefundedEvent({
      refunded: false,
      amount_refunded: 300,
    });
    await postWebhook();
    expect(await inMemoryRepo.findActive(42, new Date())).not.toBeNull();

    mockWebhookEvent = makeChargeRefundedEvent({
      refunded: false,
      amount_refunded: 900,
    });
    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(await inMemoryRepo.findActive(42, new Date())).toBeNull();
  });

  it('ignores a charge.refunded whose signature does not verify', async () => {
    const expiresAt = new Date(Date.now() + 7 * DAY_MS);
    inMemoryRepo.seed({
      user_id: 42,
      kind: '7d',
      expires_at: expiresAt,
      stripe_payment_intent_id: 'pi_refund',
    });
    mockWebhookEvent = makeChargeRefundedEvent();
    const { getStripe } = stripeIntegrationMock as unknown as {
      getStripe: Mock;
    };
    getStripe.mockReturnValueOnce({
      webhooks: {
        constructEvent: vi.fn(() => {
          throw new Error('No signatures found');
        }),
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await postWebhook();

    expect(res.status).toBe(401);
    const pass = await inMemoryRepo.findActive(42, new Date());
    expect(pass?.expires_at).toEqual(expiresAt);
    expect(await inMemoryRefundedRepo.isRefunded('pi_refund')).toBe(false);
  });

  describe('refund delivered before checkout.session.completed', () => {
    it('grants the account pass already ended', async () => {
      mockUpsert.mockImplementation(
        (
          userId: number,
          kind: '24h',
          durationMs: number,
          paymentIntentId: string,
          now: Date
        ) =>
          inMemoryRepo.upsertWithExtension(
            userId,
            kind,
            durationMs,
            paymentIntentId,
            now
          )
      );
      mockWebhookEvent = makeChargeRefundedEvent({
        payment_intent: 'pi_early',
      });
      await postWebhook();

      mockWebhookEvent = makePassSessionEvent({ payment_intent: 'pi_early' });
      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(await inMemoryRepo.findActive(42, new Date())).toBeNull();
      const pass = await inMemoryRepo.findByPaymentIntentId('pi_early');
      expect(pass?.kind).toBe('24h');
    });

    it('grants the anonymous pass already ended and sends no claim email', async () => {
      mockAnonInsert.mockImplementation(
        (params: Parameters<typeof inMemoryAnonRepo.insert>[0]) =>
          inMemoryAnonRepo.insert(params)
      );
      mockWebhookEvent = makeChargeRefundedEvent({
        payment_intent: 'pi_early',
      });
      await postWebhook();

      mockWebhookEvent = makePassSessionEvent({
        id: 'cs_early',
        payment_intent: 'pi_early',
        customer_details: { email: 'buyer@example.com' },
        metadata: { pass_kind: '24h', pass_anonymous: '1' },
      });
      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(await inMemoryAnonRepo.findActive('cs_early', new Date())).toBe(
        null
      );
      expect(mockPassClaimTokenInsert).not.toHaveBeenCalled();
      expect(mockSendAnonymousPassClaimEmail).not.toHaveBeenCalled();
    });
  });

  describe('grant failures return non-2xx so Stripe retries', () => {
    it('returns 500 when the account pass grant fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockUpsert.mockRejectedValueOnce(new Error('db down'));
      mockWebhookEvent = makePassSessionEvent();

      const res = await postWebhook();

      expect(res.status).toBe(500);
    });

    it('returns 500 when the anonymous pass grant fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockAnonInsert.mockRejectedValueOnce(new Error('db down'));
      mockWebhookEvent = makePassSessionEvent({
        metadata: { pass_kind: '24h', pass_anonymous: '1' },
      });

      const res = await postWebhook();

      expect(res.status).toBe(500);
    });
  });
});

describe('WebhookRouter — credit pack refunds and disputes', () => {
  let server: http.Server;
  let url: string;
  const DAY_MS = 24 * 60 * 60 * 1000;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(async () => {
    vi.clearAllMocks();
    inMemoryRepo.clear();
    inMemoryAnonRepo.clear();
    inMemoryRefundedRepo.clear();
    inMemoryGrants.grants.length = 0;
    packSpendUsd.value = 0;
    mockSessionsList.mockResolvedValue({ data: [] });
    mockResolveAccountForStripePayer.mockResolvedValue(null);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    await inMemoryGrants.insertPackGrant({
      userId: 42,
      amountCredits: 250,
      expiresAt: new Date(Date.now() + 89 * DAY_MS),
      stripeSessionId: 'cs_pack_1',
      paymentIntentId: 'pi_pack_1',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function chargeRefunded(overrides: Record<string, unknown> = {}) {
    return {
      type: 'charge.refunded',
      data: {
        object: {
          id: 'ch_pack',
          object: 'charge',
          amount: 500,
          amount_refunded: 500,
          refunded: true,
          payment_intent: 'pi_pack_1',
          ...overrides,
        },
      },
    };
  }

  function disputeClosed(status: string) {
    return {
      type: 'charge.dispute.closed',
      data: {
        object: {
          id: 'dp_pack',
          object: 'dispute',
          amount: 500,
          status,
          payment_intent: 'pi_pack_1',
        },
      },
    };
  }

  function postWebhook() {
    return fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'sig_test',
      },
      body: JSON.stringify({}),
    });
  }

  const packCredits = () => inMemoryGrants.grants[0].amountCredits;

  it('takes back the unspent credits of a fully refunded pack', async () => {
    packSpendUsd.value = 1;
    mockWebhookEvent = chargeRefunded();

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(packCredits()).toBe(100);
    expect(mockSinkRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'credits_refunded',
        user_id: 42,
        props: { reason: 'refund', full: true, credits_removed: 150 },
      })
    );
  });

  it('takes back the refunded share on a partial refund', async () => {
    mockWebhookEvent = chargeRefunded({
      refunded: false,
      amount_refunded: 250,
    });

    await postWebhook();

    expect(packCredits()).toBe(125);
  });

  it('changes nothing when Stripe delivers the same refund twice', async () => {
    mockWebhookEvent = chargeRefunded({
      refunded: false,
      amount_refunded: 250,
    });

    await postWebhook();
    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(packCredits()).toBe(125);
    expect(
      mockSinkRecord.mock.calls.filter(
        ([row]) => (row as { name: string }).name === 'credits_refunded'
      )
    ).toHaveLength(1);
  });

  it('takes back the unspent credits when a dispute is lost', async () => {
    mockWebhookEvent = disputeClosed('lost');

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(packCredits()).toBe(0);
  });

  it.each([
    'won',
    'warning_closed',
    'warning_needs_response',
    'warning_under_review',
    'needs_response',
    'under_review',
    'prevented',
  ])('leaves the pack alone when a dispute closes %s', async (status) => {
    mockWebhookEvent = disputeClosed(status);

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(packCredits()).toBe(250);
    expect(mockSessionsList).not.toHaveBeenCalled();
  });

  it('ends a refunded pass as main does, without asking Stripe, while Stripe is down', async () => {
    mockSessionsList.mockRejectedValue(new Error('stripe down'));
    mockResolveAccountForStripePayer.mockResolvedValue({ id: 42, email: null });
    inMemoryRepo.seed({
      user_id: 42,
      kind: '7d',
      expires_at: new Date(Date.now() + 7 * DAY_MS),
      stripe_payment_intent_id: 'pi_pass',
    });
    mockWebhookEvent = chargeRefunded({ payment_intent: 'pi_pass' });

    const res = await postWebhook();

    expect(res.status).toBe(200);
    expect(await inMemoryRepo.findActive(42, new Date())).toBeNull();
    expect(mockSessionsList).not.toHaveBeenCalled();
    expect(mockResolveAccountForStripePayer).not.toHaveBeenCalled();
    expect(packCredits()).toBe(250);
  });

  it.each([
    ['maps to no account', null],
    [
      'maps to an account whose packs all store their payment',
      { id: 42, email: null },
    ],
  ])(
    'answers a subscription refund whose payer %s as main does, without asking Stripe, while Stripe is down',
    async (_case, account) => {
      mockSessionsList.mockRejectedValue(new Error('stripe down'));
      mockResolveAccountForStripePayer.mockResolvedValue(account);
      mockWebhookEvent = chargeRefunded({
        payment_intent: 'pi_invoice',
        customer: 'cus_abc',
      });

      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(mockSessionsList).not.toHaveBeenCalled();
      expect(packCredits()).toBe(250);
      expect(mockSinkRecord).not.toHaveBeenCalled();
      expect(mockUpdateStoreSubscription).not.toHaveBeenCalled();
    }
  );

  it('maps the charge payer the way subscription events do', async () => {
    mockWebhookEvent = chargeRefunded({
      payment_intent: 'pi_invoice',
      customer: 'cus_abc',
      billing_details: { email: ' Payer@Example.com ' },
      metadata: { user_id: '42' },
    });

    await postWebhook();

    expect(mockResolveAccountForStripePayer).toHaveBeenCalledWith(
      undefined,
      { user_id: '42' },
      'cus_abc',
      'payer@example.com'
    );
  });

  it('logs the outcome with a hashed payment intent only', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    mockWebhookEvent = chargeRefunded();

    await postWebhook();

    expect(infoSpy).toHaveBeenCalledWith('credits.reversal', {
      status: 'removed',
      creditsRemoved: 250,
      full: true,
      reason: 'refund',
      payment_intent_id_hash: 'hashed:pi_pack_1',
    });
  });

  describe('a subscriber who still holds a pack bought before packs stored their payment', () => {
    beforeEach(async () => {
      await inMemoryGrants.insertPackGrant({
        userId: 42,
        amountCredits: 250,
        expiresAt: new Date(Date.now() + 80 * DAY_MS),
        stripeSessionId: 'cs_old',
        paymentIntentId: null,
      });
      mockResolveAccountForStripePayer.mockResolvedValue({
        id: 42,
        email: null,
      });
      mockWebhookEvent = chargeRefunded({
        payment_intent: 'pi_invoice',
        customer: 'cus_abc',
      });
    });

    it('answers a subscription refund 500 with nothing removed while Stripe is down', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockSessionsList.mockRejectedValue(new Error('stripe down'));

      const res = await postWebhook();

      expect(res.status).toBe(500);
      expect(inMemoryGrants.grants.map((g) => g.amountCredits)).toEqual([
        250, 250,
      ]);
      expect(inMemoryGrants.grants[1].paymentIntentId).toBeNull();
    });

    it('answers a subscription refund as main does once Stripe says the payment was not a pack', async () => {
      mockSessionsList.mockResolvedValue({
        data: [
          {
            id: 'cs_sub',
            payment_intent: 'pi_invoice',
            metadata: {},
          },
        ],
      });

      const res = await postWebhook();

      expect(res.status).toBe(200);
      expect(inMemoryGrants.grants.map((g) => g.amountCredits)).toEqual([
        250, 250,
      ]);
      expect(inMemoryGrants.grants[1].paymentIntentId).toBeNull();
      expect(mockSinkRecord).not.toHaveBeenCalled();
      expect(mockUpdateStoreSubscription).not.toHaveBeenCalled();
    });
  });

  it('returns 500 with nothing removed when Stripe is down for a pack bought before packs stored their payment', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await inMemoryGrants.insertPackGrant({
      userId: 42,
      amountCredits: 250,
      expiresAt: new Date(Date.now() + 80 * DAY_MS),
      stripeSessionId: 'cs_old',
      paymentIntentId: null,
    });
    mockResolveAccountForStripePayer.mockResolvedValue({ id: 42, email: null });
    mockSessionsList.mockRejectedValue(new Error('stripe down'));
    mockWebhookEvent = chargeRefunded({
      payment_intent: 'pi_old',
      customer: 'cus_abc',
    });

    const res = await postWebhook();

    expect(res.status).toBe(500);
    expect(inMemoryGrants.grants[1].amountCredits).toBe(250);
    expect(inMemoryGrants.grants[1].paymentIntentId).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith('pass.refund.failed', 'Error');
  });
});
