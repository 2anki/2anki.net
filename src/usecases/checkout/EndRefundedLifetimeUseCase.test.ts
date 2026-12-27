import { vi } from 'vitest';
import knex, { type Knex } from 'knex';
import UsersRepository from '../../data_layer/UsersRepository';
import {
  EndRefundedLifetimeUseCase,
  type LifetimeStripe,
} from './EndRefundedLifetimeUseCase';

const PRICE = 'price_lifetime';
const INTENT = 'pi_lifetime';
const EMAIL = 'buyer@example.invalid';

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 'cs_lifetime',
  payment_intent: INTENT,
  customer: null,
  customer_details: { email: EMAIL },
  metadata: {},
  ...overrides,
});

function fakeStripe(
  options: {
    sessions?: Record<string, unknown>[];
    priceId?: string;
    customer?: Record<string, unknown>;
  } = {}
) {
  const list = vi.fn().mockResolvedValue({
    data: options.sessions ?? [session()],
  });
  const retrieve = vi.fn().mockResolvedValue({
    line_items: {
      data: [{ price: { id: options.priceId ?? PRICE, product: 'prod_x' } }],
    },
  });
  const customersRetrieve = vi
    .fn()
    .mockResolvedValue(options.customer ?? { id: 'cus_x', email: EMAIL });
  const stripe = {
    checkout: { sessions: { list, retrieve } },
    customers: { retrieve: customersRetrieve },
  } as unknown as LifetimeStripe;
  return { stripe, list, retrieve, customersRetrieve };
}

describe('EndRefundedLifetimeUseCase', () => {
  let db: Knex;
  let users: UsersRepository;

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
      { id: 1, email: ' Buyer@Example.invalid ', patreon: true },
      { id: 2, email: 'other@example.invalid', patreon: true },
    ]);
    users = new UsersRepository(db);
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

  it('ends lifetime only for the buyer of a guest checkout, by its payer email', async () => {
    const { stripe } = fakeStripe();
    const useCase = new EndRefundedLifetimeUseCase(stripe, users, () => [
      PRICE,
    ]);

    const outcome = await useCase.execute({
      paymentIntentId: INTENT,
      full: true,
      payer: { email: EMAIL, customerId: null },
    });

    expect(outcome).toEqual({ status: 'ended', accountsEnded: 1 });
    expect(await patreonById()).toEqual({ 1: false, 2: true });
  });

  it('keeps access on a partial refund without asking Stripe', async () => {
    const { stripe, list } = fakeStripe();
    const useCase = new EndRefundedLifetimeUseCase(stripe, users, () => [
      PRICE,
    ]);

    const outcome = await useCase.execute({
      paymentIntentId: INTENT,
      full: false,
      payer: { email: EMAIL, customerId: null },
    });

    expect(outcome).toEqual({ status: 'partial_refund' });
    expect(list).not.toHaveBeenCalled();
  });

  it('asks Stripe for a dispute, which names no payer', async () => {
    const { stripe, list } = fakeStripe();
    const useCase = new EndRefundedLifetimeUseCase(stripe, users, () => [
      PRICE,
    ]);

    const outcome = await useCase.execute({
      paymentIntentId: INTENT,
      full: true,
      payer: null,
    });

    expect(list).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ status: 'ended', accountsEnded: 1 });
  });

  it('finds the payer by stored Stripe customer when the email differs', async () => {
    await db('users').where({ id: 1 }).update({ stripe_customer_id: 'cus_x' });
    const { stripe } = fakeStripe({
      sessions: [session({ customer: 'cus_x' })],
    });
    const useCase = new EndRefundedLifetimeUseCase(stripe, users, () => [
      PRICE,
    ]);

    const outcome = await useCase.execute({
      paymentIntentId: INTENT,
      full: true,
      payer: { email: 'card.holder@example.invalid', customerId: 'cus_x' },
    });

    expect(outcome).toEqual({ status: 'ended', accountsEnded: 1 });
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
      const useCase = new EndRefundedLifetimeUseCase(
        stripe,
        users,
        () => allowlist
      );

      const outcome = await useCase.execute({
        paymentIntentId: INTENT,
        full: true,
        payer: null,
      });

      expect(outcome).toEqual({ status: 'not_lifetime' });
      expect(await patreonById()).toEqual({ 1: true, 2: true });
    }
  );

  it('keeps access when the Stripe customer was deleted and carries no email', async () => {
    const { stripe } = fakeStripe({
      sessions: [session({ customer: 'cus_gone' })],
      customer: { id: 'cus_gone', deleted: true },
    });
    const useCase = new EndRefundedLifetimeUseCase(stripe, users, () => [
      PRICE,
    ]);

    const outcome = await useCase.execute({
      paymentIntentId: INTENT,
      full: true,
      payer: null,
    });

    expect(outcome).toEqual({ status: 'no_email' });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });
});
