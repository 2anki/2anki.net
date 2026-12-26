import { vi } from 'vitest';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));

vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn(() => ({})),
  isDeveloperTierProduct: vi.fn(async () => false),
}));

vi.mock('../services/pricingServiceInstance', () => ({
  getPricingService: () => ({ resolvePriceId: async () => 'price_test' }),
}));

vi.mock('./middleware/RequireAuthentication', async () => {
  const { ownerFromTestHeader } = await import('../test/rateLimitProbe');
  return { __esModule: true, default: ownerFromTestHeader };
});

vi.mock('./middleware/optionalAuthMiddleware', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { optionalAuthMiddleware: passThrough };
});

vi.mock('./middleware/ResolveConnectorClaim', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { makeResolveConnectorClaim: () => passThrough };
});

vi.mock('./middleware/RejectDuplicatePurchase', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { RejectDuplicatePurchase: () => passThrough };
});

vi.mock('./middleware/ResolveStripeCustomer', () => ({
  resolveStripeCustomer: async () => undefined,
}));

const answeringController = vi.hoisted(() => async () => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

vi.mock('../controllers/PassCheckoutController', answeringController);
vi.mock('../controllers/UnlimitedCheckoutController', answeringController);
vi.mock('../controllers/CreditPackCheckoutController', answeringController);

import CheckoutRouter from './CheckoutRouter';
import {
  type ProbeRequest,
  asOwner,
  expectLimitedAfter,
  sendTimes,
  startProbeServer,
} from '../test/rateLimitProbe';

const JSON_HEADERS = { 'content-type': 'application/json' };

function post(path: string): ProbeRequest {
  return { method: 'POST', path, headers: JSON_HEADERS, body: '{}' };
}

const PASS_ROUTES = [
  '/api/checkout/pass/24h',
  '/api/checkout/pass/7d',
  '/api/checkout/pass/120d',
];

const SIGNED_IN_ROUTES = [
  '/api/checkout/credit-pack',
  '/api/checkout/unlimited',
];

describe('CheckoutRouter limits on creating Stripe checkout sessions', () => {
  const previousCreditPackPrice = process.env.CREDIT_PACK_PRICE_ID;

  beforeAll(() => {
    process.env.CREDIT_PACK_PRICE_ID = 'price_credit_pack';
  });

  afterAll(() => {
    process.env.CREDIT_PACK_PRICE_ID = previousCreditPackPrice;
  });

  it.each([...PASS_ROUTES, ...SIGNED_IN_ROUTES])(
    'POST %s answers normally up to 10 a minute, then 429',
    async (path) => {
      const server = await startProbeServer(CheckoutRouter());
      try {
        await expectLimitedAfter(server.url, post(path), 10, 'createSession');
      } finally {
        await server.close();
      }
    }
  );

  it('shares one per-network budget across the three pass checkouts', async () => {
    const server = await startProbeServer(CheckoutRouter());
    try {
      await sendTimes(server.url, post(PASS_ROUTES[0]), 10);
      const [semester] = await sendTimes(server.url, post(PASS_ROUTES[2]), 1);
      expect(semester.status).toBe(429);
    } finally {
      await server.close();
    }
  });

  it('shares one pass checkout budget across accounts on one network', async () => {
    const server = await startProbeServer(CheckoutRouter());
    try {
      await sendTimes(server.url, asOwner(post(PASS_ROUTES[0]), 1), 10);
      const [other] = await sendTimes(
        server.url,
        asOwner(post(PASS_ROUTES[0]), 2),
        1
      );
      expect(other.status).toBe(429);
    } finally {
      await server.close();
    }
  });

  it('shares one signed-in budget across credit-pack and unlimited', async () => {
    const server = await startProbeServer(CheckoutRouter());
    try {
      await sendTimes(server.url, asOwner(post(SIGNED_IN_ROUTES[0]), 1), 10);
      const [unlimited] = await sendTimes(
        server.url,
        asOwner(post(SIGNED_IN_ROUTES[1]), 1),
        1
      );
      expect(unlimited.status).toBe(429);
    } finally {
      await server.close();
    }
  });

  it('keeps a separate signed-in budget for another account', async () => {
    const server = await startProbeServer(CheckoutRouter());
    try {
      await sendTimes(server.url, asOwner(post(SIGNED_IN_ROUTES[0]), 1), 11);
      const [other] = await sendTimes(
        server.url,
        asOwner(post(SIGNED_IN_ROUTES[1]), 2),
        1
      );
      expect(other).toEqual({
        status: 200,
        body: { reached: 'createSession' },
      });
    } finally {
      await server.close();
    }
  });
});
