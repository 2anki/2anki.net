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
  ['magic_tokens', 'owner', 'used_at'],
] as const;

describe('confirming through the unlock prompt with other paid access beside an own-address plan', () => {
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
      t.boolean('patreon').notNullable().defaultTo(false);
      t.boolean('ankify_access').notNullable().defaultTo(false);
      t.text('reset_token').nullable();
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
    await database.schema.createTable('user_passes', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('kind').notNullable();
      t.timestamp('expires_at').notNullable();
      t.text('stripe_payment_intent_id').notNullable();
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
    await database('subscriptions').insert({
      email: ADDRESS,
      active: true,
      payload: JSON.stringify({ id: 'sub_1', status: 'active', metadata: {} }),
      created_at: SUBSCRIBED,
    });
    repository = new UsersRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  const otherAccess: Record<string, () => Promise<unknown>> = {
    'an Ankify grant': () =>
      database('users').where({ id: 7 }).update({ ankify_access: true }),
    'a live pass': () =>
      database('user_passes').insert({
        user_id: 7,
        kind: '7d',
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        stripe_payment_intent_id: 'pi_1',
      }),
  };

  it.each(Object.keys(otherAccess))(
    'ends the access and password of an unconfirmed account with an active plan on its address and %s',
    async (state) => {
      await otherAccess[state]();

      await expect(
        repository.markEmailVerifiedKeepingPaidAccess('7')
      ).resolves.toBe(true);

      const user = await database('users').where({ id: 7 }).first();
      expect(Boolean(user.email_verified)).toBe(true);
      expect(isRetiredPassword(user.password)).toBe(true);
      expect(user.password).toBe(`retired:${STORED_HASH}`);
      await expect(database('access_tokens').pluck('token')).resolves.toEqual([
        'someone-else',
      ]);
      for (const [table, ownerColumn, closedColumn] of OPEN_ACCESS_TABLES) {
        await expect(
          database(table).whereNull(closedColumn).pluck(ownerColumn)
        ).resolves.toEqual([8]);
      }
    }
  );
});
