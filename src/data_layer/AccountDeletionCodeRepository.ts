import type { Knex } from 'knex';

import type { UsersId } from './public/Users';

const TABLE = 'account_deletion_codes';

export interface IssueAccountDeletionCode {
  userId: number;
  codeHash: string;
  now: Date;
  expiresAt: Date;
  windowStart: Date;
  maxPerWindow: number;
}

export type IssueAccountDeletionCodeOutcome = 'issued' | 'rate_limited';

export interface IAccountDeletionCodeRepository {
  issueCode(
    request: IssueAccountDeletionCode
  ): Promise<IssueAccountDeletionCodeOutcome>;
  useLiveCode(userId: number, codeHash: string, now: Date): Promise<boolean>;
  withdrawCode(userId: number, codeHash: string): Promise<void>;
}

export class AccountDeletionCodeRepository implements IAccountDeletionCodeRepository {
  constructor(private readonly database: Knex) {}

  issueCode(
    request: IssueAccountDeletionCode
  ): Promise<IssueAccountDeletionCodeOutcome> {
    const { userId, codeHash, now, expiresAt, windowStart, maxPerWindow } =
      request;
    return this.database.transaction(async (trx) => {
      await trx('users').where({ id: userId }).forUpdate().first('id');
      const row = await trx(TABLE)
        .where({ user_id: userId })
        .where('created_at', '>=', windowStart)
        .count<{ count: string | number }>({ count: '*' })
        .first();
      if (Number(row?.count ?? 0) >= maxPerWindow) {
        return 'rate_limited';
      }
      await trx(TABLE)
        .where({ user_id: userId })
        .whereNull('used_at')
        .where('expires_at', '>', now)
        .update({ expires_at: now });
      await trx(TABLE).insert({
        user_id: userId as UsersId,
        code_hash: codeHash,
        expires_at: expiresAt,
        created_at: now,
      });
      return 'issued';
    });
  }

  async useLiveCode(
    userId: number,
    codeHash: string,
    now: Date
  ): Promise<boolean> {
    const newestId = this.database(TABLE).where({ user_id: userId }).max('id');
    const used = await this.database(TABLE)
      .where({ user_id: userId, code_hash: codeHash })
      .where('id', newestId)
      .whereNull('used_at')
      .where('expires_at', '>', now)
      .update({ used_at: now });
    return used > 0;
  }

  async withdrawCode(userId: number, codeHash: string): Promise<void> {
    await this.database(TABLE)
      .where({ user_id: userId, code_hash: codeHash })
      .whereNull('used_at')
      .del();
  }
}
