import knex from 'knex';

import { McpTokenRepository } from './McpTokenRepository';

const now = new Date('2026-07-20T00:00:00.000Z');

describe('McpTokenRepository generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new McpTokenRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('deletes access tokens whose expiry has passed', () => {
    const { sql, bindings } = repository
      .buildDeleteExpiredAccessTokensQuery(now)
      .toSQL();

    expect(sql).toBe('delete from "mcp_access_tokens" where "expires_at" < ?');
    expect(bindings).toEqual([now]);
  });

  it('deletes refresh tokens whose expiry has passed', () => {
    const { sql, bindings } = repository
      .buildDeleteExpiredRefreshTokensQuery(now)
      .toSQL();

    expect(sql).toBe('delete from "mcp_refresh_tokens" where "expires_at" < ?');
    expect(bindings).toEqual([now]);
  });

  it('locks the owner row for share before minting', () => {
    const { sql, bindings } = repository.buildLockOwnerQuery(pg, 42).toSQL();

    expect(sql).toBe(
      'select "id" from "users" where "id" = ? limit ? for share'
    );
    expect(bindings).toEqual([42, 1]);
  });

  it('locks the owner row for update before revoking a grant', () => {
    const { sql, bindings } = repository
      .buildLockOwnerForRevocationQuery(pg, 42)
      .toSQL();

    expect(sql).toBe(
      'select "id" from "users" where "id" = ? limit ? for update'
    );
    expect(bindings).toEqual([42, 1]);
  });

  it('consumes only the unconsumed codes of one user and client', () => {
    const { sql, bindings } = repository
      .buildConsumeCodesOfGrantQuery(pg, 42, 'client-1', now)
      .toSQL();

    expect(sql).toBe(
      'update "mcp_authorization_codes" set "consumed_at" = ? where "user_id" = ? and "client_id" = ? and "consumed_at" is null'
    );
    expect(bindings).toEqual([now, 42, 'client-1']);
  });

  it.each(['mcp_access_tokens', 'mcp_refresh_tokens'] as const)(
    'revokes the unrevoked %s of one user in the token family or familyless on its client',
    (table) => {
      const { sql, bindings } = repository
        .buildRevokeFamilyQuery(pg, table, 42, 'client-1', 'family-1', now)
        .toSQL();

      expect(sql).toBe(
        `update "${table}" set "revoked_at" = ? where "user_id" = ? and ("family_id" = ? or ("family_id" is null and "client_id" = ?)) and "revoked_at" is null`
      );
      expect(bindings).toEqual([now, 42, 'family-1', 'client-1']);
    }
  );

  it.each(['mcp_access_tokens', 'mcp_refresh_tokens'] as const)(
    'revokes the unrevoked %s of one user in exactly one token family',
    (table) => {
      const { sql, bindings } = repository
        .buildRevokeExactFamilyQuery(pg, table, 42, 'family-1', now)
        .toSQL();

      expect(sql).toBe(
        `update "${table}" set "revoked_at" = ? where "user_id" = ? and "family_id" = ? and "revoked_at" is null`
      );
      expect(bindings).toEqual([now, 42, 'family-1']);
    }
  );

  it('claims a refresh token only while it is unrevoked', () => {
    const { sql, bindings } = repository
      .buildClaimRefreshTokenQuery(pg, 'hash', now)
      .toSQL();

    expect(sql).toBe(
      'update "mcp_refresh_tokens" set "revoked_at" = ? where "token_hash" = ? and "revoked_at" is null'
    );
    expect(bindings).toEqual([now, 'hash']);
  });

  it('claims an authorization code only while it is unconsumed', () => {
    const { sql, bindings } = repository
      .buildClaimAuthorizationCodeQuery(pg, 7, now)
      .toSQL();

    expect(sql).toBe(
      'update "mcp_authorization_codes" set "consumed_at" = ? where "id" = ? and "consumed_at" is null'
    );
    expect(bindings).toEqual([now, 7]);
  });
});
