import knexFactory from 'knex';

import { InactivityEmailRepository } from './InactivityEmailRepository';

describe('InactivityEmailRepository sign-in after the warning SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new InactivityEmailRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('only deletes a warned account that has not signed in since the warning', () => {
    const sql = repository.buildUsersToDeleteQuery(100).toString();

    expect(sql).toContain(
      '("u"."last_login_at" is null or u.last_login_at < ie.sent_at)'
    );
  });
});
