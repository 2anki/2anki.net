import knex, { Knex } from 'knex';

import UsersRepository from './UsersRepository';

const ADDRESS = 'payer@example.com';
const SUBSCRIBED = '2026-02-01T00:00:00.000Z';
const SIGNED_UP_LATER = '2026-03-01T00:00:00.000Z';
const STORED_HASH = 'stored-password-hash';

const OPEN_ACCESS_TABLES = [
  ['mcp_access_tokens', 'revoked_at'],
  ['mcp_refresh_tokens', 'revoked_at'],
  ['email_change_tokens', 'consumed_at'],
  ['mcp_authorization_codes', 'consumed_at'],
] as const;

describe('UsersRepository email confirmation', () => {
  let database: Knex;
  let repository: UsersRepository;

  beforeEach(async () => {
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.text('password').notNullable();
      t.boolean('email_verified').notNullable().defaultTo(false);
      t.text('created_at').nullable();
    });
    await database.schema.createTable('subscriptions', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.text('linked_email').nullable();
      t.boolean('active').notNullable().defaultTo(false);
      t.text('payload').nullable();
      t.text('created_at').nullable();
    });
    await database.schema.createTable('access_tokens', (t) => {
      t.integer('owner').notNullable();
      t.text('token').notNullable();
    });
    for (const table of ['mcp_access_tokens', 'mcp_refresh_tokens']) {
      await database.schema.createTable(table, (t) => {
        t.integer('user_id').notNullable();
        t.timestamp('revoked_at').nullable();
      });
      await database(table).insert([{ user_id: 7 }, { user_id: 8 }]);
    }
    for (const table of ['email_change_tokens', 'mcp_authorization_codes']) {
      await database.schema.createTable(table, (t) => {
        t.integer('user_id').notNullable();
        t.timestamp('consumed_at').nullable();
      });
      await database(table).insert([{ user_id: 7 }, { user_id: 8 }]);
    }
    await database('users').insert({
      id: 7,
      email: ADDRESS,
      password: STORED_HASH,
      created_at: SIGNED_UP_LATER,
    });
    await database('access_tokens').insert([
      { owner: 7, token: 'held-before-the-proof' },
      { owner: 8, token: 'someone-else' },
    ]);
    repository = new UsersRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  const planStates = {
    'no plan': async () => undefined,
    'an active plan': () =>
      database('subscriptions').insert({
        email: ADDRESS,
        active: true,
        payload: JSON.stringify({ id: 'sub_1', metadata: {} }),
        created_at: SUBSCRIBED,
      }),
    'a plan that ended': () =>
      database('subscriptions').insert({
        email: ADDRESS,
        active: false,
        payload: JSON.stringify({
          id: 'sub_1',
          status: 'canceled',
          metadata: {},
        }),
        created_at: SUBSCRIBED,
      }),
  };
  const planCases = Object.keys(planStates) as Array<keyof typeof planStates>;

  const account = () => database('users').where({ id: 7 }).first();
  const sessions = () => database('access_tokens').pluck('token');
  const openTokens = (table: string, closedColumn: string) =>
    database(table).whereNull(closedColumn).pluck('user_id');
  const confirmAlready = () =>
    database('users').where({ id: 7 }).update({ email_verified: true });

  describe('markEmailVerifiedEndingEarlierAccess', () => {
    it.each(planCases)(
      'ends the sessions and password of an unconfirmed account with %s',
      async (plan) => {
        await planStates[plan]();

        await repository.markEmailVerifiedEndingEarlierAccess('7');

        const user = await account();
        expect(Boolean(user.email_verified)).toBe(true);
        expect(user.password).not.toBe(STORED_HASH);
        expect(user.password).toMatch(/^\$2[aby]\$/);
        await expect(sessions()).resolves.toEqual(['someone-else']);
      }
    );

    it.each(OPEN_ACCESS_TABLES)(
      'closes the %s of an unconfirmed account',
      async (table, closedColumn) => {
        await repository.markEmailVerifiedEndingEarlierAccess('7');

        await expect(openTokens(table, closedColumn)).resolves.toEqual([8]);
      }
    );

    it.each(planCases)(
      'changes nothing but the flag on a confirmed account with %s',
      async (plan) => {
        await planStates[plan]();
        await confirmAlready();

        await repository.markEmailVerifiedEndingEarlierAccess('7');

        expect((await account()).password).toBe(STORED_HASH);
        await expect(sessions()).resolves.toHaveLength(2);
        for (const [table, closedColumn] of OPEN_ACCESS_TABLES) {
          await expect(openTokens(table, closedColumn)).resolves.toEqual([
            7, 8,
          ]);
        }
      }
    );
  });

  describe('markEmailVerifiedAfterReset', () => {
    it.each(planCases)(
      'keeps the password a reset just set on an unconfirmed account with %s',
      async (plan) => {
        await planStates[plan]();

        await repository.markEmailVerifiedAfterReset('7');

        const user = await account();
        expect(Boolean(user.email_verified)).toBe(true);
        expect(user.password).toBe(STORED_HASH);
        await expect(sessions()).resolves.toEqual(['someone-else']);
      }
    );

    it.each(OPEN_ACCESS_TABLES)(
      'closes the %s of an unconfirmed account',
      async (table, closedColumn) => {
        await repository.markEmailVerifiedAfterReset('7');

        await expect(openTokens(table, closedColumn)).resolves.toEqual([8]);
      }
    );

    it('changes nothing but the flag on a confirmed account', async () => {
      await planStates['an active plan']();
      await confirmAlready();

      await repository.markEmailVerifiedAfterReset('7');

      expect((await account()).password).toBe(STORED_HASH);
      await expect(sessions()).resolves.toHaveLength(2);
      for (const [table, closedColumn] of OPEN_ACCESS_TABLES) {
        await expect(openTokens(table, closedColumn)).resolves.toEqual([7, 8]);
      }
    });
  });
});
