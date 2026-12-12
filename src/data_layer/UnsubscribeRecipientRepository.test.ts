import type { Knex } from 'knex';

import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';

import { UnsubscribeRecipientRepository } from './UnsubscribeRecipientRepository';

describe('UnsubscribeRecipientRepository', () => {
  let database: Knex;
  let repo: UnsubscribeRecipientRepository;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    await database('users').insert({
      id: 7,
      email: 'holder@example.com',
      language: 'de',
    });
    repo = new UnsubscribeRecipientRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  it.each([
    ['re_engagement_emails', { user_id: 7, token: 'tok' }],
    ['inactivity_emails', { user_id: 7, token: 'tok' }],
    ['price_lock_in_emails', { user_id: 7, token: 'tok' }],
    [
      'pass_winback_notifications',
      { user_id: 7, campaign: 'pass_ending:3', token: 'tok' },
    ],
    [
      'pass_winback_notifications',
      { user_id: 7, campaign: 'ai_gift_reminder', token: 'tok' },
    ],
  ])('resolves a %s token to its account and address', async (table, row) => {
    await database(table).insert(row);

    expect(await repo.findByToken('tok')).toEqual({
      userId: 7,
      email: 'holder@example.com',
      language: 'de',
    });
  });

  it('resolves an abandoned-checkout token of an account holder to the account', async () => {
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_1',
      user_email: 'holder@example.com',
      token: 'tok',
    });

    expect(await repo.findByToken('tok')).toEqual({
      userId: 7,
      email: 'holder@example.com',
      language: 'de',
    });
  });

  it('resolves an abandoned-checkout token of a guest to the address alone', async () => {
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_2',
      user_email: 'guest@example.com',
      token: 'tok',
    });

    expect(await repo.findByToken('tok')).toEqual({
      userId: null,
      email: 'guest@example.com',
      language: null,
    });
  });

  it('finds nothing for a token whose account row is gone', async () => {
    await database('inactivity_emails').insert({ user_id: 99, token: 'tok' });

    expect(await repo.findByToken('tok')).toBeNull();
  });

  it('finds nothing for a token no email carried', async () => {
    await database('inactivity_emails').insert({ user_id: 7, token: 'tok' });

    expect(await repo.findByToken('other')).toBeNull();
  });
});
