import { Knex } from 'knex';

import {
  AnkifySessionToken,
  NewAnkifySessionToken,
} from '../../entities/ankify';

const TABLE = 'ankify_session_tokens';

export interface AnkifySessionTokensRepositoryInterface {
  insertForSession(
    input: NewAnkifySessionToken,
    sessionToken: string
  ): Promise<AnkifySessionToken | null>;
  findActiveByHash(tokenHash: string): Promise<AnkifySessionToken | null>;
  findActiveByClientId(
    ankifyClientId: number
  ): Promise<AnkifySessionToken | null>;
  touchLastUsed(id: number): Promise<void>;
  revokeByClientId(ankifyClientId: number): Promise<void>;
}

export class AnkifySessionTokensRepository implements AnkifySessionTokensRepositoryInterface {
  constructor(private readonly database: Knex) {}

  insertForSession(
    input: NewAnkifySessionToken,
    sessionToken: string
  ): Promise<AnkifySessionToken | null> {
    return this.database.transaction(async (trx) => {
      await this.buildLockOwnerQuery(trx, input.owner);
      const session = await this.buildLiveSessionQuery(
        trx,
        input.owner,
        sessionToken
      );
      if (session == null) {
        return null;
      }
      const [row] = await trx<AnkifySessionToken>(TABLE)
        .insert({
          ankify_client_id: input.ankify_client_id,
          owner: input.owner,
          token_hash: input.token_hash,
          expires_at: input.expires_at,
        })
        .returning('*');
      return row;
    });
  }

  buildLockOwnerQuery(queryable: Knex | Knex.Transaction, owner: number) {
    return queryable('users').where({ id: owner }).forShare().first('id');
  }

  buildLiveSessionQuery(
    queryable: Knex | Knex.Transaction,
    owner: number,
    sessionToken: string
  ) {
    return queryable('access_tokens')
      .where({ token: sessionToken, owner })
      .first('owner');
  }

  async findActiveByHash(
    tokenHash: string
  ): Promise<AnkifySessionToken | null> {
    const row = await this.database<AnkifySessionToken>(TABLE)
      .select('*')
      .where({ token_hash: tokenHash })
      .whereNull('revoked_at')
      .andWhere('expires_at', '>', this.database.fn.now())
      .first();
    return row ?? null;
  }

  async findActiveByClientId(
    ankifyClientId: number
  ): Promise<AnkifySessionToken | null> {
    const row = await this.database<AnkifySessionToken>(TABLE)
      .select('*')
      .where({ ankify_client_id: ankifyClientId })
      .whereNull('revoked_at')
      .andWhere('expires_at', '>', this.database.fn.now())
      .first();
    return row ?? null;
  }

  async touchLastUsed(id: number): Promise<void> {
    await this.database(TABLE)
      .update({ last_used_at: this.database.fn.now() })
      .where({ id });
  }

  async revokeByClientId(ankifyClientId: number): Promise<void> {
    await this.database(TABLE)
      .update({ revoked_at: this.database.fn.now() })
      .where({ ankify_client_id: ankifyClientId })
      .whereNull('revoked_at');
  }
}
