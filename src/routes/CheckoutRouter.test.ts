import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { clearResolvedPriceIdCache } from '../services/StripePriceResolver';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { createConnectorClaim } from '../lib/mcp/connectorClaim';

const mockStripeCreate = vi.fn();
const mockStripeRetrieve = vi.fn();
const mockPriceRetrieve = vi.fn();
const mockPriceList = vi.fn();
const mockSubscriptionList = vi.fn().mockResolvedValue({ data: [] });

vi.mock('./middleware/ipRateLimit', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { ipRateLimit: () => passThrough };
});

vi.mock('../lib/integrations/stripe', () => ({
  isDeveloperTierProduct: async () => false,
  extractProductId: () => 'prod_pro',
  getStripe: vi.fn().mockReturnValue({
    checkout: {
      sessions: { create: mockStripeCreate, retrieve: mockStripeRetrieve },
    },
    prices: { retrieve: mockPriceRetrieve, list: mockPriceList },
    subscriptions: { list: mockSubscriptionList },
    customers: {
      list: vi.fn().mockResolvedValue({ data: [] }),
      search: vi.fn().mockResolvedValue({ data: [] }),
      create: vi.fn().mockResolvedValue({ id: 'cus_router_created' }),
      del: vi.fn().mockResolvedValue({ deleted: true }),
    },
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const middleware = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    res.locals.email = 'test@example.com';
    next();
  };
  return { __esModule: true, default: middleware };
});

let mockOptionalOwner: number | undefined;
let mockOptionalEmail: string | undefined;

// The duplicate-purchase guard reads what the caller already owns, so the
// router now touches the database on every authenticated checkout.
let mockHeldPatreon = false;
let mockHeldSubscriber = false;
let mockHeldPass: {
  kind: string;
  expires_at: Date;
  stripe_payment_intent_id: string;
} | null = null;

vi.mock('../data_layer', () => ({ getDatabase: () => ({}) }));
vi.mock('../lib/subscriptions/payerAddressProof', () => ({
  payerAddressIsProven: async () => true,
}));

vi.mock('../lib/misc/hashToken', () => ({
  default: (value: string) => `hashed:${value}`,
}));

vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: class {
    async getById() {
      return { email: 'test@example.com', patreon: mockHeldPatreon };
    }
    async getStripeCustomerId() {
      return 'cus_router_test';
    }
    async claimStripeCustomerId(_id: number, candidate: string) {
      return candidate;
    }
  },
}));

vi.mock('../data_layer/UserPassRepository', () => ({
  __esModule: true,
  default: class {
    async findActive() {
      return mockHeldPass;
    }
    async findActivePasses() {
      return mockHeldPass == null
        ? []
        : [{ kind: mockHeldPass.kind, expiresAt: mockHeldPass.expires_at }];
    }
  },
}));

vi.mock('../services/AuthenticationService', () => ({
  __esModule: true,
  default: class {
    async holdsUnprovenPlan() {
      return false;
    }
    async getIsSubscriber() {
      return mockHeldSubscriber;
    }
  },
}));

vi.mock('./middleware/optionalAuthMiddleware', () => ({
  optionalAuthMiddleware: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (mockOptionalOwner != null) res.locals.owner = mockOptionalOwner;
    if (mockOptionalEmail != null) res.locals.email = mockOptionalEmail;
    next();
  },
}));

