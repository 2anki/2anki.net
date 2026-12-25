import type { Knex } from 'knex';
import type McpAccessTokens from './public/McpAccessTokens';
import type McpRefreshTokens from './public/McpRefreshTokens';

export interface CreateTokenInput {
  token_hash: string;
  client_id: string;
  user_id: number;
  scopes: string[];
  resource: string | null;
  expires_at: Date;
  family_id: string | null;
}

export interface NewTokenPair {
  access: CreateTokenInput;
  refresh: CreateTokenInput;
}

export interface StoredToken {
  id: number;
  client_id: string;
  user_id: number;
  scopes: string[];
  resource: string | null;
  expires_at: Date;
  revoked_at: Date | null;
  family_id: string | null;
}

export type TokenTable = 'mcp_access_tokens' | 'mcp_refresh_tokens';

export interface IMcpTokenRepository {
  rotateRefreshToken(
    previousTokenHash: string,
    pair: NewTokenPair,
    now: Date
  ): Promise<boolean>;
  redeemAuthorizationCode(
    codeId: number,
    pair: NewTokenPair,
    now: Date
  ): Promise<boolean>;
  findAccessTokenByHash(tokenHash: string): Promise<StoredToken | null>;
  findRefreshTokenByHash(tokenHash: string): Promise<StoredToken | null>;
  revokeAccessTokenByHash(tokenHash: string): Promise<void>;
  revokeRefreshTokenByHash(tokenHash: string): Promise<void>;
  revokeAllForUserClient(userId: number, clientId: string): Promise<void>;
  revokeFamily(
    userId: number,
    clientId: string,
    familyId: string
  ): Promise<void>;
  revokeExactFamily(userId: number, familyId: string): Promise<number>;
  deleteExpiredAccessTokens(now: Date): Promise<number>;
  deleteExpiredRefreshTokens(now: Date): Promise<number>;
}

function toStored(row: McpAccessTokens | McpRefreshTokens): StoredToken {
  return {
    id: row.id,
    client_id: row.client_id,
    user_id: row.user_id,
    scopes: row.scopes as string[],
    resource: row.resource,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    family_id: row.family_id,
  };
}

export class McpTokenRepository implements IMcpTokenRepository {
  private readonly accessTable: TokenTable = 'mcp_access_tokens';
  private readonly refreshTable: TokenTable = 'mcp_refresh_tokens';

  constructor(private readonly database: Knex) {}

  private insertRow(
    queryable: Knex | Knex.Transaction,
    table: string,
    input: CreateTokenInput
  ) {
    return queryable(table).insert({
      token_hash: input.token_hash,
      client_id: input.client_id,
      user_id: input.user_id,
      scopes: JSON.stringify(input.scopes),
      resource: input.resource,
      expires_at: input.expires_at,
      family_id: input.family_id,
    });
  }

  buildLockOwnerQuery(queryable: Knex | Knex.Transaction, userId: number) {
    return queryable('users').where({ id: userId }).forShare().first('id');
  }

  buildClaimRefreshTokenQuery(
    queryable: Knex | Knex.Transaction,
    tokenHash: string,
    now: Date
  ) {
    return queryable(this.refreshTable)
      .where({ token_hash: tokenHash })
      .whereNull('revoked_at')
      .update({ revoked_at: now });
  }

  buildClaimAuthorizationCodeQuery(
    queryable: Knex | Knex.Transaction,
    codeId: number,
    now: Date
  ) {
    return queryable('mcp_authorization_codes')
      .where({ id: codeId })
      .whereNull('consumed_at')
      .update({ consumed_at: now });
  }

  private issuePairClaiming(
    pair: NewTokenPair,
    claim: (trx: Knex.Transaction) => Promise<number>
  ): Promise<boolean> {
    return this.database.transaction(async (trx) => {
      await this.buildLockOwnerQuery(trx, pair.access.user_id);
      if ((await claim(trx)) !== 1) {
        return false;
      }
      await this.insertRow(trx, this.accessTable, pair.access);
      await this.insertRow(trx, this.refreshTable, pair.refresh);
      return true;
    });
  }

  rotateRefreshToken(
    previousTokenHash: string,
    pair: NewTokenPair,
    now: Date
  ): Promise<boolean> {
    return this.issuePairClaiming(pair, (trx) =>
      this.buildClaimRefreshTokenQuery(trx, previousTokenHash, now)
    );
  }

  redeemAuthorizationCode(
    codeId: number,
    pair: NewTokenPair,
    now: Date
  ): Promise<boolean> {
    return this.issuePairClaiming(pair, (trx) =>
      this.buildClaimAuthorizationCodeQuery(trx, codeId, now)
    );
  }

