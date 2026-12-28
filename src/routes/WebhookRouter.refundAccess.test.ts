import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

const stripeApi = vi.hoisted(() => ({
  sessionsList: vi.fn(),
  sessionsRetrieve: vi.fn(),
  customersRetrieve: vi.fn(),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: vi.fn() }),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/integrations/stripe', async () => {
  const actual = await vi.importActual<
    typeof import('../lib/integrations/stripe')
  >('../lib/integrations/stripe');
  const { default: RealStripe } = await vi.importActual<{
    default: typeof Stripe;
  }>('stripe');
  const verifier = new RealStripe('sk_test_fake_key_for_refund_tests');
  const client = {
    webhooks: verifier.webhooks,
    checkout: {
      sessions: {
        list: stripeApi.sessionsList,
        retrieve: stripeApi.sessionsRetrieve,
      },
    },
    customers: { retrieve: stripeApi.customersRetrieve },
  };
  return { ...actual, getStripe: () => client };
});

import http from 'node:http';
import { inspect } from 'node:util';
import type { AddressInfo } from 'node:net';
import express from 'express';
import knex from 'knex';
import Stripe from 'stripe';

import WebhooksRouter from './WebhookRouter';

const ENDPOINT_SECRET = 'whsec_fake_secret_for_refund_tests_only';
const LIFETIME_PRICE = 'price_lifetime_test';
const DAY_MS = 24 * 60 * 60 * 1000;

const LIFETIME_EMAIL = 'lifetime.buyer@example.invalid';
const LIFETIME_CUSTOMER = 'cus_LifetimeBuyerTest1';
const LIFETIME_INTENT = 'pi_lifetime_test';
const PASS_INTENT = 'pi_pass_test';
const SUBSCRIPTION_INTENT = 'pi_invoice_test';

const LIFETIME_USER = 1;
const PASS_USER = 2;
const SUBSCRIBER = 3;
const FREE_USER = 4;

const signer = new Stripe('sk_test_fake_key_for_refund_tests');

let eventCounter = 0;
const signedEvent = (type: string, object: Record<string, unknown>) => {
  eventCounter += 1;
  const payload = JSON.stringify({
    id: `evt_refund_${eventCounter}`,
    object: 'event',
    type,
    data: { object },
  });
  return {
    payload,
    signature: signer.webhooks.generateTestHeaderString({
      payload,
      secret: ENDPOINT_SECRET,
    }),
  };
};

const chargeRefunded = (overrides: Record<string, unknown> = {}) =>
  signedEvent('charge.refunded', {
    id: 'ch_test',
    object: 'charge',
    amount: 9600,
    amount_refunded: 9600,
    refunded: true,
    payment_intent: LIFETIME_INTENT,
    customer: LIFETIME_CUSTOMER,
    billing_details: { email: LIFETIME_EMAIL },
    receipt_email: null,
    metadata: {},
    ...overrides,
  });

const disputeClosed = (status: string, paymentIntent: string) =>
  signedEvent('charge.dispute.closed', {
    id: 'dp_test',
    object: 'dispute',
    amount: 9600,
    status,
    payment_intent: paymentIntent,
  });

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.integer('id').primary();
    t.string('email');
    t.boolean('patreon').defaultTo(false);
    t.boolean('ankify_access').defaultTo(false);
    t.boolean('email_verified').defaultTo(true);
    t.string('stripe_customer_id');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active');
    t.string('stripe_product_id');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('stripe_payment_intent_id');
  });
  await db.schema.createTable('anonymous_passes', (t) => {
    t.increments('id');
    t.string('stripe_session_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('payment_intent_id');
    t.integer('claimed_by_user_id');
    t.string('buyer_email_hash');
    t.timestamp('activated_at');
  });
  await db.schema.createTable('refunded_payment_intents', (t) => {
    t.string('payment_intent_id').primary();
    t.timestamp('refunded_at');
  });
  await db.schema.createTable('ai_credit_grants', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('source');
    t.integer('amount_credits');
    t.timestamp('expires_at');
    t.string('stripe_session_id');
    t.string('payment_intent_id');
    t.integer('refunded_cents').defaultTo(0);
    t.timestamp('reversed_at');
  });
  await db.schema.createTable('lifetime_grants', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('payment_intent_id');
    t.boolean('held_before');
    t.timestamp('granted_at').defaultTo(db.fn.now());
    t.timestamp('reversed_at');
    t.unique(['payment_intent_id', 'user_id']);
  });
  await db.schema.createTable('user_visible_errors', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('surface');
    t.string('code');
    t.text('context');
    t.timestamp('occurred_at').defaultTo(db.fn.now());
  });

  await db('users').insert([
    {
      id: LIFETIME_USER,
      email: LIFETIME_EMAIL,
      patreon: false,
      stripe_customer_id: LIFETIME_CUSTOMER,
    },
    { id: PASS_USER, email: 'pass.buyer@example.invalid' },
    {
      id: SUBSCRIBER,
      email: 'subscriber@example.invalid',
      stripe_customer_id: 'cus_SubscriberTest1',
    },
    { id: FREE_USER, email: 'free@example.invalid' },
  ]);
  await db('subscriptions').insert({
    email: 'subscriber@example.invalid',
    active: true,
    stripe_product_id: 'prod_monthly',
  });
  await db('user_passes').insert({
    user_id: PASS_USER,
    kind: '7d',
    expires_at: new Date(Date.now() + 7 * DAY_MS),
    stripe_payment_intent_id: PASS_INTENT,
  });
  return db;
}

