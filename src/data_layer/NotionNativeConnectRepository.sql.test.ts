import knex from 'knex';

import { NotionNativeConnectRepository } from './NotionNativeConnectRepository';

const now = new Date('2026-12-13T10:00:00.000Z');

describe('NotionNativeConnectRepository generated SQL on Postgres', () => {
  const pg = knex({ client: 'pg' });
  const repository = new NotionNativeConnectRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('claims a state only while it is unused and unexpired, in one statement', () => {
    const { sql, bindings } = repository
      .buildClaimStateQuery('state-hash', now)
      .toSQL();

    expect(sql).toBe(
      'update "notion_native_connect_attempts" set "state_used_at" = ? where "state_hash" = ? and "state_used_at" is null and "expires_at" > ?'
    );
    expect(bindings).toEqual([now, 'state-hash', now]);
  });

  it('consumes an attempt by deleting the row that still carries the handoff', () => {
    const { sql, bindings } = repository
      .buildConsumeQuery(5, 'handoff-hash')
      .toSQL();

    expect(sql).toBe(
      'delete from "notion_native_connect_attempts" where "id" = ? and "handoff_hash" = ?'
    );
    expect(bindings).toEqual([5, 'handoff-hash']);
  });

  it('deletes attempts whose expiry has passed', () => {
    const { sql, bindings } = repository.buildDeleteExpiredQuery(now).toSQL();

    expect(sql).toBe(
      'delete from "notion_native_connect_attempts" where "expires_at" <= ?'
    );
    expect(bindings).toEqual([now]);
  });

  it('deletes all but the newest attempts of one owner', () => {
    const { sql, bindings } = repository
      .buildDeleteOldestForOwnerQuery(7, 5)
      .toSQL();

    expect(sql).toBe(
      'delete from "notion_native_connect_attempts" where "owner" = ? and "id" not in (select "id" from "notion_native_connect_attempts" where "owner" = ? order by "id" desc limit ?)'
    );
    expect(bindings).toEqual([7, 7, 5]);
  });
});