async function buildServer() {
  const { default: CheckoutRouter } = await import('./CheckoutRouter');
  const app = express();
  app.use(defaultJsonBody());
  app.use(CheckoutRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('CheckoutRouter — pass routes', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    mockStripeCreate.mockReset();
    delete process.env.PASS_24H_PRICE_ID;
    delete process.env.PASS_7D_PRICE_ID;
    delete process.env.PASS_120D_PRICE_ID;
    mockOptionalOwner = undefined;
    mockOptionalEmail = undefined;
    mockHeldPatreon = false;
    mockHeldSubscriber = false;
    mockHeldPass = null;
  });

  describe('duplicate-purchase guard', () => {
    beforeEach(() => {
      process.env.PASS_24H_PRICE_ID = 'price_24h_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/should-not-be-reached',
      });
    });

    it('answers 409 when a pass holder buys a second pass', async () => {
      mockOptionalOwner = 42;
      mockHeldPass = {
        kind: '7d',
        expires_at: new Date('2026-10-08T00:00:00.000Z'),
        stripe_payment_intent_id: 'pi_stripe',
      };

      const res = await fetch(`${url}/api/checkout/pass/24h`, {
        method: 'POST',
      });

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        code: 'pass_still_active',
        message:
          'Your pass is still running. Buy the next one when it runs out.',
        expiresAt: '2026-10-08T00:00:00.000Z',
      });
      expect(mockStripeCreate).not.toHaveBeenCalled();
    });

    it('answers 409 when a subscriber buys Pro again', async () => {
      mockHeldSubscriber = true;

      const res = await fetch(`${url}/api/checkout/unlimited`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ interval: 'month' }),
      });

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('already_subscribed');
      expect(mockStripeCreate).not.toHaveBeenCalled();
    });

    it('still lets an anonymous caller buy a pass', async () => {
      mockHeldSubscriber = true;

      const res = await fetch(`${url}/api/checkout/pass/24h`, {
        method: 'POST',
      });

      expect(res.status).toBe(200);
      expect(mockStripeCreate).toHaveBeenCalled();
    });
  });

  describe('POST /api/checkout/pass/24h', () => {
    it('reuses the account customer for an authenticated buyer', async () => {
      process.env.PASS_24H_PRICE_ID = 'price_24h_test';
      mockOptionalOwner = 42;
      mockOptionalEmail = 'test@example.com';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/24h-auth',
      });

      const res = await fetch(`${url}/api/checkout/pass/24h`, {
        method: 'POST',
      });

      expect(res.status).toBe(200);
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'cus_router_test',
          customer_email: undefined,
        })
      );
    });

    it('returns 503 when PASS_24H_PRICE_ID env var is not set', async () => {
      const res = await fetch(`${url}/api/checkout/pass/24h`, {
        method: 'POST',
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.message).toBe('Day Pass is not available right now.');
    });

    it('returns checkout url for anonymous user (no auth cookie)', async () => {
      process.env.PASS_24H_PRICE_ID = 'price_24h_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/24h',
      });

      const res = await fetch(`${url}/api/checkout/pass/24h`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.url).toBe('https://checkout.stripe.com/24h');
    });

    it('anonymous mode sets pass_anonymous=1 in metadata and session-id success_url', async () => {
      process.env.PASS_24H_PRICE_ID = 'price_24h_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/24h',
      });

      await fetch(`${url}/api/checkout/pass/24h`, { method: 'POST' });
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            pass_kind: '24h',
            pass_anonymous: '1',
          }),
          success_url: expect.stringContaining('{CHECKOUT_SESSION_ID}'),
        })
      );
    });

    it('authenticated mode sets user_id in metadata', async () => {
      process.env.PASS_24H_PRICE_ID = 'price_24h_test';
      mockOptionalOwner = 42;
      mockOptionalEmail = 'test@example.com';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/24h-auth',
      });

      const res = await fetch(`${url}/api/checkout/pass/24h`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            user_id: '42',
            pass_kind: '24h',
          }),
        })
      );
    });

    it('passes pass_kind=24h in session metadata', async () => {
      process.env.PASS_24H_PRICE_ID = 'price_24h_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/24h',
      });

      await fetch(`${url}/api/checkout/pass/24h`, { method: 'POST' });
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ pass_kind: '24h' }),
        })
      );
    });
  });

  describe('POST /api/checkout/pass/7d', () => {
    it('returns 503 when PASS_7D_PRICE_ID env var is not set', async () => {
      const res = await fetch(`${url}/api/checkout/pass/7d`, {
        method: 'POST',
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.message).toBe('Week Pass is not available right now.');
    });

    it('returns checkout url when env var is set', async () => {
      process.env.PASS_7D_PRICE_ID = 'price_7d_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/7d',
      });

      const res = await fetch(`${url}/api/checkout/pass/7d`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.url).toBe('https://checkout.stripe.com/7d');
    });

    it('passes pass_kind=7d in session metadata', async () => {
      process.env.PASS_7D_PRICE_ID = 'price_7d_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/7d',
      });

      await fetch(`${url}/api/checkout/pass/7d`, { method: 'POST' });
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ pass_kind: '7d' }),
        })
      );
    });
  });

  describe('POST /api/checkout/pass/120d', () => {
    it('returns 503 when PASS_120D_PRICE_ID env var is not set', async () => {
      const res = await fetch(`${url}/api/checkout/pass/120d`, {
        method: 'POST',
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.message).toBe('Semester Pass is not available right now.');
    });

    it('returns checkout url when env var is set', async () => {
      process.env.PASS_120D_PRICE_ID = 'price_120d_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/120d',
      });

      const res = await fetch(`${url}/api/checkout/pass/120d`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.url).toBe('https://checkout.stripe.com/120d');
    });

    it('passes pass_kind=120d in session metadata', async () => {
      process.env.PASS_120D_PRICE_ID = 'price_120d_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/120d',
      });

      await fetch(`${url}/api/checkout/pass/120d`, { method: 'POST' });
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ pass_kind: '120d' }),
        })
      );
    });

    describe('renewing a Semester Pass', () => {
      const DAY_MS = 24 * 60 * 60 * 1000;
      const semesterPassEndingIn = (days: number) => ({
        kind: '120d',
        expires_at: new Date(Date.now() + days * DAY_MS),
        stripe_payment_intent_id: 'pi_first_semester',
      });

      beforeEach(() => {
        process.env.PASS_120D_PRICE_ID = 'price_120d_test';
        process.env.PASS_24H_PRICE_ID = 'price_24h_test';
        mockStripeCreate.mockResolvedValue({
          url: 'https://checkout.stripe.com/120d-renewal',
        });
        mockOptionalOwner = 42;
      });

      it('opens checkout for a holder in the final week, tagged with the renewal surface', async () => {
        mockHeldPass = semesterPassEndingIn(5);

        const res = await fetch(`${url}/api/checkout/pass/120d`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ surface: 'semester-renewal' }),
        });

        expect(res.status).toBe(200);
        expect(mockStripeCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              pass_kind: '120d',
              user_id: '42',
              surface: 'semester-renewal',
            }),
          })
        );
      });

      it('answers 409 to a holder with more than a week left', async () => {
        mockHeldPass = semesterPassEndingIn(20);

        const res = await fetch(`${url}/api/checkout/pass/120d`, {
          method: 'POST',
        });

        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe('pass_still_active');
        expect(mockStripeCreate).not.toHaveBeenCalled();
      });

      it('keeps the Day Pass blocked for a holder in the final week', async () => {
        mockHeldPass = semesterPassEndingIn(5);

        const res = await fetch(`${url}/api/checkout/pass/24h`, {
          method: 'POST',
        });

        expect(res.status).toBe(409);
        expect(mockStripeCreate).not.toHaveBeenCalled();
      });
    });

    it('uses the PASS_120D_PRICE_ID as the checkout line item', async () => {
      process.env.PASS_120D_PRICE_ID = 'price_120d_test';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/120d',
      });

      await fetch(`${url}/api/checkout/pass/120d`, { method: 'POST' });
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          line_items: [{ price: 'price_120d_test', quantity: 1 }],
        })
      );
    });
  });

  describe('GET /api/pricing', () => {
    it('responds 200 with a passes object', async () => {
      const res = await fetch(`${url}/api/pricing`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveProperty('passes');
      expect(typeof body.passes).toBe('object');
    });

    it('sets a public, cacheable Cache-Control header', async () => {
      const res = await fetch(`${url}/api/pricing`);
      const cacheControl = res.headers.get('cache-control');
      expect(cacheControl).toContain('public');
      expect(cacheControl).toContain('max-age=');
    });

    it('omits passes when Stripe amounts cannot be resolved', async () => {
      const res = await fetch(`${url}/api/pricing`);
      const body = await res.json();
      expect(body.passes).toEqual({});
    });
  });

  describe('the signed-in buyer marker', () => {
    const secret = process.env.SECRET;
    const passRoutes = [
      ['24h', 'PASS_24H_PRICE_ID'],
      ['7d', 'PASS_7D_PRICE_ID'],
      ['120d', 'PASS_120D_PRICE_ID'],
    ] as const;

    const buyPass = async (
      kind: string,
      body: Record<string, unknown> = {}
    ) => {
      const res = await fetch(`${url}/api/checkout/pass/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return mockStripeCreate.mock.calls[0][0].metadata as Record<
        string,
        string
      >;
    };

    beforeEach(() => {
      process.env.SECRET = 'test-secret';
      mockStripeCreate.mockResolvedValue({
        url: 'https://checkout.stripe.com/marker',
      });
    });

    afterAll(() => {
      if (secret == null) {
        delete process.env.SECRET;
      } else {
        process.env.SECRET = secret;
      }
    });

    it.each(passRoutes)(
      'marks a %s pass bought from a signed-in session',
      async (kind, priceEnv) => {
        process.env[priceEnv] = `price_${kind}_test`;
        mockOptionalOwner = 42;
        mockOptionalEmail = 'test@example.com';

        const metadata = await buyPass(kind);

        expect(metadata.user_id).toBe('42');
        expect(metadata.pass_buyer_authenticated).toBe('1');
      }
    );

    it.each(passRoutes)(
      'leaves a signed-out %s pass from a connector claim unmarked',
      async (kind, priceEnv) => {
        process.env[priceEnv] = `price_${kind}_test`;

        const metadata = await buyPass(kind, {
          claim_uid: createConnectorClaim(42),
        });

        expect(metadata.user_id).toBe('42');
        expect(metadata).not.toHaveProperty('pass_buyer_authenticated');
        expect(metadata).not.toHaveProperty('pass_anonymous');
      }
    );

    it.each(passRoutes)(
      'leaves an anonymous %s pass unmarked',
      async (kind, priceEnv) => {
        process.env[priceEnv] = `price_${kind}_test`;

        const metadata = await buyPass(kind);

        expect(metadata.pass_anonymous).toBe('1');
        expect(metadata).not.toHaveProperty('user_id');
        expect(metadata).not.toHaveProperty('pass_buyer_authenticated');
      }
    );

    it.each(passRoutes)(
      'marks a %s pass for the session account when the browser also carries a claim',
      async (kind, priceEnv) => {
        process.env[priceEnv] = `price_${kind}_test`;
        mockOptionalOwner = 7;
        mockOptionalEmail = 'browser@example.com';

        const metadata = await buyPass(kind, {
          claim_uid: createConnectorClaim(42),
        });

        expect(metadata.user_id).toBe('7');
        expect(metadata.pass_buyer_authenticated).toBe('1');
      }
    );
  });
});

describe('CheckoutRouter — Auto Sync is not sold', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    process.env.AUTO_SYNC_PRICE_ID = 'price_auto_sync_test';
    ({ server, url } = await buildServer());
  });

  afterAll(() => {
    delete process.env.AUTO_SYNC_PRICE_ID;
    server.close();
  });

  beforeEach(() => {
    mockStripeCreate.mockReset();
    mockPriceRetrieve.mockReset();
  });

  it.each([
    ['POST', '/api/checkout/auto-sync'],
    ['GET', '/api/checkout/auto-sync/price'],
  ])(
    'answers %s %s with 404 even with a price configured',
    async (method, path) => {
      const res = await fetch(`${url}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });

      expect(res.status).toBe(404);
      expect(mockStripeCreate).not.toHaveBeenCalled();
      expect(mockPriceRetrieve).not.toHaveBeenCalled();
    }
  );
});