const lifetimeSession = {
  id: 'cs_lifetime_test',
  object: 'checkout.session',
  mode: 'payment',
  payment_intent: LIFETIME_INTENT,
  customer: LIFETIME_CUSTOMER,
  customer_details: { email: LIFETIME_EMAIL },
  metadata: {},
};

const patreonOf = async (userId: number) =>
  Boolean(
    (await holder.db!('users').where({ id: userId }).first('patreon')).patreon
  );

const passRunning = async () => {
  const row = await holder.db!('user_passes')
    .where({ stripe_payment_intent_id: PASS_INTENT })
    .first('expires_at');
  return new Date(row.expires_at).getTime() > Date.now();
};

const subscriptionActive = async () =>
  Boolean(
    (
      await holder.db!('subscriptions')
        .where({ email: 'subscriber@example.invalid' })
        .first('active')
    ).active
  );

const reversalStatuses = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls
    .filter((args) => args[0] === 'lifetime.reversal')
    .map((args) => (args[1] as { status: string }).status);

const sessionLookupsByIntent = () =>
  stripeApi.sessionsList.mock.calls.filter(
    (args) => (args[0] as { payment_intent?: string }).payment_intent != null
  ).length;

const checkoutCompleted = (overrides: Record<string, unknown> = {}) =>
  signedEvent('checkout.session.completed', {
    ...lifetimeSession,
    amount_total: 9600,
    currency: 'usd',
    payment_status: 'paid',
    ...overrides,
  });

const forgetLifetimeGrants = async () => {
  await holder.db!('lifetime_grants').delete();
};

const grantLifetimeByHand = async (userId: number) => {
  await holder.db!('users').where({ id: userId }).update({ patreon: true });
};

const reviewReasons = async () =>
  (await opsErrors()).map((row) => ({
    code: row.code,
    review_reason: (JSON.parse(row.context) as { review_reason: string | null })
      .review_reason,
  }));

const opsErrors = async () =>
  (await holder.db!('user_visible_errors').select('code', 'context')).map(
    (row: { code: string; context: string }) => ({
      code: row.code,
      context: row.context,
    })
  );

const loggedLines = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((args) => inspect(args, { depth: null })).join('\n');

