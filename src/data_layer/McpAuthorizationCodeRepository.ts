import type { Knex } from 'knex';
import { familyIdForAuthorizationCode } from '../services/mcp/oauth/tokens';
import type { TokenTable } from './McpTokenRepository';
import type McpAuthorizationCodes from './public/McpAuthorizationCodes';

export interface CreateAuthorizationCodeInput {
  code_hash: string;
  client_id: string;
  user_id: number;
  redirect_uri: string;
  code_challenge: string;
  scopes: string[];
  resource: string | null;
  expires_at: Date;
}

export interface StoredAuthorizationCode {
  id: number;
  client_id: string;
  user_id: number;
  redirect_uri: string;
  code_challenge: string;
  scopes: string[];
  resource: string | null;
  expires_at: Date;
  consumed_at: Date | null;
}

export interface IMcpAuthorizationCodeRepository {
  create(input: CreateAuthorizationCodeInput): Promise<void>;
  findByHash(codeHash: string): Promise<StoredAuthorizationCode | null>;
  deleteExpired(now: Date): Promise<number>;
}

const LIVE_TOKEN_TABLES: TokenTable[] = [
  'mcp_refresh_tokens',
  'mcp_access_tokens',
];

// A refresh accepted just before its token expired can commit the next pair
// just after, so a family counts as live for a minute past its last expiry.
const IN_FLIGHT_REFRESH_MARGIN_MS = 60 * 1000;

function toStored(row: McpAuthorizationCodes): StoredAuthorizationCode {
  return {
    id: row.id,
    client_id: row.client_id,
    user_id: row.user_id,
    redirect_uri: row.redirect_uri,
    code_challenge: row.code_challenge,
    scopes: row.scopes as string[],
    resource: row.resource,
    expires_at: row.expires_at,
    consumed_at: row.consumed_at,
  };
}

export class McpAuthorizationCodeRepository implements IMcpAuthorizationCodeRepository {
  private readonly table = 'mcp_authorization_codes';

  constructor(private readonly database: Knex) {}

  async create(input: CreateAuthorizationCodeInput): Promise<void> {
    await this.database(this.table).insert({
      code_hash: input.code_hash,
      client_id: input.client_id,
      user_id: input.user_id,
      redirect_uri: input.redirect_uri,
      code_challenge: input.code_challenge,
      scopes: JSON.stringify(input.scopes),
      resource: input.resource,
      expires_at: input.expires_at,
    });
  }

  async findByHash(codeHash: string): Promise<StoredAuthorizationCode | null> {
    const row = (await this.database(this.table)
      .where({ code_hash: codeHash })
      .first()) as McpAuthorizationCodes | undefined;
    return row == null ? null : toStored(row);
  }

  buildDeleteExpiredUnusedQuery(now: Date): Knex.QueryBuilder {
    return this.database(this.table)
      .where('expires_at', '<', now)
      .whereNull('consumed_at')
      .del();
  }

  buildExpiredRedeemedQuery(now: Date): Knex.QueryBuilder {
    return this.database(this.table)
      .where('expires_at', '<', now)
      .whereNotNull('consumed_at')
      .select('id', 'code_hash');
  }

  buildLiveFamiliesQuery(
    table: TokenTable,
    familyIds: string[],
    liveSince: Date
  ): Knex.QueryBuilder {
    return this.database(table)
      .whereRaw('family_id = any(?::uuid[])', [familyIds])
      .whereNull('revoked_at')
      .where('expires_at', '>=', liveSince)
      .distinct('family_id');
  }

  buildDeleteByIdsQuery(ids: number[]): Knex.QueryBuilder {
    return this.database(this.table)
      .whereRaw('id = any(?::int[])', [ids])
      .del();
  }

  // A replayed code revokes the tokens issued from it only while its row is
  // still here to show it was redeemed, so a redeemed code stays until every
  // token of its family is expired or revoked.
  async deleteExpired(now: Date): Promise<number> {
    const unused: number = await this.buildDeleteExpiredUnusedQuery(now);
    const redeemed: Pick<McpAuthorizationCodes, 'id' | 'code_hash'>[] =
      await this.buildExpiredRedeemedQuery(now);
    if (redeemed.length === 0) {
      return unused;
    }

    const familyByCodeId = new Map<number, string>(
      redeemed.map((code) => [
        code.id,
        familyIdForAuthorizationCode(code.code_hash),
      ])
    );
    const liveFamilies = await this.findLiveFamilies(
      [...familyByCodeId.values()],
      new Date(now.getTime() - IN_FLIGHT_REFRESH_MARGIN_MS)
    );
    const spentIds = [...familyByCodeId]
      .filter(([, familyId]) => !liveFamilies.has(familyId))
      .map(([id]) => id);
    const spent: number = await this.buildDeleteByIdsQuery(spentIds);
    return unused + spent;
  }

  private async findLiveFamilies(
    familyIds: string[],
    liveSince: Date
  ): Promise<Set<string>> {
    const live = new Set<string>();
    for (const table of LIVE_TOKEN_TABLES) {
      const rows: { family_id: string }[] = await this.buildLiveFamiliesQuery(
        table,
        familyIds,
        liveSince
      );
      rows.forEach((row) => live.add(row.family_id));
    }
    return live;
  }
}