describe('CheckoutRouter — the Day Pass credit offer is retired', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    mockStripeCreate.mockReset();
    mockStripeRetrieve.mockReset();
  });

  it.each(['GET', 'POST'])(
    'answers a signed-in %s for the offer with 404 and opens no checkout',
    async (method) => {
      const res = await fetch(`${url}/api/checkout/pass/120d/day-pass-credit`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });

      expect(res.status).toBe(404);
      expect(mockStripeCreate).not.toHaveBeenCalled();
      expect(mockStripeRetrieve).not.toHaveBeenCalled();
    }
  );
});

describe('CheckoutRouter — GET /api/checkout/receipt', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    mockStripeRetrieve.mockReset();
    mockOptionalOwner = undefined;
    mockOptionalEmail = undefined;
  });

  it('returns the receipt for an anonymous pass session without a login', async () => {
    mockStripeRetrieve.mockResolvedValue({
      id: 'cs_test_a1B2c3D4e5F6g7',
      payment_status: 'paid',
      amount_total: 600,
      currency: 'usd',
      mode: 'payment',
      metadata: { pass_anonymous: '1', pass_kind: '24h' },
    });

    const res = await fetch(
      `${url}/api/checkout/receipt?session_id=cs_test_a1B2c3D4e5F6g7`
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      amount: 600,
      currency: 'USD',
      kind: 'pass_24h',
      anonymous: true,
      transactionId:
        'f47ba2f709f4243aa429974c3d9193d8c6eb835308482591e4cc66b5fb37ecf8',
    });
    expect(mockStripeRetrieve).toHaveBeenCalledWith('cs_test_a1B2c3D4e5F6g7');
  });

  it('hides another user\u2019s session as 404', async () => {
    mockOptionalOwner = 7;
    mockStripeRetrieve.mockResolvedValue({
      id: 'cs_test_a1B2c3D4e5F6g7',
      payment_status: 'paid',
      amount_total: 2900,
      currency: 'usd',
      mode: 'payment',
      metadata: { user_id: '42', pass_kind: '120d' },
    });

    const res = await fetch(
      `${url}/api/checkout/receipt?session_id=cs_test_a1B2c3D4e5F6g7`
    );

    expect(res.status).toBe(404);
  });

  it('rejects a malformed session id with 400 and never calls Stripe', async () => {
    const res = await fetch(`${url}/api/checkout/receipt?session_id=nope`);

    expect(res.status).toBe(400);
    expect(mockStripeRetrieve).not.toHaveBeenCalled();
  });

  it('answers 404 when Stripe refuses the session id as invalid', async () => {
    mockStripeRetrieve.mockRejectedValue(
      Object.assign(new Error('Invalid string'), {
        type: 'StripeInvalidRequestError',
        param: 'session',
      })
    );

    const res = await fetch(
      `${url}/api/checkout/receipt?session_id=cs_test_${'a'.repeat(70)}`
    );

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      message: 'No receipt for this session',
    });
  });
});

