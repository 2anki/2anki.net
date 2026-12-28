import type { Knex } from 'knex';

import type { AccountDeletionCodesInitializer } from './public/AccountDeletionCodes';

const TABLE = 'account_deletion_codes';

export interface IAccountDeletionCodeRepository {
  insert(initializer: AccountDeletionCodesInitializer): Promise<void>;
  countIssuedSince(userId: number, since: Date): Promise<number>;
  expireLiveCodes(userId: number, now: Date): Promise<number>;
  useLiveCode(userId: number, codeHash: string, now: Date): Promise<boolean>;
}

export class AccountDeletionCodeRepository implements IAccountDeletionCodeRepository {
  constructor(private readonly database: Knex) {}

  async insert(initializer: AccountDeletionCodesInitializer): Promise<void> {
    await this.database(TABLE).insert(initializer);
  }

  async countIssuedSince(userId: number, since: Date): Promise<number> {
    const row = await this.database(TABLE)
      .where({ user_id: userId })
      .where('created_at', '>=', since)
      .count<{ count: string | number }>({ count: '*' })
      .first();
    return Number(row?.count ?? 0);
  }

  expireLiveCodes(userId: number, now: Date): Promise<number> {
    return this.database(TABLE)
      .where({ user_id: userId })
      .whereNull('used_at')
      .where('expires_at', '>', now)
      .update({ expires_at: now });
  }

  async useLiveCode(
    userId: number,
    codeHash: string,
    now: Date
  ): Promise<boolean> {
    const used = await this.database(TABLE)
      .where({ user_id: userId, code_hash: codeHash })
      .whereNull('used_at')
      .where('expires_at', '>', now)
      .update({ used_at: now });
    return used > 0;
  }
}
