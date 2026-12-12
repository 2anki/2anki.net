import type { Knex } from 'knex';

import { UpdateEmailPreferencesUseCase } from './UpdateEmailPreferencesUseCase';
import { createUpdateEmailPreferencesUseCase } from './createUpdateEmailPreferencesUseCase';
import { EmailOptOutRepository } from '../data_layer/EmailOptOutRepository';
import { InMemoryEmailPreferencesRepository } from '../data_layer/EmailPreferencesRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { emailHash } from '../lib/emailHash';
import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';

const CONFIRMED = { id: 1, email: 'holder@example.com', email_verified: true };
const UNCONFIRMED = {
  id: 2,
  email: 'claimed@example.com',
  email_verified: false,
};

describe('UpdateEmailPreferencesUseCase', () => {
  let database: Knex;
  let preferences: InMemoryEmailPreferencesRepository;
  let optOuts: EmailOptOutRepository;
  let useCase: UpdateEmailPreferencesUseCase;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    await database('users').insert([CONFIRMED, UNCONFIRMED]);
    preferences = new InMemoryEmailPreferencesRepository();
    optOuts = new EmailOptOutRepository(database);
    useCase = new UpdateEmailPreferencesUseCase(
      preferences,
      optOuts,
      new UsersRepository(database)
    );
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('opts the account and its address out', async () => {
    await useCase.execute({ userId: CONFIRMED.id, marketingOptOut: true });

    expect(await preferences.isOptedOut(CONFIRMED.id)).toBe(true);
    expect(await optOuts.isOptedOut(emailHash(CONFIRMED.email))).toBe(true);
  });

  it('opts the address of an unconfirmed account out too', async () => {
    await useCase.execute({ userId: UNCONFIRMED.id, marketingOptOut: true });

    expect(await optOuts.isOptedOut(emailHash(UNCONFIRMED.email))).toBe(true);
  });

  it('opts a confirmed account and its address back in', async () => {
    await preferences.optOut(CONFIRMED.id);
    await optOuts.optOut(emailHash(CONFIRMED.email));

    await useCase.execute({ userId: CONFIRMED.id, marketingOptOut: false });

    expect(await preferences.isOptedOut(CONFIRMED.id)).toBe(false);
    expect(await optOuts.isOptedOut(emailHash(CONFIRMED.email))).toBe(false);
  });

  it('keeps the address opt-out when an unconfirmed account opts back in', async () => {
    await optOuts.optOut(emailHash(UNCONFIRMED.email));

    await useCase.execute({ userId: UNCONFIRMED.id, marketingOptOut: false });

    expect(await optOuts.isOptedOut(emailHash(UNCONFIRMED.email))).toBe(true);
  });

  it('shows a confirmed account whose address unsubscribed by link as opted out', async () => {
    await optOuts.optOut(emailHash(CONFIRMED.email));

    expect(await useCase.isOptedOut(CONFIRMED.id)).toBe(true);
  });

  it('does not tell an unconfirmed account that its address unsubscribed', async () => {
    await optOuts.optOut(emailHash(UNCONFIRMED.email));

    expect(await useCase.isOptedOut(UNCONFIRMED.id)).toBe(false);
  });

  it('shows an account with neither opt-out as receiving campaigns', async () => {
    expect(await useCase.isOptedOut(CONFIRMED.id)).toBe(false);
  });

  it('reads the account preference when the account row is gone', async () => {
    await preferences.optOut(99);

    expect(await useCase.isOptedOut(99)).toBe(true);
  });

  it('is wired by its factory to the stored address opt-outs', async () => {
    await createUpdateEmailPreferencesUseCase(database).execute({
      userId: CONFIRMED.id,
      marketingOptOut: true,
    });

    expect(await optOuts.isOptedOut(emailHash(CONFIRMED.email))).toBe(true);
  });
});
