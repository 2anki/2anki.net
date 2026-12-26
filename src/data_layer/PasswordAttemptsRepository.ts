import type { Knex } from 'knex';
import type { PasswordAttemptsId } from './public/PasswordAttempts';

const TABLE = 'password_attempts';
const PRUNE_BATCH = 100;

export interface IPasswordAttemptsRepository {
  insert(subjectHash: string, at: Date): Promise<PasswordAttemptsId>;
  countSince(subjectHash: string, since: Date): Promise<number>;
  countUpTo(
    subjectHash: string,
    since: Date,
    upToId: PasswordAttemptsId
  ): Promise<number>;
  oldestSince(subjectHash: string, since: Date): Promise<Date | null>;
  deleteById(id: PasswordAttemptsId): Promise<void>;
  deleteBySubject(subjectHash: string): Promise<void>;
  pruneOlderThan(cutoff: Date): Promise<void>;
}

export class PasswordAttemptsRepository implements IPasswordAttemptsRepository {
  constructor(private readonly database: Knex) {}

  async insert(subjectHash: string, at: Date): Promise<PasswordAttemptsId> {
    const [row] = await this.database(TABLE)
      .insert({ subject_hash: subjectHash, created_at: at })
      .returning<{ id: PasswordAttemptsId }[]>('id');
    return row.id;
  }

  async countSince(subjectHash: string, since: Date): Promise<number> {
    const result = await this.database(TABLE)
      .where({ subject_hash: subjectHash })
      .where('created_at', '>', since)
      .count<{ count: string | number }>('* as count')
      .first();
    return Number(result?.count ?? 0);
  }

  async countUpTo(
    subjectHash: string,
    since: Date,
    upToId: PasswordAttemptsId
  ): Promise<number> {
    const result = await this.database(TABLE)
      .where({ subject_hash: subjectHash })
      .where('created_at', '>', since)
      .where('id', '<=', upToId)
      .count<{ count: string | number }>('* as count')
      .first();
    return Number(result?.count ?? 0);
  }

  async oldestSince(subjectHash: string, since: Date): Promise<Date | null> {
    const row = await this.database(TABLE)
      .where({ subject_hash: subjectHash })
      .where('created_at', '>', since)
      .orderBy('created_at', 'asc')
      .first<{ created_at: Date | string | number } | undefined>('created_at');
    return row == null ? null : new Date(row.created_at);
  }

  async deleteById(id: PasswordAttemptsId): Promise<void> {
    await this.database(TABLE).where({ id }).del();
  }

  async deleteBySubject(subjectHash: string): Promise<void> {
    await this.database(TABLE).where({ subject_hash: subjectHash }).del();
  }

  buildPruneQuery(cutoff: Date) {
    return this.database(TABLE)
      .whereIn(
        'id',
        this.database(TABLE)
          .select('id')
          .where('created_at', '<=', cutoff)
          .orderBy('created_at', 'asc')
          .limit(PRUNE_BATCH)
      )
      .del();
  }

  async pruneOlderThan(cutoff: Date): Promise<void> {
    await this.buildPruneQuery(cutoff);
  }
}
