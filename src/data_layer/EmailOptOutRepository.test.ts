import type { Knex } from 'knex';

import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';

import { EmailOptOutRepository } from './EmailOptOutRepository';

describe('EmailOptOutRepository', () => {
  let database: Knex;
  let repo: EmailOptOutRepository;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    repo = new EmailOptOutRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('reports an address that never opted out as mailable', async () => {
    expect(await repo.isOptedOut('hash-a')).toBe(false);
  });

  it('reports an address as opted out once it opts out', async () => {
    await repo.optOut('hash-a');

    expect(await repo.isOptedOut('hash-a')).toBe(true);
  });

  it('keeps one row when the same address opts out twice', async () => {
    await repo.optOut('hash-a');
    await repo.optOut('hash-a');

    const rows = await database('email_opt_outs').where('email_hash', 'hash-a');
    expect(rows).toHaveLength(1);
  });

  it('leaves other addresses mailable', async () => {
    await repo.optOut('hash-a');

    expect(await repo.isOptedOut('hash-b')).toBe(false);
  });

  it('makes an address mailable again when it opts back in', async () => {
    await repo.optOut('hash-a');
    await repo.optIn('hash-a');

    expect(await repo.isOptedOut('hash-a')).toBe(false);
  });
});
