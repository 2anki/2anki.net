import { vi } from 'vitest';
import knex, { type Knex } from 'knex';
import UsersRepository from '../../data_layer/UsersRepository';
import { InMemoryRefundedPaymentIntentsRepository } from '../../data_layer/RefundedPaymentIntentsRepository';
import {
  EndRefundedLifetimeUseCase,
  type LifetimeStripe,
} from './EndRefundedLifetimeUseCase';

const PRICE = 'price_lifetime';
const INTENT = 'pi_lifetime';
const OTHER_INTENT = 'pi_lifetime_again';
const EMAIL = 'buyer@example.invalid';
const CUSTOMER = 'cus_buyer';

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 'cs_lifetime',
  mode: 'payment',
  status: 'complete',
  amount_total: 9600,
  payment_intent: INTENT,
  customer: CUSTOMER,
  customer_details: { email: EMAIL },
  metadata: {},
  ...overrides,
});

function fakeStripe(
  options: {
    sessions?: Record<string, unknown>[];
    customerSessions?: Record<string, unknown>[];
    customerSessionsHasMore?: boolean;
    priceId?: string;
  } = {}
) {
  const list = vi.fn(
    async (params: { payment_intent?: string; customer?: string }) => {
      if (params.payment_intent != null) {
        return { data: options.sessions ?? [session()], has_more: false };
      }
      return {
        data: options.customerSessions ?? [session()],
        has_more: options.customerSessionsHasMore ?? false,
      };
    }
  );
  const retrieve = vi.fn().mockResolvedValue({
    line_items: {
      data: [{ price: { id: options.priceId ?? PRICE, product: 'prod_x' } }],
    },
  });
  const customersRetrieve = vi.fn();
  const stripe = {
    checkout: { sessions: { list, retrieve } },
    customers: { retrieve: customersRetrieve },
  } as unknown as LifetimeStripe;
  return { stripe, list, retrieve, customersRetrieve };
}

