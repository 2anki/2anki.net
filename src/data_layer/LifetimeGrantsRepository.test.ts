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

  it('asks Postgres for another grant whose own payment was not refunded', async () => {
    const pg = knex({ client: 'pg' });
    const sql = new LifetimeGrantsRepository(pg)
      .otherActiveGrantQuery(1, INTENT)
      .toString();
    await pg.destroy();

    expect(sql).toContain(
      'not exists (select 1 from "refunded_payment_intents" where "refunded_payment_intents"."payment_intent_id" = "lifetime_grants"."payment_intent_id")'
    );
  });

  it('reverses a grant once', async () => {
    await grants.grantForPayment(EMAIL, INTENT);
    const [grant] = await grants.findByPaymentIntentId(INTENT);

    const first = await grants.reverse(grant, new Date());
    const second = await grants.reverse(grant, new Date());

    expect([first, second]).toEqual([true, false]);
    expect(await patreon()).toBe(false);
  });
});