  async findAccessTokenByHash(tokenHash: string): Promise<StoredToken | null> {
    const row = (await this.database(this.accessTable)
      .where({ token_hash: tokenHash })
      .first()) as McpAccessTokens | undefined;
    return row == null ? null : toStored(row);
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<StoredToken | null> {
    const row = (await this.database(this.refreshTable)
      .where({ token_hash: tokenHash })
      .first()) as McpRefreshTokens | undefined;
    return row == null ? null : toStored(row);
  }

  async revokeAccessTokenByHash(tokenHash: string): Promise<void> {
    await this.database(this.accessTable)
      .where({ token_hash: tokenHash })
      .whereNull('revoked_at')
      .update({ revoked_at: new Date() });
  }

  async revokeRefreshTokenByHash(tokenHash: string): Promise<void> {
    await this.database(this.refreshTable)
      .where({ token_hash: tokenHash })
      .whereNull('revoked_at')
      .update({ revoked_at: new Date() });
  }

  buildLockOwnerForRevocationQuery(
    queryable: Knex | Knex.Transaction,
    userId: number
  ) {
    return queryable('users').where({ id: userId }).forUpdate().first('id');
  }

  buildConsumeCodesOfGrantQuery(
    queryable: Knex | Knex.Transaction,
    userId: number,
    clientId: string,
    now: Date
  ) {
    return queryable('mcp_authorization_codes')
      .where({ user_id: userId, client_id: clientId })
      .whereNull('consumed_at')
      .update({ consumed_at: now });
  }

  revokeAllForUserClient(userId: number, clientId: string): Promise<void> {
    return this.database.transaction(async (trx) => {
      await this.buildLockOwnerForRevocationQuery(trx, userId);
      const now = new Date();
      await trx(this.accessTable)
        .where({ user_id: userId, client_id: clientId })
        .whereNull('revoked_at')
        .update({ revoked_at: now });
      await trx(this.refreshTable)
        .where({ user_id: userId, client_id: clientId })
        .whereNull('revoked_at')
        .update({ revoked_at: now });
      await this.buildConsumeCodesOfGrantQuery(trx, userId, clientId, now);
    });
  }

  buildRevokeFamilyQuery(
    queryable: Knex | Knex.Transaction,
    table: TokenTable,
    userId: number,
    clientId: string,
    familyId: string,
    now: Date
  ) {
    return queryable(table)
      .where({ user_id: userId })
      .where((family) =>
        family
          .where({ family_id: familyId })
          .orWhere((written) =>
            written.whereNull('family_id').where({ client_id: clientId })
          )
      )
      .whereNull('revoked_at')
      .update({ revoked_at: now });
  }

  revokeFamily(
    userId: number,
    clientId: string,
    familyId: string
  ): Promise<void> {
    return this.database.transaction(async (trx) => {
      await this.buildLockOwnerForRevocationQuery(trx, userId);
      const now = new Date();
      for (const table of [this.accessTable, this.refreshTable]) {
        await this.buildRevokeFamilyQuery(
          trx,
          table,
          userId,
          clientId,
          familyId,
          now
        );
      }
    });
  }

  buildRevokeExactFamilyQuery(
    queryable: Knex | Knex.Transaction,
    table: TokenTable,
    userId: number,
    familyId: string,
    now: Date
  ) {
    return queryable(table)
      .where({ user_id: userId, family_id: familyId })
      .whereNull('revoked_at')
      .update({ revoked_at: now });
  }

  revokeExactFamily(userId: number, familyId: string): Promise<number> {
    return this.database.transaction(async (trx) => {
      await this.buildLockOwnerForRevocationQuery(trx, userId);
      const now = new Date();
      let revoked = 0;
      for (const table of [this.accessTable, this.refreshTable]) {
        revoked += await this.buildRevokeExactFamilyQuery(
          trx,
          table,
          userId,
          familyId,
          now
        );
      }
      return revoked;
    });
  }

  buildDeleteExpiredAccessTokensQuery(now: Date): Knex.QueryBuilder {
    return this.database(this.accessTable).where('expires_at', '<', now).del();
  }

  buildDeleteExpiredRefreshTokensQuery(now: Date): Knex.QueryBuilder {
    return this.database(this.refreshTable).where('expires_at', '<', now).del();
  }

  async deleteExpiredAccessTokens(now: Date): Promise<number> {
    return this.buildDeleteExpiredAccessTokensQuery(now);
  }

  async deleteExpiredRefreshTokens(now: Date): Promise<number> {
    return this.buildDeleteExpiredRefreshTokensQuery(now);
  }
}
