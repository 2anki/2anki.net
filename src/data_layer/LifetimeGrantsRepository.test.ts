import knex, { type Knex } from 'knex';
import LifetimeGrantsRepository from './LifetimeGrantsRepository';
import RefundedPaymentIntentsRepository from './RefundedPaymentIntentsRepository';

const EMAIL = 'buyer@example.invalid';
const INTENT = 'pi_lifetime';

describe('LifetimeGrantsRepository', () => {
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
    await db('users').insert({ id: 1, email: ' Buyer@Example.invalid ' });
    grants = new LifetimeGrantsRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  const patreon = async () =>
    Boolean((await db('users').where({ id: 1 }).first('patreon')).patreon);

  it('grants lifetime and records that the account did not have it before', async () => {
    const rows = await grants.grantForPayment(EMAIL, INTENT);

    expect(rows).toBe(1);
    expect(await patreon()).toBe(true);
    expect(await grants.findByPaymentIntentId(INTENT)).toEqual([
      { id: 1, userId: 1, heldBefore: false, reversed: false },
    ]);
  });

  it('records held_before for an account that already had lifetime', async () => {
    await db('users').where({ id: 1 }).update({ patreon: true });

    await grants.grantForPayment(EMAIL, INTENT);

    expect(await grants.findByPaymentIntentId(INTENT)).toEqual([
      expect.objectContaining({ heldBefore: true }),
    ]);
  });

  it('keeps the first record when Stripe delivers the checkout again', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await grants.grantForPayment(EMAIL, INTENT);

    expect(await grants.findByPaymentIntentId(INTENT)).toEqual([
      expect.objectContaining({ heldBefore: false }),
    ]);
  });

  it('grants and records nothing once the payment was reversed', async () => {
    await new RefundedPaymentIntentsRepository(db).markRefunded(
      INTENT,
      new Date()
    );

    const rows = await grants.grantForPayment(EMAIL, INTENT);

    expect(rows).toBe(0);
    expect(await patreon()).toBe(false);
    expect(await grants.findByPaymentIntentId(INTENT)).toEqual([]);
  });

  it('counts any unreversed grant for another payment as a source, refunded or not', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await db('lifetime_grants').insert({
      user_id: 1,
      payment_intent_id: 'pi_refunded_but_not_reversed',
      held_before: true,
    });
    await new RefundedPaymentIntentsRepository(db).markRefunded(
      'pi_refunded_but_not_reversed',
      new Date()
    );

    expect(await grants.hasOtherActiveGrant(1, INTENT)).toBe(true);
  });

  it('counts a hand grant recorded as a manual row as another source', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await db('lifetime_grants').insert({
      user_id: 1,
      payment_intent_id: 'manual:2026-12-28',
      held_before: true,
    });

    expect(await grants.hasOtherActiveGrant(1, INTENT)).toBe(true);
  });

  it('does not count a reversed grant for another payment as a source', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    await db('lifetime_grants').insert({
      user_id: 1,
      payment_intent_id: 'pi_reversed',
      held_before: false,
      reversed_at: new Date(),
    });

    expect(await grants.hasOtherActiveGrant(1, INTENT)).toBe(false);
  });

  it('locks the account rows on Postgres before reading or ending lifetime', async () => {
    const pg = knex({ client: 'pg' });
    const repository = new LifetimeGrantsRepository(pg);
    const byEmailSql = repository
      .lockAccountsByEmailQuery(pg, EMAIL)
      .toString();
    const byIdSql = repository.lockAccountQuery(pg, 1).toString();
    await pg.destroy();

    expect(byEmailSql).toMatch(/from "users" .* order by "id" asc for update$/);
    expect(byIdSql).toMatch(/from "users" where "id" = 1 .*for update$/);
  });

  it('reverses a grant once', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    const [grant] = await grants.findByPaymentIntentId(INTENT);

    const first = await grants.reverse(grant, new Date());
    const second = await grants.reverse(grant, new Date());

    expect([first, second]).toEqual(['ended', 'already_ended']);
    expect(await patreon()).toBe(false);
  });

  it('keeps access when another grant was committed after the caller checked', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    const [grant] = await grants.findByPaymentIntentId(INTENT);
    await grants.grantForPayment(EMAIL, 'pi_second_lifetime');

    const outcome = await grants.reverse(grant, new Date());

    expect(outcome).toBe('other_lifetime_payment');
    expect(await patreon()).toBe(true);
    expect(await grants.findByPaymentIntentId(INTENT)).toEqual([
      expect.objectContaining({ reversed: false }),
    ]);
  });

  it('keeps access when the stored grant says the account held lifetime before', async () => {
    await db('users').where({ id: 1 }).update({ patreon: true });
    await grants.grantForPayment(EMAIL, INTENT);
    const [grant] = await grants.findByPaymentIntentId(INTENT);

    const outcome = await grants.reverse(
      { ...grant, heldBefore: false },
      new Date()
    );

    expect(outcome).toBe('held_before_purchase');
    expect(await patreon()).toBe(true);
  });
});