describe('CheckoutRouter — Pro prices with no pricing flag row', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    mockStripeCreate.mockReset();
    mockPriceList.mockReset();
    mockOptionalOwner = undefined;
    mockHeldPatreon = false;
    mockHeldSubscriber = false;
    mockHeldPass = null;
    clearResolvedPriceIdCache();
  });

  it.each(['24h', '7d', '120d'])(
    'sells a %s pass holder moving to Pro the v2 price',
    async (kind) => {
      mockHeldPass = {
        kind,
        expires_at: new Date('2026-11-08T00:00:00.000Z'),
        stripe_payment_intent_id: 'pi_stripe',
      };
      mockPriceList.mockResolvedValue({ data: [{ id: 'price_v2_monthly' }] });
      mockStripeCreate.mockResolvedValue({
        id: 'cs_v2',
        url: 'https://checkout.stripe.com/v2',
      });

      const res = await fetch(`${url}/api/checkout/unlimited`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ interval: 'month' }),
      });

      expect(res.status).toBe(200);
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          line_items: [{ price: 'price_v2_monthly', quantity: 1 }],
        })
      );
    }
  );

  it.each([
    ['month', 'v2_monthly', 'price_v2_monthly'],
    ['year', 'v2_annual', 'price_v2_annual'],
  ])(
    'sells a new %s checkout at the v2 price',
    async (interval, lookupKey, priceId) => {
      mockPriceList.mockResolvedValue({ data: [{ id: priceId }] });
      mockStripeCreate.mockResolvedValue({
        id: 'cs_v2',
        url: 'https://checkout.stripe.com/v2',
      });

      const res = await fetch(`${url}/api/checkout/unlimited`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ interval }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        url: 'https://checkout.stripe.com/v2',
      });
      expect(mockPriceList).toHaveBeenCalledWith({
        lookup_keys: [lookupKey],
        active: true,
        limit: 1,
      });
      expect(mockStripeCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          line_items: [{ price: priceId, quantity: 1 }],
          metadata: expect.objectContaining({ cohort: 'v2', interval }),
        })
      );
    }
  );

  it('quotes v2 prices on GET /api/checkout/prices', async () => {
    const res = await fetch(`${url}/api/checkout/prices`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      cohort: 'v2',
      legacy: false,
      monthly: { cents: 799 },
      annual: { cents: 6400 },
      lockInDeadline: null,
    });
  });
});
