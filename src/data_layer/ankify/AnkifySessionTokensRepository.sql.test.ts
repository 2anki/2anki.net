import knex from 'knex';

import { AnkifySessionTokensRepository } from './AnkifySessionTokensRepository';

describe('AnkifySessionTokensRepository generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new AnkifySessionTokensRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('locks the owner row for share before minting a session link', () => {
    const { sql, bindings } = repository.buildLockOwnerQuery(pg, 42).toSQL();

    expect(sql).toBe(
      'select "id" from "users" where "id" = ? limit ? for share'
    );
    expect(bindings).toEqual([42, 1]);
  });

  it('looks up the sign-in session of that owner by its token', () => {
    const { sql, bindings } = repository
      .buildLiveSessionQuery(pg, 42, 'session-jwt')
      .toSQL();

    expect(sql).toBe(
      'select "owner" from "access_tokens" where "token" = ? and "owner" = ? limit ?'
    );
    expect(bindings).toEqual(['session-jwt', 42, 1]);
  });
});
