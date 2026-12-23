import type { Knex } from 'knex';
import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';
import { AbandonedCheckoutRecoveryRepository } from './AbandonedCheckoutRecoveryRepository';

describe('AbandonedCheckoutRecoveryRepository', () => {
  let database: Knex;
  let repository: AbandonedCheckoutRecoveryRepository;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    repository = new AbandonedCheckoutRecoveryRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('returns null for an unknown token', async () => {
    expect(await repository.getRecoveryByToken('missing-token')).toBeNull();
  });

  it('returns the recovery link of an email already sent', async () => {
    const expiresAt = new Date('2026-07-05T00:00:00Z');
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_abc',
      user_email: 'alice@example.com',
      token: 'tok-1',
      recovery_url: 'https://buy.stripe.com/r/live_abc',
      recovery_url_expires_at: expiresAt,
    });

    expect(await repository.getRecoveryByToken('tok-1')).toEqual({
      recoveryUrl: 'https://buy.stripe.com/r/live_abc',
      recoveryUrlExpiresAt: expiresAt,
    });
  });

  it('returns no recovery link for a row stored without one', async () => {
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'bulk:tok-2',
      user_email: 'alice@example.com',
      token: 'tok-2',
    });

    expect(await repository.getRecoveryByToken('tok-2')).toEqual({
      recoveryUrl: null,
      recoveryUrlExpiresAt: null,
    });
  });
});
