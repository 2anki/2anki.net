import knex, { type Knex } from 'knex';
import UsersRepository from './UsersRepository';
import RefundedPaymentIntentsRepository from './RefundedPaymentIntentsRepository';

const EMAIL = 'buyer@example.invalid';
const INTENT = 'pi_lifetime';

describe('UsersRepository.grantLifetimeByEmailUnlessRefunded', () => {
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
    });
    await db.schema.createTable('refunded_payment_intents', (t) => {
      t.string('payment_intent_id').primary();
      t.timestamp('refunded_at');
    });
    await db('users').insert({ id: 1, email: ' Buyer@Example.invalid ' });
    users = new UsersRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  const patreon = async () =>
    Boolean((await db('users').where({ id: 1 }).first('patreon')).patreon);

  it('grants lifetime to the account with that email', async () => {
    const rows = await users.grantLifetimeByEmailUnlessRefunded(EMAIL, INTENT);

    expect(rows).toBe(1);
    expect(await patreon()).toBe(true);
  });

  it('grants nothing in the same statement once the payment was reversed', async () => {
    await new RefundedPaymentIntentsRepository(db).markRefunded(
      INTENT,
      new Date()
    );

    const rows = await users.grantLifetimeByEmailUnlessRefunded(EMAIL, INTENT);

    expect(rows).toBe(0);
    expect(await patreon()).toBe(false);
  });

  it('builds one UPDATE guarded by the refunded payment intent on Postgres', () => {
    const sql = new UsersRepository(knex({ client: 'pg' }))
      .grantLifetimeByEmailUnlessRefunded(EMAIL, INTENT)
      .toString();

    expect(sql).toContain('update "users" set "patreon" = true');
    expect(sql).toContain(
      `not exists (select 1 from "refunded_payment_intents" where "payment_intent_id" = '${INTENT}')`
    );
  });
});
