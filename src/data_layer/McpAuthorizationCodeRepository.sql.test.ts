import knex from 'knex';

import { McpAuthorizationCodeRepository } from './McpAuthorizationCodeRepository';

const now = new Date('2026-07-20T00:00:00.000Z');

describe('McpAuthorizationCodeRepository deleteExpired generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new McpAuthorizationCodeRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('deletes unused authorization codes whose expiry has passed', () => {
    const { sql, bindings } = repository
      .buildDeleteExpiredUnusedQuery(now)
      .toSQL();

    expect(sql).toBe(
      'delete from "mcp_authorization_codes" where "expires_at" < ? and "consumed_at" is null'
    );
    expect(bindings).toEqual([now]);
  });

  it('reads the redeemed codes whose expiry has passed', () => {
    const { sql, bindings } = repository.buildExpiredRedeemedQuery(now).toSQL();

    expect(sql).toBe(
      'select "id", "code_hash" from "mcp_authorization_codes" where "expires_at" < ? and "consumed_at" is not null'
    );
    expect(bindings).toEqual([now]);
  });

  it('counts a family as live on an unrevoked token that has not expired', () => {
    const families = ['00000000-0000-8000-8000-000000000001'];
    const { sql, bindings } = repository
      .buildLiveFamiliesQuery('mcp_refresh_tokens', families, now)
      .toSQL();

    expect(sql).toBe(
      'select distinct "family_id" from "mcp_refresh_tokens" where family_id = any(?::uuid[]) and "revoked_at" is null and "expires_at" >= ?'
    );
    expect(bindings).toEqual([families, now]);
  });

  it('deletes the listed codes through one array binding', () => {
    const { sql, bindings } = repository.buildDeleteByIdsQuery([1, 2]).toSQL();

    expect(sql).toBe(
      'delete from "mcp_authorization_codes" where id = any(?::int[])'
    );
    expect(bindings).toEqual([[1, 2]]);
  });
});
