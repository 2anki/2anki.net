import knexFactory from 'knex';

import { InactivityEmailRepository } from './InactivityEmailRepository';

describe('InactivityEmailRepository unconfirmed address SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new InactivityEmailRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('still warns an account whose address was never confirmed, since the warning is its only notice before deletion', () => {
    const sql = repository.buildUsersToNotifyQuery(500).toString();

    expect(sql).not.toContain('email_verified');
  });
});
