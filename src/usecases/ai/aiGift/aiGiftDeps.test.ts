import knex, { type Knex } from 'knex';

import { createClaudeDefaultStatusReaders } from './aiGiftDeps';

describe('createClaudeDefaultStatusReaders.remainingMonthlyCards', () => {
  let db: Knex;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('email');
      t.integer('cards_used_this_month').notNullable().defaultTo(0);
      t.timestamp('cards_month_started_at');
      t.boolean('disposable_email').notNullable().defaultTo(false);
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function insertUser(cardsUsed: number, disposable: boolean) {
    const [id] = await db('users').insert({
      email: 'gift-reader@example.com',
      cards_used_this_month: cardsUsed,
      cards_month_started_at: new Date(),
      disposable_email: disposable,
    });
    return id as number;
  }

  it('answers what is left of the month for an ordinary account', async () => {
    const id = await insertUser(30, false);

    await expect(
      createClaudeDefaultStatusReaders(db).remainingMonthlyCards(id)
    ).resolves.toBe(70);
  });

  it('answers the per-deck cap for a throwaway-email account while the month has room', async () => {
    const id = await insertUser(30, true);

    await expect(
      createClaudeDefaultStatusReaders(db).remainingMonthlyCards(id)
    ).resolves.toBe(21);
  });

  it('answers what is left of the month for a throwaway-email account once that is less', async () => {
    const id = await insertUser(90, true);

    await expect(
      createClaudeDefaultStatusReaders(db).remainingMonthlyCards(id)
    ).resolves.toBe(10);
  });
});
