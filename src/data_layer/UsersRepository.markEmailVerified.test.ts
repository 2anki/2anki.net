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
  ['magic_tokens', 'owner', 'used_at'],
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
    repository = new UsersRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  const ownAddressPlan = (active: boolean, status?: string) =>
    database('subscriptions').insert({
      email: ADDRESS,
      active,
      payload: JSON.stringify({ id: 'sub_1', status, metadata: {} }),
      created_at: SUBSCRIBED,
    });
  const pass = (expiresAt: Date) =>
    database('user_passes').insert({
      user_id: 7,
      kind: '7d',
      expires_at: expiresAt,
      stripe_payment_intent_id: 'pi_1',
    });
  const inAWeek = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const aWeekAgo = () => new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const unpaidStates = {
    'no plan': async () => undefined,
    'a plan on its address that ended': () => ownAddressPlan(false, 'canceled'),
    'a pass that ran out': () => pass(aWeekAgo()),
    'an ended plan linked from another address': () =>
      database('subscriptions').insert({
        email: 'payer@elsewhere.example',
        linked_email: ADDRESS,
        active: false,
      }),
  };
  const ownAddressPlanStates = {
    'an active plan on its address': () => ownAddressPlan(true),
    'an active plan on its address and lifetime access': async () => {
      await ownAddressPlan(true);
      await database('users').where({ id: 7 }).update({ patreon: true });
    },
  };
  const paidElsewhereStates = {
    'lifetime access': () =>
      database('users').where({ id: 7 }).update({ patreon: true }),
    'an Ankify grant': () =>
      database('users').where({ id: 7 }).update({ ankify_access: true }),
    'a live pass': () => pass(inAWeek()),
    'an active plan linked from another address': () =>
      database('subscriptions').insert({
        email: 'payer@elsewhere.example',
        linked_email: ADDRESS,
        active: true,
      }),
  };
  type StateTable = Record<string, () => Promise<unknown>>;
  const cases = (states: StateTable) => Object.keys(states);
  const allStates: StateTable = {
    ...unpaidStates,
    ...ownAddressPlanStates,
    ...paidElsewhereStates,
  };

  const account = () => database('users').where({ id: 7 }).first();
  const sessions = () => database('access_tokens').pluck('token');
  const openTokens = (
    table: string,
    ownerColumn: string,
    closedColumn: string
  ) => database(table).whereNull(closedColumn).pluck(ownerColumn);
  const confirmAlready = () =>
    database('users').where({ id: 7 }).update({ email_verified: true });

  const expectAccessEnded = async () => {
    await expect(sessions()).resolves.toEqual(['someone-else']);
    for (const [table, ownerColumn, closedColumn] of OPEN_ACCESS_TABLES) {
      await expect(
        openTokens(table, ownerColumn, closedColumn)
      ).resolves.toEqual([8]);
    }
  };
  const expectAccessUntouched = async () => {
    await expect(sessions()).resolves.toHaveLength(2);
    for (const [table, ownerColumn, closedColumn] of OPEN_ACCESS_TABLES) {
      await expect(
        openTokens(table, ownerColumn, closedColumn)
      ).resolves.toEqual([7, 8]);
    }
  };
  const expectPasswordRetired = async () => {
    const user = await account();
    expect(Boolean(user.email_verified)).toBe(true);
    expect(isRetiredPassword(user.password)).toBe(true);
    expect(user.password).toBe(`retired:${STORED_HASH}`);
    expect(bcrypt.compareSync('any password', user.password)).toBe(false);
  };
  const expectOnlyFlagChanged = async () => {
    const user = await account();
    expect(Boolean(user.email_verified)).toBe(true);
    expect(user.password).toBe(STORED_HASH);
    await expectAccessUntouched();
  };

  describe('markEmailVerifiedKeepingPaidAccess', () => {
    it.each(cases(unpaidStates))(
      'ends the access and password of an unconfirmed account with %s',
      async (state) => {
        await allStates[state]();

        await expect(
          repository.markEmailVerifiedKeepingPaidAccess('7')
        ).resolves.toBe(true);

        await expectPasswordRetired();
        await expectAccessEnded();
      }
    );

    it.each(cases(ownAddressPlanStates))(
      'ends the access and password of an unconfirmed account with %s',
      async (state) => {
        await allStates[state]();

        await expect(
          repository.markEmailVerifiedKeepingPaidAccess('7')
        ).resolves.toBe(true);

        await expectPasswordRetired();
        await expectAccessEnded();
      }
    );

    it.each(cases(paidElsewhereStates))(
      'changes nothing but the flag on an unconfirmed account with %s',
      async (state) => {
        await allStates[state]();

        await expect(
          repository.markEmailVerifiedKeepingPaidAccess('7')
        ).resolves.toBe(false);

        await expectOnlyFlagChanged();
      }
    );

    it.each(cases(allStates))(
      'changes nothing but the flag on a confirmed account with %s',
      async (state) => {
        await allStates[state]();
        await confirmAlready();

        await expect(
          repository.markEmailVerifiedKeepingPaidAccess('7')
        ).resolves.toBe(false);

        await expectOnlyFlagChanged();
      }
    );

    it('keeps the reset token a magic-link reset just set', async () => {
      await database('users')
        .where({ id: 7 })
        .update({ reset_token: 'reset-token-from-the-link' });

      await repository.markEmailVerifiedKeepingPaidAccess('7');

      const user = await account();
      expect(user.reset_token).toBe('reset-token-from-the-link');
      expect(isRetiredPassword(user.password)).toBe(true);
    });

    it('says it ended earlier access on the first confirmation only', async () => {
      await expect(
        repository.markEmailVerifiedKeepingPaidAccess('7')
      ).resolves.toBe(true);
      await expect(
        repository.markEmailVerifiedKeepingPaidAccess('7')
      ).resolves.toBe(false);
    });

    it('leaves a session created after the first confirmation alone on a second one', async () => {
      await repository.markEmailVerifiedKeepingPaidAccess('7');
      await database('access_tokens').insert({ owner: 7, token: 'after' });

      await repository.markEmailVerifiedKeepingPaidAccess('7');

      await expect(sessions()).resolves.toEqual(['someone-else', 'after']);
    });

    it('flips the flag with a conditional update before it reads or changes anything else', async () => {
      const statements: string[] = [];
      database.on('query', (query: { sql: string }) => {
        statements.push(query.sql);
      });

      await repository.markEmailVerifiedKeepingPaidAccess('7');

      expect(statements[0]).toMatch(/^begin/i);
      expect(statements[1]).toBe(
        'update `users` set `email_verified` = ? where `id` = ? and `email_verified` = ?'
      );
      const firstEnd = statements.findIndex((sql) =>
        sql.startsWith('delete from `access_tokens`')
      );
      expect(firstEnd).toBeGreaterThan(1);
    });
  });

  describe('markEmailVerifiedEndingEarlierAccess', () => {
    it.each(cases(allStates))(
      'ends the access and password of an unconfirmed account with %s',
      async (state) => {
        await allStates[state]();

        await expect(
          repository.markEmailVerifiedEndingEarlierAccess('7')
        ).resolves.toBe(true);

        await expectPasswordRetired();
        await expectAccessEnded();
      }
    );

    it.each(cases(allStates))(
      'changes nothing but the flag on a confirmed account with %s',
      async (state) => {
        await allStates[state]();
        await confirmAlready();

        await expect(
          repository.markEmailVerifiedEndingEarlierAccess('7')
        ).resolves.toBe(false);

        await expectOnlyFlagChanged();
      }
    );
  });

  describe('markEmailVerifiedAfterReset', () => {
    it.each(cases(allStates))(
      'ends the access but keeps the password a reset just set on an unconfirmed account with %s',
      async (state) => {
        await allStates[state]();

        await expect(repository.markEmailVerifiedAfterReset('7')).resolves.toBe(
          true
        );

        const user = await account();
        expect(Boolean(user.email_verified)).toBe(true);
        expect(user.password).toBe(STORED_HASH);
        await expectAccessEnded();
      }
    );

    it.each(cases(allStates))(
      'changes nothing but the flag on a confirmed account with %s',
      async (state) => {
        await allStates[state]();
        await confirmAlready();

        await expect(repository.markEmailVerifiedAfterReset('7')).resolves.toBe(
          false
        );

        await expectOnlyFlagChanged();
      }
    );
  });

  describe('markEmailVerifiedBeforeReset', () => {
    const NEW_HASH = 'hash-of-the-new-password';
    const setNewPassword = () =>
      database('users').where({ id: 7 }).update({ password: NEW_HASH });

    it.each([...cases(unpaidStates), ...cases(ownAddressPlanStates)])(
      'ends the access and password of an unconfirmed account with %s at the link click',
      async (state) => {
        await allStates[state]();

        await expect(
          repository.markEmailVerifiedBeforeReset('7')
        ).resolves.toBe(true);

        await expectPasswordRetired();
        await expectAccessEnded();
      }
    );

    it.each(cases(paidElsewhereStates))(
      'leaves an unconfirmed account with %s unconfirmed and untouched at the link click',
      async (state) => {
        await allStates[state]();

        await expect(
          repository.markEmailVerifiedBeforeReset('7')
        ).resolves.toBe(false);

        const user = await account();
        expect(Boolean(user.email_verified)).toBe(false);
        expect(user.password).toBe(STORED_HASH);
        await expectAccessUntouched();
      }
    );

    it.each(cases(allStates))(
      'ends the access and keeps the new password when the link click is followed by a new password, with %s',
      async (state) => {
        await allStates[state]();

        await repository.markEmailVerifiedBeforeReset('7');
        await setNewPassword();
        await repository.markEmailVerifiedAfterReset('7');

        const user = await account();
        expect(Boolean(user.email_verified)).toBe(true);
        expect(user.password).toBe(NEW_HASH);
        await expectAccessEnded();
      }
    );

    it.each(cases(allStates))(
      'changes nothing but the flag on a confirmed account with %s',
      async (state) => {
        await allStates[state]();
        await confirmAlready();

        await expect(
          repository.markEmailVerifiedBeforeReset('7')
        ).resolves.toBe(false);

        await expectOnlyFlagChanged();
      }
    );

    it('keeps the reset token the link just set', async () => {
      await database('users')
        .where({ id: 7 })
        .update({ reset_token: 'reset-token-from-the-link', patreon: true });

      await repository.markEmailVerifiedBeforeReset('7');

      const user = await account();
      expect(user.reset_token).toBe('reset-token-from-the-link');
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
      .firstConfirmationQuery(pg, '7')
      .toSQL();

    expect(sql).toBe(
      'update "users" set "email_verified" = ? where "id" = ? and "email_verified" = ?'
    );
    expect(bindings).toEqual([true, '7', false]);
  });

  it('reads the current password under a share lock, so it waits for a confirmation in flight', () => {
    const { sql, bindings } = repository.currentPasswordQuery('7').toSQL();

    expect(sql).toBe(
      'select "password" from "users" where "id" = ? limit ? for share'
    );
    expect(bindings).toEqual(['7', 1]);
  });
});
