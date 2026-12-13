import bcrypt from 'bcryptjs';
import knex, { Knex } from 'knex';

import UsersRepository from './UsersRepository';
import { isRetiredPassword } from '../lib/User/retiredPassword';

const ADDRESS = 'payer@example.com';
const SUBSCRIBED = '2026-02-01T00:00:00.000Z';
const SIGNED_UP_LATER = '2026-03-01T00:00:00.000Z';
const STORED_HASH = 'stored-password-hash';

const OPEN_ACCESS_TABLES = [
  ['mcp_access_tokens', 'user_id', 'revoked_at'],
  ['mcp_refresh_tokens', 'user_id', 'revoked_at'],
  ['email_change_tokens', 'user_id', 'consumed_at'],
  ['mcp_authorization_codes', 'user_id', 'consumed_at'],
  ['ankify_session_tokens', 'owner', 'revoked_at'],
  ['api_keys', 'user_id', 'revoked_at'],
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
    for (const [table, ownerColumn, closedColumn] of OPEN_ACCESS_TABLES) {
      await database.schema.createTable(table, (t) => {
        t.integer(ownerColumn).notNullable();
        t.timestamp(closedColumn).nullable();
      });
      await database(table).insert([
        { [ownerColumn]: 7 },
        { [ownerColumn]: 8 },
      ]);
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
  const openTokens = (
    table: string,
    ownerColumn: string,
    closedColumn: string
  ) => database(table).whereNull(closedColumn).pluck(ownerColumn);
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
        expect(isRetiredPassword(user.password)).toBe(true);
        expect(bcrypt.compareSync('any password', user.password)).toBe(false);
        await expect(sessions()).resolves.toEqual(['someone-else']);
      }
    );

    it('says it ended earlier access on the first confirmation only', async () => {
      await expect(
        repository.markEmailVerifiedEndingEarlierAccess('7')
      ).resolves.toBe(true);
      await expect(
        repository.markEmailVerifiedEndingEarlierAccess('7')
      ).resolves.toBe(false);
    });

    it('leaves a session created after the first confirmation alone on a second one', async () => {
      await repository.markEmailVerifiedEndingEarlierAccess('7');
      await database('access_tokens').insert({ owner: 7, token: 'after' });

      await repository.markEmailVerifiedEndingEarlierAccess('7');

      await expect(sessions()).resolves.toEqual(['someone-else', 'after']);
    });

    it('flips the flag with a conditional update before it ends any access', async () => {
      const statements: string[] = [];
      database.on('query', (query: { sql: string }) => {
        statements.push(query.sql);
      });

      await repository.markEmailVerifiedEndingEarlierAccess('7');

      const touchingAccount = statements.filter((sql) =>
        sql.includes('`users`')
      );
      expect(touchingAccount).toHaveLength(1);
      expect(touchingAccount[0]).toMatch(
        /^update `users` set .* where `id` = \? and `email_verified` = \?$/
      );
      const flip = statements.indexOf(touchingAccount[0]);
      const firstEnd = statements.findIndex((sql) =>
        sql.startsWith('delete from `access_tokens`')
      );
      expect(firstEnd).toBeGreaterThan(flip);
    });

    it.each(OPEN_ACCESS_TABLES)(
      'closes the %s of an unconfirmed account',
      async (table, ownerColumn, closedColumn) => {
        await repository.markEmailVerifiedEndingEarlierAccess('7');

        await expect(
          openTokens(table, ownerColumn, closedColumn)
        ).resolves.toEqual([8]);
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
        for (const [table, ownerColumn, closedColumn] of OPEN_ACCESS_TABLES) {
          await expect(
            openTokens(table, ownerColumn, closedColumn)
          ).resolves.toEqual([7, 8]);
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
      async (table, ownerColumn, closedColumn) => {
        await repository.markEmailVerifiedAfterReset('7');

        await expect(
          openTokens(table, ownerColumn, closedColumn)
        ).resolves.toEqual([8]);
      }
    );

    it('says it ended earlier access on the first confirmation only', async () => {
      await expect(repository.markEmailVerifiedAfterReset('7')).resolves.toBe(
        true
      );
      await expect(repository.markEmailVerifiedAfterReset('7')).resolves.toBe(
        false
      );
    });

    it('changes nothing but the flag on a confirmed account', async () => {
      await planStates['an active plan']();
      await confirmAlready();

      await repository.markEmailVerifiedAfterReset('7');

      expect((await account()).password).toBe(STORED_HASH);
      await expect(sessions()).resolves.toHaveLength(2);
      for (const [table, ownerColumn, closedColumn] of OPEN_ACCESS_TABLES) {
        await expect(
          openTokens(table, ownerColumn, closedColumn)
        ).resolves.toEqual([7, 8]);
      }
    });
  });
});

describe('UsersRepository email confirmation SQL (pg dialect)', () => {
  const pg = knex({ client: 'pg' });
  const repository = new UsersRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('flips only a row that is still unconfirmed, so a second proof ends nothing', () => {
    const { sql, bindings } = repository
      .firstConfirmationQuery(pg, '7', { password: 'retired:x' })
      .toSQL();

    expect(sql).toBe(
      'update "users" set "email_verified" = ?, "password" = ? where "id" = ? and "email_verified" = ?'
    );
    expect(bindings).toEqual([true, 'retired:x', '7', false]);
  });

  it('reads the current password under a share lock, so it waits for a confirmation in flight', () => {
    const { sql, bindings } = repository.currentPasswordQuery('7').toSQL();

    expect(sql).toBe(
      'select "password" from "users" where "id" = ? limit ? for share'
    );
    expect(bindings).toEqual(['7', 1]);
  });
});