describe('EndRefundedLifetimeUseCase', () => {
  let db: Knex;
  let users: UsersRepository;
  let refunded: InMemoryRefundedPaymentIntentsRepository;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.integer('id').primary();
      t.string('email');
      t.boolean('patreon').defaultTo(false);
      t.string('stripe_customer_id');
    });
    await db('users').insert([
      {
        id: 1,
        email: ' Buyer@Example.invalid ',
        patreon: true,
        stripe_customer_id: CUSTOMER,
      },
      { id: 2, email: 'other@example.invalid', patreon: true },
    ]);
    users = new UsersRepository(db);
    refunded = new InMemoryRefundedPaymentIntentsRepository();
  });

  afterEach(async () => {
    await db.destroy();
  });

  const patreonById = async () =>
    Object.fromEntries(
      (await db('users').orderBy('id').select('id', 'patreon')).map((row) => [
        row.id,
        Boolean(row.patreon),
      ])
    );

  const useCaseWith = (
    stripe: LifetimeStripe,
    allowlist: readonly string[] = [PRICE]
  ) => new EndRefundedLifetimeUseCase(stripe, users, refunded, () => allowlist);

  it('ends lifetime for the one account whose email and Stripe customer both match the checkout', async () => {
    const { stripe, customersRetrieve } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: true,
      payer: { email: EMAIL, customerId: CUSTOMER },
    });

    expect(outcome).toEqual({ status: 'ended' });
    expect(await patreonById()).toEqual({ 1: false, 2: true });
    expect(customersRetrieve).not.toHaveBeenCalled();
  });

  it('keeps access on a partial refund without asking Stripe', async () => {
    const { stripe, list } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: false,
      payer: { email: EMAIL, customerId: CUSTOMER },
    });

    expect(outcome).toEqual({ status: 'partial_refund' });
    expect(list).not.toHaveBeenCalled();
  });

  it('asks Stripe for a dispute, which names no payer', async () => {
    const { stripe, list } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: true,
      payer: null,
    });

    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: INTENT }),
      expect.anything()
    );
    expect(outcome).toEqual({ status: 'ended' });
  });

  it.each([
    [
      'the checkout was a guest checkout with no Stripe customer',
      { sessions: [session({ customer: null })] },
      'guest_checkout',
    ],
    [
      'the checkout recorded no payer email',
      { sessions: [session({ customer_details: { email: null } })] },
      'no_checkout_email',
    ],
    [
      'the checkout email names an account with another Stripe customer',
      {
        sessions: [
          session({ customer_details: { email: 'other@example.invalid' } }),
        ],
      },
      'payer_mismatch',
    ],
    [
      'another lifetime payment of the same customer was not refunded',
      {
        customerSessions: [
          session(),
          session({ id: 'cs_again', payment_intent: OTHER_INTENT }),
        ],
      },
      'other_lifetime_payment',
    ],
    [
      'the customer has more checkouts than one page lists',
      { customerSessionsHasMore: true },
      'other_lifetime_payment',
    ],
  ])(
    'keeps access and asks for review when %s',
    async (_case, options: Parameters<typeof fakeStripe>[0], reason) => {
      const { stripe } = fakeStripe(options);

      const outcome = await useCaseWith(stripe).execute({
        paymentIntentId: INTENT,
        full: true,
        payer: null,
      });

      expect(outcome).toEqual({ status: 'needs_review', reason });
      expect(await patreonById()).toEqual({ 1: true, 2: true });
    }
  );

  it('keeps access and asks for review when the account email changed after checkout', async () => {
    await db('users')
      .where({ id: 1 })
      .update({ email: 'renamed@example.invalid' });
    const { stripe } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: true,
      payer: { email: null, customerId: CUSTOMER },
    });

    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'payer_mismatch',
    });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('ends access when the other lifetime payment of the customer was itself refunded', async () => {
    await refunded.markRefunded(OTHER_INTENT);
    const { stripe } = fakeStripe({
      customerSessions: [
        session(),
        session({ id: 'cs_again', payment_intent: OTHER_INTENT }),
      ],
    });

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: true,
      payer: null,
    });

    expect(outcome).toEqual({ status: 'ended' });
  });

  it('reports a confirmed lifetime checkout that matches no account', async () => {
    await db('users').where({ id: 1 }).delete();
    const { stripe } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: true,
      payer: null,
    });

    expect(outcome).toEqual({ status: 'no_account' });
    expect(await patreonById()).toEqual({ 2: true });
  });

  it('reports already_ended for the matched account once its access is gone', async () => {
    await db('users').where({ id: 1 }).update({ patreon: false });
    const { stripe } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute({
      paymentIntentId: INTENT,
      full: true,
      payer: null,
    });

    expect(outcome).toEqual({ status: 'already_ended' });
  });

  it.each([
    ['no allowlist is configured', [] as string[], {}],
    ['the line item is not allowlisted', [PRICE], { priceId: 'price_other' }],
    [
      'the session sold a pass',
      [PRICE],
      { sessions: [session({ metadata: { pass_kind: '7d' } })] },
    ],
    [
      'the session sold a credit pack',
      [PRICE],
      { sessions: [session({ metadata: { credit_pack: '1' } })] },
    ],
    [
      'the session took a different payment',
      [PRICE],
      { sessions: [session({ payment_intent: 'pi_other' })] },
    ],
    ['no session took the payment', [PRICE], { sessions: [] }],
  ])(
    'keeps access when %s',
    async (_case, allowlist, options: Parameters<typeof fakeStripe>[0]) => {
      const { stripe } = fakeStripe(options);

      const outcome = await useCaseWith(stripe, allowlist).execute({
        paymentIntentId: INTENT,
        full: true,
        payer: null,
      });

      expect(outcome).toEqual({ status: 'not_lifetime' });
      expect(await patreonById()).toEqual({ 1: true, 2: true });
    }
  );
});
