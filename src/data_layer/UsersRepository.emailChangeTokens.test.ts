import knex, { Knex } from 'knex';

import UsersRepository from './UsersRepository';

const NOW = new Date('2026-10-01T12:00:00.000Z');
const LATER = new Date('2026-10-01T13:00:00.000Z');

describe('UsersRepository email change voids links mailed to the old address', () => {
  let database: Knex;
  let repo: UsersRepository;

  beforeEach(async () => {
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.boolean('email_verified').notNullable().defaultTo(true);
      t.text('stripe_customer_id').nullable();
      t.text('created_at').nullable();
      t.text('reset_token').nullable();
      t.timestamp('reset_token_expires_at').nullable();
      t.timestamp('reset_token_used_at').nullable();
      t.boolean('disposable_email').notNullable().defaultTo(false);
    });
    await database.schema.createTable('subscriptions', (t) => {
      t.increments('id').primary();
      t.text('email');
      t.text('linked_email');
      t.boolean('active').defaultTo(false);
      t.text('payload');
      t.text('created_at');
    });
    await database.schema.createTable('email_change_tokens', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.timestamp('expires_at').notNullable();
      t.timestamp('consumed_at').nullable();
    });
    await database.schema.createTable('pause_resume_warning_notices', (t) => {
      t.increments('id').primary();
      t.text('subscription_email').notNullable();
      t.timestamp('resumes_at').notNullable();
    });
    await database.schema.createTable('magic_tokens', (t) => {
      t.increments('id').primary();
      t.text('token').notNullable();
      t.integer('owner').notNullable();
      t.timestamp('expires_at').notNullable();
      t.timestamp('used_at').nullable();
    });
    repo = new UsersRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  async function seedUserWithPendingLinks(email: string): Promise<number> {
    const [{ id }] = await database('users')
      .insert({
        email,
        reset_token: 'pending-reset',
        reset_token_expires_at: LATER,
      })
      .returning('id');
    await database('magic_tokens').insert([
      { token: 'pending-magic', owner: id, expires_at: LATER },
      { token: 'used-magic', owner: id, expires_at: LATER, used_at: NOW },
    ]);
    return id as number;
  }

  async function unusedMagicTokens(owner: number) {
    return database('magic_tokens').where({ owner }).whereNull('used_at');
  }

  it('clears the reset token and spends magic links on a confirmed change', async () => {
    const userId = await seedUserWithPendingLinks('old@example.com');
    const [{ id: tokenId }] = await database('email_change_tokens')
      .insert({ user_id: userId, expires_at: LATER })
      .returning('id');

    const result = await repo.applyEmailChange({
      userId,
      newEmail: 'new@example.com',
      tokenId: tokenId as number,
      now: NOW,
    });

    expect(result).toEqual({ ok: true });
    const user = await database('users').where({ id: userId }).first();
    expect(user).toMatchObject({
      email: 'new@example.com',
      reset_token: null,
      reset_token_expires_at: null,
    });
    expect(await unusedMagicTokens(userId)).toEqual([]);
  });

  it.each([
    [true, false],
    [false, true],
  ])(
    'moves the throwaway flag from %s to %s with the confirmed address',
    async (before, after) => {
      const userId = await seedUserWithPendingLinks('old@example.com');
      await database('users')
        .where({ id: userId })
        .update({ disposable_email: before });
      const [{ id: tokenId }] = await database('email_change_tokens')
        .insert({ user_id: userId, expires_at: LATER })
        .returning('id');

      await repo.applyEmailChange({
        userId,
        newEmail: 'new@example.com',
        tokenId: tokenId as number,
        disposableEmail: after,
        now: NOW,
      });

      const user = await database('users').where({ id: userId }).first();
      expect(Boolean(user.disposable_email)).toBe(after);
    }
  );

  it.each([
    [true, false],
    [false, true],
  ])(
    'moves the throwaway flag from %s to %s on an ops change',
    async (before, after) => {
      const userId = await seedUserWithPendingLinks('old@example.com');
      await database('users')
        .where({ id: userId })
        .update({ disposable_email: before });

      await repo.changeEmailAndRelinkSubscriptions(
        'old@example.com',
        'new@example.com',
        after
      );

      const user = await database('users').where({ id: userId }).first();
      expect(Boolean(user.disposable_email)).toBe(after);
    }
  );

  it('clears the reset token and spends magic links on an ops change', async () => {
    const userId = await seedUserWithPendingLinks('old@example.com');
    const otherId = await seedUserWithPendingLinks('other@example.com');

    await database('email_change_tokens').insert({
      user_id: userId,
      expires_at: LATER,
    });

    await repo.changeEmailAndRelinkSubscriptions(
      'Old@Example.com',
      'new@example.com'
    );

    expect(
      await database('email_change_tokens')
        .where({ user_id: userId })
        .whereNull('consumed_at')
    ).toEqual([]);

    const user = await database('users').where({ id: userId }).first();
    expect(user).toMatchObject({
      email: 'new@example.com',
      reset_token: null,
      reset_token_expires_at: null,
    });
    expect(await unusedMagicTokens(userId)).toEqual([]);
    const other = await database('users').where({ id: otherId }).first();
    expect(other).toMatchObject({ reset_token: 'pending-reset' });
    expect(await unusedMagicTokens(otherId)).toHaveLength(1);
  });

  describe('with a plan paid from the old address', () => {
    const SUBSCRIBED = '2026-02-01T00:00:00.000Z';
    const SIGNED_UP_LATER = '2026-03-01T00:00:00.000Z';

    const changeEmail = async (userId: number) => {
      const [{ id: tokenId }] = await database('email_change_tokens')
        .insert({ user_id: userId, expires_at: LATER })
        .returning('id');
      return repo.applyEmailChange({
        userId,
        newEmail: 'new@example.com',
        tokenId: tokenId as number,
        now: NOW,
      });
    };

    const seedRow = () =>
      database('subscriptions').insert({
        email: 'old@example.com',
        linked_email: 'owner@example.com',
        payload: JSON.stringify({ id: 'sub_1', metadata: {} }),
        created_at: SUBSCRIBED,
      });

    it('leaves the plan with its owner when the account never proved the address', async () => {
      const userId = await seedUserWithPendingLinks('old@example.com');
      await database('users').where({ id: userId }).update({
        email_verified: false,
        created_at: SIGNED_UP_LATER,
        stripe_customer_id: 'cus_stamped',
      });
      await seedRow();

      await changeEmail(userId);

      const row = await database('subscriptions')
        .where({ email: 'old@example.com' })
        .first();
      const user = await database('users').where({ id: userId }).first();
      expect(row.linked_email).toBe('owner@example.com');
      expect(user.stripe_customer_id).toBeNull();
    });

    it('leaves a plan the account pays for someone else with that person', async () => {
      const userId = await seedUserWithPendingLinks('old@example.com');
      await database('users').where({ id: userId }).update({
        email_verified: true,
        stripe_customer_id: 'cus_own',
      });
      await seedRow();

      await changeEmail(userId);

      const row = await database('subscriptions')
        .where({ email: 'old@example.com' })
        .first();
      const user = await database('users').where({ id: userId }).first();
      expect(row.linked_email).toBe('owner@example.com');
      expect(user.stripe_customer_id).toBe('cus_own');
    });

    it('moves a plan the account bought itself, with its customer', async () => {
      const userId = await seedUserWithPendingLinks('old@example.com');
      await database('users').where({ id: userId }).update({
        email_verified: false,
        created_at: SIGNED_UP_LATER,
        stripe_customer_id: 'cus_own',
      });
      await database('subscriptions').insert({
        email: 'old@example.com',
        payload: JSON.stringify({
          id: 'sub_1',
          metadata: { user_id: String(userId) },
        }),
        created_at: SUBSCRIBED,
      });

      await changeEmail(userId);

      const row = await database('subscriptions')
        .where({ email: 'old@example.com' })
        .first();
      const user = await database('users').where({ id: userId }).first();
      expect(row.linked_email).toBe('new@example.com');
      expect(user.stripe_customer_id).toBe('cus_own');
    });

    it('clears a customer when no row shows the account owned it', async () => {
      const userId = await seedUserWithPendingLinks('old@example.com');
      await database('users').where({ id: userId }).update({
        email_verified: false,
        stripe_customer_id: 'cus_minted',
      });

      await changeEmail(userId);

      const user = await database('users').where({ id: userId }).first();
      expect(user.stripe_customer_id).toBeNull();
    });

    it('refuses a move onto an address a plan is paid from', async () => {
      const userId = await seedUserWithPendingLinks('someone@example.com');
      await database('subscriptions').insert({
        email: 'new@example.com',
        active: true,
        payload: JSON.stringify({ id: 'sub_2' }),
        created_at: SUBSCRIBED,
      });

      const result = await changeEmail(userId);

      expect(result).toEqual({ ok: false, reason: 'email_taken' });
    });

    it('allows a move onto an address whose plan ended', async () => {
      const userId = await seedUserWithPendingLinks('someone@example.com');
      await database('subscriptions').insert({
        email: 'new@example.com',
        active: false,
        payload: JSON.stringify({ id: 'sub_2', status: 'canceled' }),
        created_at: SUBSCRIBED,
      });

      const result = await changeEmail(userId);

      expect(result).toEqual({ ok: true });
    });

    it('refuses a move onto a row linked to this account, which a Stripe edit can plant', async () => {
      const userId = await seedUserWithPendingLinks('owner@example.com');
      await database('subscriptions').insert({
        email: 'new@example.com',
        linked_email: 'owner@example.com',
        active: true,
        payload: JSON.stringify({ id: 'sub_2' }),
        created_at: SUBSCRIBED,
      });

      const result = await changeEmail(userId);

      expect(result).toEqual({ ok: false, reason: 'email_taken' });
    });

    it('keeps a plan linked to an unverified account on its new address', async () => {
      const userId = await seedUserWithPendingLinks('owner@example.com');
      await database('users')
        .where({ id: userId })
        .update({ email_verified: false, created_at: SIGNED_UP_LATER });
      await seedRow();

      await changeEmail(userId);

      const row = await database('subscriptions')
        .where({ email: 'old@example.com' })
        .first();
      expect(row.linked_email).toBe('new@example.com');
    });
  });

  it('leaves pending links alone when the change is refused', async () => {
    const userId = await seedUserWithPendingLinks('old@example.com');
    await seedUserWithPendingLinks('taken@example.com');
    const [{ id: tokenId }] = await database('email_change_tokens')
      .insert({ user_id: userId, expires_at: LATER })
      .returning('id');

    const result = await repo.applyEmailChange({
      userId,
      newEmail: 'taken@example.com',
      tokenId: tokenId as number,
      now: NOW,
    });

    expect(result).toEqual({ ok: false, reason: 'email_taken' });
    const user = await database('users').where({ id: userId }).first();
    expect(user).toMatchObject({ reset_token: 'pending-reset' });
    expect(await unusedMagicTokens(userId)).toHaveLength(1);
  });
});
