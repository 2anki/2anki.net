import type { Knex } from 'knex';

import { EmailOptOutRepository } from '../../data_layer/EmailOptOutRepository';
import { EmailPreferencesRepository } from '../../data_layer/EmailPreferencesRepository';
import { UnsubscribeRecipientRepository } from '../../data_layer/UnsubscribeRecipientRepository';
import { emailHash } from '../../lib/emailHash';
import { createUnsubscribeDatabase } from '../../test/fakes/unsubscribeDatabase';
import { UnsubscribeByTokenUseCase } from './UnsubscribeByTokenUseCase';

describe('UnsubscribeByTokenUseCase', () => {
  let database: Knex;
  let useCase: UnsubscribeByTokenUseCase;
  let optOuts: EmailOptOutRepository;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    optOuts = new EmailOptOutRepository(database);
    useCase = new UnsubscribeByTokenUseCase(
      new UnsubscribeRecipientRepository(database),
      optOuts,
      new EmailPreferencesRepository(database)
    );
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('reports an account holder as unsubscribed with an account', async () => {
    await database('users').insert({ id: 7, email: 'holder@example.com' });
    await database('inactivity_emails').insert({ user_id: 7, token: 'tok' });

    expect(await useCase.execute('tok')).toEqual({
      status: 'unsubscribed',
      hasAccount: true,
      language: null,
    });
  });

  it('reports a guest as unsubscribed without an account', async () => {
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_1',
      user_email: 'guest@example.com',
      token: 'tok',
    });

    expect(await useCase.execute('tok')).toEqual({
      status: 'unsubscribed',
      hasAccount: false,
      language: null,
    });
    expect(await optOuts.isOptedOut(emailHash('guest@example.com'))).toBe(true);
  });

  it('trims the token the way a pasted link arrives', async () => {
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_1',
      user_email: 'guest@example.com',
      token: 'tok',
    });

    expect(await useCase.execute('  tok ')).toMatchObject({
      status: 'unsubscribed',
    });
  });

  it.each([[''], ['   '], ['unknown']])(
    'reports %j as an invalid link',
    async (token) => {
      expect(await useCase.execute(token)).toEqual({ status: 'invalid' });
    }
  );
});
