import { vi } from 'vitest';
import knex, { type Knex } from 'knex';
import UsersRepository from '../../data_layer/UsersRepository';
import LifetimeGrantsRepository from '../../data_layer/LifetimeGrantsRepository';
import RefundedPaymentIntentsRepository from '../../data_layer/RefundedPaymentIntentsRepository';
import {
  EndRefundedLifetimeUseCase,
  type LifetimeStripe,
} from './EndRefundedLifetimeUseCase';

const PRICE = 'price_lifetime';
const INTENT = 'pi_lifetime';
const OTHER_INTENT = 'pi_lifetime_again';
const EMAIL = 'buyer@example.invalid';
const NOW = new Date('2026-12-28T12:00:00Z');

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 'cs_lifetime',
  payment_intent: INTENT,
  customer: 'cus_buyer',
  customer_details: { email: EMAIL },
  metadata: {},
  ...overrides,
});

function fakeStripe(
  options: { sessions?: Record<string, unknown>[]; priceId?: string } = {}
) {
  const list = vi.fn().mockResolvedValue({
    data: options.sessions ?? [session()],
  });
  const retrieve = vi.fn().mockResolvedValue({
    line_items: {
      data: [{ price: { id: options.priceId ?? PRICE, product: 'prod_x' } }],
    },
  });
  const stripe = {
    checkout: { sessions: { list, retrieve } },
  } as unknown as LifetimeStripe;
  return { stripe, list };
}

describe('EndRefundedLifetimeUseCase', () => {
  let db: Knex;
  let grants: LifetimeGrantsRepository;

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
    await db.schema.createTable('refunded_payment_intents', (t) => {
      t.string('payment_intent_id').primary();
      t.timestamp('refunded_at');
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
    await db('users').insert([
      { id: 1, email: ' Buyer@Example.invalid ', patreon: false },
      { id: 2, email: 'other@example.invalid', patreon: true },
    ]);
    grants = new LifetimeGrantsRepository(db);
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
  ) =>
    new EndRefundedLifetimeUseCase(
      stripe,
      new UsersRepository(db),
      grants,
      () => allowlist
    );

  const fullReversal = (payer: { email: string } | null = null) => ({
    paymentIntentId: INTENT,
    full: true,
    payer: payer == null ? null : { email: payer.email, customerId: null },
  });

  it('ends lifetime when this payment is the account’s only source, without asking Stripe', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    const { stripe, list } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute(
      fullReversal({ email: EMAIL }),
      NOW
    );

    expect(outcome).toEqual({ status: 'ended' });
    expect(await patreonById()).toEqual({ 1: false, 2: true });
    expect(list).not.toHaveBeenCalled();
  });

  it('ends the paying account even after its email changed', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await db('users')
      .where({ id: 1 })
      .update({ email: 'renamed@example.invalid' });

    const outcome = await useCaseWith(fakeStripe().stripe).execute(
      fullReversal(),
      NOW
    );

    expect(outcome).toEqual({ status: 'ended' });
    expect(await patreonById()).toEqual({ 1: false, 2: true });
  });

  it('keeps access on a partial refund', async () => {
    await grants.grantForPayment(EMAIL, INTENT);

    const outcome = await useCaseWith(fakeStripe().stripe).execute(
      { ...fullReversal(), full: false },
      NOW
    );

    expect(outcome).toEqual({ status: 'partial_refund' });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('keeps access for review when the account had lifetime before this payment', async () => {
    await db('users').where({ id: 1 }).update({ patreon: true });
    await grants.grantForPayment(EMAIL, INTENT);

    const outcome = await useCaseWith(fakeStripe().stripe).execute(
      fullReversal(),
      NOW
    );

    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'held_before_purchase',
    });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('keeps access for review when another unrefunded lifetime payment covers the account', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await db('lifetime_grants').insert({
      user_id: 1,
      payment_intent_id: OTHER_INTENT,
      held_before: false,
    });

    const outcome = await useCaseWith(fakeStripe().stripe).execute(
      fullReversal(),
      NOW
    );

    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'other_lifetime_payment',
    });
  });

  it('keeps access for review when the account’s other lifetime payment was refunded but not ended', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await db('lifetime_grants').insert({
      user_id: 1,
      payment_intent_id: OTHER_INTENT,
      held_before: false,
    });
    await new RefundedPaymentIntentsRepository(db).markRefunded(
      OTHER_INTENT,
      NOW
    );

    const outcome = await useCaseWith(fakeStripe().stripe).execute(
      fullReversal(),
      NOW
    );

    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'other_lifetime_payment',
    });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('keeps access for review when a second grant is committed between the check and the reversal', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    const racing = {
      findByPaymentIntentId: (id: string) => grants.findByPaymentIntentId(id),
      hasOtherActiveGrant: async (userId: number, intent: string) => {
        const found = await grants.hasOtherActiveGrant(userId, intent);
        await grants.grantForPayment(EMAIL, OTHER_INTENT);
        return found;
      },
      reverse: (
        grant: Parameters<LifetimeGrantsRepository['reverse']>[0],
        at: Date
      ) => grants.reverse(grant, at),
    };

    const outcome = await new EndRefundedLifetimeUseCase(
      fakeStripe().stripe,
      new UsersRepository(db),
      racing,
      () => [PRICE]
    ).execute(fullReversal(), NOW);

    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'other_lifetime_payment',
    });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('keeps access for review when one payment unlocked several accounts', async () => {
    await db('users').insert({ id: 3, email: EMAIL });
    await grants.grantForPayment(EMAIL, INTENT);

    const outcome = await useCaseWith(fakeStripe().stripe).execute(
      fullReversal(),
      NOW
    );

    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'several_accounts',
    });
  });

  it('does not take back access again once the grant was reversed', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    const useCase = useCaseWith(fakeStripe().stripe);
    await useCase.execute(fullReversal(), NOW);
    await db('users').where({ id: 1 }).update({ patreon: true });

    const replay = await useCase.execute(fullReversal(), NOW);

    expect(replay).toEqual({ status: 'already_ended' });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('keeps a lifetime account with no grant record for review', async () => {
    await db('users').where({ id: 1 }).update({ patreon: true });
    const { stripe, list } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute(fullReversal(), NOW);

    expect(list).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      status: 'needs_review',
      reason: 'no_grant_record',
    });
    expect(await patreonById()).toEqual({ 1: true, 2: true });
  });

  it('reports a lifetime checkout with no grant record that matches no account', async () => {
    await db('users').where({ id: 1 }).delete();

    const outcome = await useCaseWith(
      fakeStripe({ sessions: [session({ customer: null })] }).stripe
    ).execute(fullReversal(), NOW);

    expect(outcome).toEqual({ status: 'no_account' });
  });

  it('answers a refund whose payer holds no lifetime from the database alone', async () => {
    const { stripe, list } = fakeStripe();

    const outcome = await useCaseWith(stripe).execute(
      fullReversal({ email: 'free@example.invalid' }),
      NOW
    );

    expect(outcome).toEqual({ status: 'no_lifetime_payer' });
    expect(list).not.toHaveBeenCalled();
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
    'leaves access alone without a review when %s',
    async (_case, allowlist, options: Parameters<typeof fakeStripe>[0]) => {
      await db('users').where({ id: 1 }).update({ patreon: true });

      const outcome = await useCaseWith(
        fakeStripe(options).stripe,
        allowlist
      ).execute(fullReversal(), NOW);

      expect(outcome).toEqual({ status: 'not_lifetime' });
      expect(await patreonById()).toEqual({ 1: true, 2: true });
    }
  );
});
