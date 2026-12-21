import knex, { Knex } from 'knex';
import { ReEngagementRepository } from './ReEngagementRepository';

describe('ReEngagementRepository.findByToken — abandoned checkout path', () => {
  let database: Knex;
  let repo: ReEngagementRepository;

  beforeEach(async () => {
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });

    await database.schema.createTable('re_engagement_emails', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('token').unique();
    });

    await database.schema.createTable('inactivity_emails', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('token').unique();
    });

    await database.schema.createTable('price_lock_in_emails', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('token').unique();
    });

    await database.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable().unique();
      t.text('name').notNullable().defaultTo('');
    });

    await database.schema.createTable(
      'abandoned_checkout_recovery_emails',
      (t) => {
        t.text('session_id').primary();
        t.text('user_email').notNullable();
        t.timestamp('sent_at').notNullable().defaultTo(database.fn.now());
        t.string('token', 128).nullable().unique();
      }
    );

    await database.schema.createTable('pass_winback_notifications', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.string('campaign').notNullable();
      t.string('token').notNullable();
    });

    repo = new ReEngagementRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('returns null when token is not in any table', async () => {
    const result = await repo.findByToken('ghost-token');
    expect(result).toBeNull();
  });

  it('resolves abandoned checkout token to the correct userId via email join', async () => {
    const [user] = await database('users')
      .insert({ email: 'buyer@example.com', name: 'Buyer' })
      .returning('id');
    const userId = typeof user === 'object' ? user.id : user;

    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_test_xyz',
      user_email: 'buyer@example.com',
      token: 'unsubscribe-tok',
    });

    const result = await repo.findByToken('unsubscribe-tok');

    expect(result).not.toBeNull();
    expect(result?.userId).toBe(userId);
  });

  it('returns null when token exists in abandoned checkout but user email has no matching user', async () => {
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_orphan',
      user_email: 'ghost@example.com',
      token: 'orphan-tok',
    });

    const result = await repo.findByToken('orphan-tok');

    expect(result).toBeNull();
  });

  it('resolves the token of a day-three email already delivered, so its links keep working', async () => {
    await database('re_engagement_emails').insert({
      user_id: 17,
      token: 'delivered-day-three-tok',
    });

    const result = await repo.findByToken('delivered-day-three-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 17 });
  });

  it('resolves an inactivity warning token to its userId', async () => {
    await database('inactivity_emails').insert({
      user_id: 42,
      token: 'inactivity-tok',
    });

    const result = await repo.findByToken('inactivity-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 42 });
  });

  it('resolves a pass-ending token to its userId', async () => {
    await database('pass_winback_notifications').insert({
      user_id: 61,
      campaign: 'pass_ending:7',
      token: 'pass-ending-tok',
    });

    const result = await repo.findByToken('pass-ending-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 61 });
  });

  it('resolves an AI gift reminder token to its userId, so its unsubscribe link works', async () => {
    await database('pass_winback_notifications').insert({
      user_id: 63,
      campaign: 'ai_gift_reminder',
      token: 'gift-reminder-tok',
    });

    const result = await repo.findByToken('gift-reminder-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 63 });
  });

  it('never answers another email token with an AI gift reminder row', async () => {
    await database('pass_winback_notifications').insert([
      { user_id: 63, campaign: 'ai_gift_reminder', token: 'gift-reminder-tok' },
      { user_id: 61, campaign: 'pass_ending:7', token: 'pass-ending-tok' },
    ]);

    const result = await repo.findByToken('pass-ending-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 61 });
  });

  it('resolves a price lock-in token to its userId', async () => {
    await database('price_lock_in_emails').insert({
      user_id: 99,
      token: 'price-lock-tok',
    });

    const result = await repo.findByToken('price-lock-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 99 });
  });

  it('resolves a pass win-back token to its userId', async () => {
    await database('pass_winback_notifications').insert({
      user_id: 55,
      campaign: 'winback-2026-fall',
      token: 'winback-tok',
    });

    const result = await repo.findByToken('winback-tok');

    expect(result).toEqual({ id: expect.any(Number), userId: 55 });
  });

  it('does not find abandoned checkout token when searching other tables', async () => {
    await database('users').insert({
      email: 'buyer2@example.com',
      name: 'Buyer2',
    });
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_other',
      user_email: 'buyer2@example.com',
      token: 'checkout-only-tok',
    });

    const reEngResult = await database('re_engagement_emails')
      .where({ token: 'checkout-only-tok' })
      .first();
    expect(reEngResult).toBeUndefined();

    const repoResult = await repo.findByToken('checkout-only-tok');
    expect(repoResult).not.toBeNull();
  });
});
