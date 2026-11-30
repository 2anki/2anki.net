import knex, { type Knex } from 'knex';

import { createPayingAccountCheck } from './createPayingAccountCheck';

const NOW = new Date('2026-12-03T09:00:00.000Z');
const ACCOUNT = { userId: 7, email: 'learner@example.com', patreon: false };

describe('createPayingAccountCheck', () => {
  let db: Knex;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.boolean('email_verified').notNullable().defaultTo(true);
      t.timestamp('created_at');
    });
    await db.schema.createTable('subscriptions', (t) => {
      t.increments('id').primary();
      t.text('email');
      t.text('linked_email');
      t.boolean('active').notNullable().defaultTo(false);
      t.timestamp('created_at');
      t.text('payload');
    });
    await db.schema.createTable('user_passes', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('kind').notNullable();
      t.timestamp('expires_at').notNullable();
      t.text('stripe_payment_intent_id');
    });
    await db('users').insert({
      id: ACCOUNT.userId,
      email: ACCOUNT.email,
      created_at: new Date('2026-01-01T00:00:00.000Z'),
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('counts a lifetime account as paying', async () => {
    const isPaying = createPayingAccountCheck(db);

    expect(await isPaying({ ...ACCOUNT, patreon: true }, NOW)).toBe(true);
  });

  it('counts an active subscription on the account address as paying', async () => {
    await db('subscriptions').insert({ email: ACCOUNT.email, active: true });

    expect(await createPayingAccountCheck(db)(ACCOUNT, NOW)).toBe(true);
  });

  it('counts an unexpired pass as paying', async () => {
    await db('user_passes').insert({
      user_id: ACCOUNT.userId,
      kind: '120d',
      expires_at: new Date('2027-03-01T00:00:00.000Z'),
    });

    expect(await createPayingAccountCheck(db)(ACCOUNT, NOW)).toBe(true);
  });

  it('does not count a cancelled subscription or a pass that ran out', async () => {
    await db('subscriptions').insert({ email: ACCOUNT.email, active: false });
    await db('user_passes').insert({
      user_id: ACCOUNT.userId,
      kind: '7d',
      expires_at: new Date('2026-12-01T00:00:00.000Z'),
    });

    expect(await createPayingAccountCheck(db)(ACCOUNT, NOW)).toBe(false);
  });

  it('does not count an unverified account sitting on a plan linked to someone else, as the session does not', async () => {
    await db('users')
      .where({ id: ACCOUNT.userId })
      .update({ email_verified: false });
    await db('subscriptions').insert({
      email: ACCOUNT.email,
      linked_email: 'owner@example.com',
      active: true,
    });

    expect(await createPayingAccountCheck(db)(ACCOUNT, NOW)).toBe(false);
  });
});
