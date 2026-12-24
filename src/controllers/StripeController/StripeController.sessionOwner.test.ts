process.env.STRIPE_KEY = 'sk_test_fake_key_for_unit_tests';

import { vi, type Mock } from 'vitest';
import express from 'express';
import knexLib, { Knex } from 'knex';

vi.mock('../../data_layer', () => ({ getDatabase: vi.fn() }));

import { getDatabase } from '../../data_layer';
import { getStripe } from '../../lib/integrations/stripe';
import { InMemoryUserPassRepository } from '../../data_layer/UserPassRepository';
import { PersistStripeSessionUseCase } from '../../usecases/checkout/PersistStripeSessionUseCase';
import type AuthenticationService from '../../services/AuthenticationService';
import { StripeController } from './StripeController';

const CALLER_ID = 7;
const CALLER_EMAIL = 'caller@example.com';
const PAYER_EMAIL = 'someone-else@example.com';

const paidPlan = {
  id: 'sub_paid',
  status: 'active',
  cancel_at_period_end: false,
  cancel_at: null,
  customer: 'cus_payer',
  metadata: {},
  pause_collection: null,
  items: { data: [{ price: { product: 'prod_pro' } }] },
};

function paidSession(metadata: Record<string, string> | null) {
  return {
    id: 'cs_paid',
    payment_status: 'paid',
    subscription: 'sub_paid',
    customer: 'cus_payer',
    metadata,
  };
}

function requestWith(
  cookie: string | null,
  sessionId: string
): express.Request {
  return {
    get: (header: string) =>
      header.toLowerCase() === 'cookie' ? (cookie ?? undefined) : undefined,
    query: { session_id: sessionId },
  } as unknown as express.Request;
}

function captureResponse() {
  const sent: { status: number; body: unknown } = { status: 200, body: null };
  const res = {
    status: vi.fn((code: number) => {
      sent.status = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      sent.body = body;
      return res;
    }),
  };
  return { res: res as unknown as express.Response, sent };
}

describe('StripeController.checkSubscriptionStatus and whose checkout session it is', () => {
  let db: Knex;
  let stripe: {
    checkout: { sessions: { retrieve: Mock } };
    subscriptions: { retrieve: Mock };
    customers: { retrieve: Mock };
  };
  const heldPlanLookup = vi.spyOn(getStripe().subscriptions, 'retrieve');

  const askAbout = async (
    session: unknown,
    cookie: string | null = 'token=caller-token'
  ) => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session);
    const controller = new StripeController(
      {
        getUserFrom: vi.fn(async (token: string) =>
          token === 'caller-token'
            ? {
                id: CALLER_ID,
                email: CALLER_EMAIL,
                name: 'Caller',
                patreon: false,
              }
            : null
        ),
      } as unknown as AuthenticationService,
      new PersistStripeSessionUseCase(stripe as never, db),
      new InMemoryUserPassRepository()
    );
    const { res, sent } = captureResponse();
    await controller.checkSubscriptionStatus(
      requestWith(cookie, 'cs_paid'),
      res
    );
    return sent;
  };

  beforeEach(async () => {
    heldPlanLookup.mockReset();
    db = knexLib({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('email');
      t.string('stripe_customer_id');
      t.boolean('email_verified').defaultTo(true);
      t.text('created_at');
    });
    await db.schema.createTable('subscriptions', (t) => {
      t.increments('id');
      t.string('email').unique();
      t.boolean('active');
      t.json('payload');
      t.string('stripe_product_id');
      t.string('linked_email');
      t.text('created_at');
      t.timestamp('updated_at');
    });
    await db.schema.createTable('developer_tiers', (t) => {
      t.increments('id');
      t.string('stripe_product_id');
    });
    (getDatabase as Mock).mockReturnValue(db);
    stripe = {
      checkout: { sessions: { retrieve: vi.fn() } },
      subscriptions: { retrieve: vi.fn().mockResolvedValue(paidPlan) },
      customers: {
        retrieve: vi
          .fn()
          .mockResolvedValue({ id: 'cus_payer', email: PAYER_EMAIL }),
      },
    };
  });

  afterEach(async () => {
    await db.destroy();
  });

  it.each([
    ['another account', { user_id: '8' }],
    ['no account', null],
    ['an anonymous pass', { pass_anonymous: '1', pass_kind: '24h' }],
  ])(
    'answers as for an unpaid session when the paid session belongs to %s',
    async (_owner, metadata) => {
      const sent = await askAbout(paidSession(metadata));

      expect(sent).toEqual({
        status: 200,
        body: {
          authenticated: true,
          hasActiveSubscription: false,
          user: { email: CALLER_EMAIL, name: 'Caller', patreon: false },
        },
      });
    }
  );

  it('saves nothing for a paid session that belongs to another account', async () => {
    await askAbout(paidSession({ user_id: '8' }));

    expect(await db('subscriptions')).toEqual([]);
    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });

  it("answers and saves the plan for the caller's own paid session", async () => {
    const sent = await askAbout(paidSession({ user_id: String(CALLER_ID) }));

    expect(sent.body).toMatchObject({ hasActiveSubscription: true });
    const row = await db('subscriptions').where({ email: PAYER_EMAIL }).first();
    expect(row.stripe_product_id).toBe('prod_pro');
  });

  it('refuses a signed-out caller before looking the session up', async () => {
    const sent = await askAbout(paidSession({ user_id: '8' }), null);

    expect(sent).toEqual({
      status: 401,
      body: { authenticated: false, hasActiveSubscription: false },
    });
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("answers false for the caller's own session while it is unpaid", async () => {
    const sent = await askAbout({
      ...paidSession({ user_id: String(CALLER_ID) }),
      payment_status: 'unpaid',
    });

    expect(sent.body).toMatchObject({ hasActiveSubscription: false });
  });
});