describe('Stripe refunds and lost disputes end lifetime and pass access', () => {
  let server: http.Server;
  let baseUrl: string;
  let infoSpy: { mock: { calls: unknown[][] } };
  const previous = {
    secret: process.env.STRIPE_ENDPOINT_SECRET,
    priceIds: process.env.LIFETIME_PRICE_IDS,
    hashing: process.env.THE_HASHING_SECRET,
  };

  const post = async ({
    payload,
    signature,
  }: {
    payload: string;
    signature: string;
  }) => {
    const response = await fetch(`${baseUrl}/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signature,
      },
      body: payload,
    });
    return response.status;
  };

  beforeAll(() => {
    process.env.STRIPE_ENDPOINT_SECRET = ENDPOINT_SECRET;
    process.env.LIFETIME_PRICE_IDS = LIFETIME_PRICE;
    process.env.THE_HASHING_SECRET = 'refund-access-test-secret';
  });

  afterAll(() => {
    process.env.STRIPE_ENDPOINT_SECRET = previous.secret;
    process.env.LIFETIME_PRICE_IDS = previous.priceIds;
    process.env.THE_HASHING_SECRET = previous.hashing;
  });

  beforeEach(async () => {
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    stripeApi.sessionsList.mockImplementation(
      async (params: { payment_intent: string }) => ({
        data:
          params.payment_intent === LIFETIME_INTENT ? [lifetimeSession] : [],
      })
    );
    stripeApi.sessionsRetrieve.mockResolvedValue({
      ...lifetimeSession,
      line_items: {
        data: [{ price: { id: LIFETIME_PRICE, product: 'prod_lifetime' } }],
      },
    });
    stripeApi.customersRetrieve.mockResolvedValue({
      id: LIFETIME_CUSTOMER,
      object: 'customer',
      email: LIFETIME_EMAIL,
    });
    holder.db = await makeDatabase();
    const app = express();
    app.use(WebhooksRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(await post(checkoutCompleted())).toBe(200);
    expect(await patreonOf(LIFETIME_USER)).toBe(true);
    vi.mocked(console.info).mockClear();
    stripeApi.sessionsList.mockClear();
    stripeApi.sessionsRetrieve.mockClear();
    stripeApi.customersRetrieve.mockClear();
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await holder.db!.destroy();
    vi.restoreAllMocks();
    stripeApi.sessionsList.mockReset();
    stripeApi.sessionsRetrieve.mockReset();
    stripeApi.customersRetrieve.mockReset();
  });

  describe('lifetime', () => {
    it('ends lifetime access bought only through Stripe when its charge is fully refunded', async () => {
      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
      expect(reversalStatuses(infoSpy)).toEqual(['ended']);
      expect(await opsErrors()).toEqual([]);
    });

    it('ends lifetime access once refunds add up to the whole charge', async () => {
      const status = await post(
        chargeRefunded({ refunded: false, amount_refunded: 9600 })
      );

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
    });

    it('keeps lifetime access on a partial refund, without asking Stripe', async () => {
      const status = await post(
        chargeRefunded({ refunded: false, amount_refunded: 4800 })
      );

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(stripeApi.sessionsList).not.toHaveBeenCalled();
    });

    it('ends lifetime access when a dispute on the lifetime charge is lost', async () => {
      const status = await post(disputeClosed('lost', LIFETIME_INTENT));

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
    });

    it.each(['won', 'warning_closed', 'needs_response', 'under_review'])(
      'keeps lifetime access when a dispute closes %s',
      async (disputeStatus) => {
        const status = await post(
          disputeClosed(disputeStatus, LIFETIME_INTENT)
        );

        expect(status).toBe(200);
        expect(await patreonOf(LIFETIME_USER)).toBe(true);
        expect(stripeApi.sessionsList).not.toHaveBeenCalled();
      }
    );

    it('treats a redelivered refund as a no-op', async () => {
      const event = chargeRefunded();

      const first = await post(event);
      const second = await post(event);

      expect([first, second]).toEqual([200, 200]);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
      expect(reversalStatuses(infoSpy)).toEqual(['ended', 'already_ended']);
      expect(sessionLookupsByIntent()).toBe(0);
    });

    it('treats a redelivered lost dispute as a no-op', async () => {
      const event = disputeClosed('lost', LIFETIME_INTENT);

      const first = await post(event);
      const second = await post(event);

      expect([first, second]).toEqual([200, 200]);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
      expect(reversalStatuses(infoSpy)).toEqual(['ended', 'already_ended']);
    });

    it('keeps hand-granted lifetime access when the refunded session is not a lifetime product', async () => {
      await forgetLifetimeGrants();
      stripeApi.sessionsRetrieve.mockResolvedValue({
        ...lifetimeSession,
        line_items: {
          data: [{ price: { id: 'price_other', product: 'prod_other' } }],
        },
      });

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(reversalStatuses(infoSpy)).toEqual(['not_lifetime']);
      expect(await opsErrors()).toEqual([]);
    });

    it('keeps lifetime access when a different charge of the same buyer is refunded', async () => {
      const status = await post(
        chargeRefunded({ payment_intent: 'pi_some_other_payment' })
      );

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
    });

    it('logs no Stripe customer id or email while ending lifetime access', async () => {
      await post(chargeRefunded());

      const logged = loggedLines(infoSpy);
      expect(logged).toContain('lifetime.reversal');
      expect(logged).not.toContain(LIFETIME_CUSTOMER);
      expect(logged).not.toContain(LIFETIME_EMAIL);
      expect(logged).not.toContain(LIFETIME_INTENT);
    });

    it('answers 500 so Stripe retries when Stripe cannot be read, and flags the retry for review', async () => {
      await forgetLifetimeGrants();
      const event = chargeRefunded();
      stripeApi.sessionsList.mockRejectedValueOnce(new Error('stripe down'));

      const failed = await post(event);
      const retried = await post(event);

      expect([failed, retried]).toEqual([500, 200]);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'no_grant_record',
        },
      ]);
    });
  });

  describe('lifetime payer identity', () => {
    it('ends only the paying account when the Stripe customer email now names another account', async () => {
      await holder.db!('users').insert({
        id: 5,
        email: 'someone.else@example.invalid',
        patreon: true,
      });
      stripeApi.customersRetrieve.mockResolvedValue({
        id: LIFETIME_CUSTOMER,
        object: 'customer',
        email: 'someone.else@example.invalid',
      });

      const status = await post(disputeClosed('lost', LIFETIME_INTENT));

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
      expect(await patreonOf(5)).toBe(true);
    });

    it('ends the account the payment unlocked even after its email changed', async () => {
      await holder.db!('users')
        .where({ id: LIFETIME_USER })
        .update({ email: 'renamed@example.invalid' });

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
    });

    it('ends the account a guest checkout unlocked', async () => {
      await holder.db!('users')
        .where({ id: LIFETIME_USER })
        .update({ patreon: false });
      await forgetLifetimeGrants();
      expect(await post(checkoutCompleted({ customer: null }))).toBe(200);

      const status = await post(chargeRefunded({ customer: null }));

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
    });

    it('reports a lost lifetime dispute that matches no account', async () => {
      await holder.db!('users').where({ id: LIFETIME_USER }).delete();
      await forgetLifetimeGrants();

      const status = await post(disputeClosed('lost', LIFETIME_INTENT));

      expect(status).toBe(200);
      expect(reversalStatuses(infoSpy)).toEqual(['no_account']);
      expect(await opsErrors()).toEqual([
        expect.objectContaining({ code: 'lifetime_reversal_no_account' }),
      ]);
    });

    it('puts no Stripe customer id, email or raw payment intent in the review record', async () => {
      await forgetLifetimeGrants();

      await post(chargeRefunded());

      const recorded = JSON.stringify(await opsErrors());
      expect(recorded).toContain('lifetime_reversal_needs_review');
      expect(recorded).not.toContain(LIFETIME_CUSTOMER);
      expect(recorded).not.toContain(LIFETIME_EMAIL);
      expect(recorded).not.toContain(LIFETIME_INTENT);
    });
  });

  describe('lifetime from a source other than this payment', () => {
    it('keeps access and records a review when a Patreon-era account also bought through Stripe', async () => {
      await holder.db!('users')
        .where({ id: LIFETIME_USER })
        .update({ patreon: false });
      await forgetLifetimeGrants();
      await grantLifetimeByHand(LIFETIME_USER);
      expect(await post(checkoutCompleted())).toBe(200);

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'held_before_purchase',
        },
      ]);
    });

    it('keeps access and records a review when lifetime was granted by hand', async () => {
      await forgetLifetimeGrants();
      await grantLifetimeByHand(LIFETIME_USER);

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'no_grant_record',
        },
      ]);
    });

    it('keeps access and records a review when a lost dispute names no payer and no grant was recorded', async () => {
      await forgetLifetimeGrants();

      const status = await post(disputeClosed('lost', LIFETIME_INTENT));

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'no_grant_record',
        },
      ]);
    });

    it('keeps access and records a review when another unrefunded lifetime payment covers the account', async () => {
      await holder.db!('lifetime_grants').insert({
        user_id: LIFETIME_USER,
        payment_intent_id: 'pi_lifetime_second',
        held_before: false,
      });

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'other_lifetime_payment',
        },
      ]);
    });
  });

  describe('lifetime from a second source the webhook recorded', () => {
    const handCheckout = () =>
      checkoutCompleted({ id: 'cs_lifetime_no_intent', payment_intent: null });

    it('records a grant row when a lifetime checkout took no payment intent', async () => {
      await holder.db!('users')
        .where({ id: LIFETIME_USER })
        .update({ patreon: false });
      await forgetLifetimeGrants();

      const status = await post(handCheckout());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(
        await holder.db!('lifetime_grants').select(
          'user_id',
          'payment_intent_id',
          'held_before'
        )
      ).toEqual([
        {
          user_id: LIFETIME_USER,
          payment_intent_id: 'checkout_session:cs_lifetime_no_intent',
          held_before: 0,
        },
      ]);
    });

    it('keeps access and records a review when a checkout with no payment intent also granted lifetime', async () => {
      expect(await post(handCheckout())).toBe(200);

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(reversalStatuses(infoSpy)).toEqual(['needs_review']);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'other_lifetime_payment',
        },
      ]);
    });

    it('keeps access and records a review when a manual grant row also covers the account', async () => {
      await holder.db!('lifetime_grants').insert({
        user_id: LIFETIME_USER,
        payment_intent_id: 'manual:2026-12-28',
        held_before: true,
      });

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(await reviewReasons()).toEqual([
        {
          code: 'lifetime_reversal_needs_review',
          review_reason: 'other_lifetime_payment',
        },
      ]);
    });

    it('ends lifetime bought through Stripe even when patreon was also set by hand with no manual grant row', async () => {
      await grantLifetimeByHand(LIFETIME_USER);

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
      expect(reversalStatuses(infoSpy)).toEqual(['ended']);
      expect(await opsErrors()).toEqual([]);
    });
  });

  describe('a lifetime account that predates the deploy', () => {
    beforeEach(async () => {
      await forgetLifetimeGrants();
      await grantLifetimeByHand(LIFETIME_USER);
    });

    it.each([
      ['a full refund', () => chargeRefunded()],
      ['a lost dispute', () => disputeClosed('lost', LIFETIME_INTENT)],
    ])(
      'keeps lifetime that predates the deploy, with no grant row, after %s',
      async (_name, reversal) => {
        const status = await post(reversal());

        expect(status).toBe(200);
        expect(await patreonOf(LIFETIME_USER)).toBe(true);
        expect(await reviewReasons()).toEqual([
          {
            code: 'lifetime_reversal_needs_review',
            review_reason: 'no_grant_record',
          },
        ]);
      }
    );

    it('keeps lifetime and records no review when the refund names no customer and its email matches no account', async () => {
      await holder.db!('users')
        .where({ id: LIFETIME_USER })
        .update({ email: 'renamed@example.invalid' });

      const status = await post(chargeRefunded({ customer: null }));

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
      expect(reversalStatuses(infoSpy)).toEqual(['no_lifetime_payer']);
      expect(await opsErrors()).toEqual([]);
      expect(sessionLookupsByIntent()).toBe(0);
    });
  });

  it('keeps ankify_access for a lifetime buyer whose lifetime a full refund ended', async () => {
    await holder.db!('users')
      .where({ id: LIFETIME_USER })
      .update({ ankify_access: true });

    const status = await post(chargeRefunded());

    expect(status).toBe(200);
    expect(await patreonOf(LIFETIME_USER)).toBe(false);
    expect(
      Boolean(
        (
          await holder.db!('users')
            .where({ id: LIFETIME_USER })
            .first('ankify_access')
        ).ankify_access
      )
    ).toBe(true);
  });

  describe('a lifetime checkout Stripe delivers after the reversal', () => {
    beforeEach(async () => {
      await holder.db!('users')
        .where({ id: LIFETIME_USER })
        .update({ patreon: false });
      await forgetLifetimeGrants();
    });

    it('grants lifetime access when nothing reversed the payment', async () => {
      const status = await post(checkoutCompleted());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
    });

    it.each([
      ['full refund', () => chargeRefunded()],
      ['lost dispute', () => disputeClosed('lost', LIFETIME_INTENT)],
    ])('grants nothing after a %s', async (_name, reversal) => {
      const reversed = await post(reversal());
      const granted = await post(checkoutCompleted());

      expect([reversed, granted]).toEqual([200, 200]);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
    });
  });

  describe('passes', () => {
    it('ends the pass when its charge is fully refunded', async () => {
      const status = await post(
        chargeRefunded({
          payment_intent: PASS_INTENT,
          amount: 900,
          amount_refunded: 900,
          customer: null,
          billing_details: { email: 'pass.buyer@example.invalid' },
        })
      );

      expect(status).toBe(200);
      expect(await passRunning()).toBe(false);
      expect(await patreonOf(LIFETIME_USER)).toBe(true);
    });

    it('keeps the pass on a partial refund', async () => {
      const status = await post(
        chargeRefunded({
          payment_intent: PASS_INTENT,
          amount: 900,
          amount_refunded: 300,
          refunded: false,
          customer: null,
        })
      );

      expect(status).toBe(200);
      expect(await passRunning()).toBe(true);
    });

    it('ends the pass when a dispute on its charge is lost', async () => {
      const status = await post(disputeClosed('lost', PASS_INTENT));

      expect(status).toBe(200);
      expect(await passRunning()).toBe(false);
      expect(stripeApi.sessionsList).not.toHaveBeenCalled();
    });

    it('records a lost dispute so a checkout delivered after it grants an ended pass', async () => {
      await post(disputeClosed('lost', PASS_INTENT));

      expect(
        await holder.db!('refunded_payment_intents')
          .where({ payment_intent_id: PASS_INTENT })
          .first()
      ).toMatchObject({ payment_intent_id: PASS_INTENT });
    });

    it('keeps the pass when a dispute is won', async () => {
      const status = await post(disputeClosed('won', PASS_INTENT));

      expect(status).toBe(200);
      expect(await passRunning()).toBe(true);
    });

    it('treats a redelivered lost dispute as a no-op', async () => {
      const event = disputeClosed('lost', PASS_INTENT);

      const first = await post(event);
      const endedAt = (
        await holder.db!('user_passes')
          .where({ stripe_payment_intent_id: PASS_INTENT })
          .first('expires_at')
      ).expires_at;
      const second = await post(event);

      expect([first, second]).toEqual([200, 200]);
      expect(
        (
          await holder.db!('user_passes')
            .where({ stripe_payment_intent_id: PASS_INTENT })
            .first('expires_at')
        ).expires_at
      ).toEqual(endedAt);
    });
  });

  describe('accounts the charge did not pay for', () => {
    it('leaves a subscriber untouched and does not ask Stripe when an invoice charge is refunded', async () => {
      const status = await post(
        chargeRefunded({
          payment_intent: SUBSCRIPTION_INTENT,
          amount: 600,
          amount_refunded: 600,
          customer: 'cus_SubscriberTest1',
          billing_details: { email: 'subscriber@example.invalid' },
        })
      );

      expect(status).toBe(200);
      expect(await subscriptionActive()).toBe(true);
      expect(stripeApi.sessionsList).not.toHaveBeenCalled();
    });

    it('ends only lifetime access for a lifetime buyer who also subscribes', async () => {
      await holder.db!('subscriptions').insert({
        email: LIFETIME_EMAIL,
        active: true,
        stripe_product_id: 'prod_monthly',
      });

      const status = await post(chargeRefunded());

      expect(status).toBe(200);
      expect(await patreonOf(LIFETIME_USER)).toBe(false);
      expect(
        Boolean(
          (
            await holder.db!('subscriptions')
              .where({ email: LIFETIME_EMAIL })
              .first('active')
          ).active
        )
      ).toBe(true);
    });

    it('answers 200 and changes nothing for a charge it does not know', async () => {
      const before = await holder.db!('users').orderBy('id').select();

      const status = await post(
        chargeRefunded({
          payment_intent: 'pi_unknown',
          customer: 'cus_UnknownPayer1',
          billing_details: { email: 'nobody@example.invalid' },
        })
      );

      expect(status).toBe(200);
      expect(await holder.db!('users').orderBy('id').select()).toEqual(before);
      expect(await passRunning()).toBe(true);
      expect(stripeApi.sessionsList).not.toHaveBeenCalled();
    });

    it('answers 200 and changes nothing for a lost dispute on a charge it does not know', async () => {
      const before = await holder.db!('users').orderBy('id').select();

      const status = await post(disputeClosed('lost', 'pi_unknown'));

      expect(status).toBe(200);
      expect(await holder.db!('users').orderBy('id').select()).toEqual(before);
      expect(await passRunning()).toBe(true);
    });

    it('keeps a free account free and changes nothing for it', async () => {
      const status = await post(
        chargeRefunded({
          payment_intent: 'pi_free_user',
          customer: null,
          billing_details: { email: 'free@example.invalid' },
        })
      );

      expect(status).toBe(200);
      expect(await patreonOf(FREE_USER)).toBe(false);
      expect(stripeApi.sessionsList).not.toHaveBeenCalled();
    });
  });

  it('refuses a refund whose body was changed after signing and changes nothing', async () => {
    const { payload, signature } = chargeRefunded();
    const tampered = payload.replace(
      '"amount_refunded":9600',
      () => '"amount_refunded":9601'
    );

    const status = await post({ payload: tampered, signature });

    expect(status).toBe(401);
    expect(await patreonOf(LIFETIME_USER)).toBe(true);
  });
});
