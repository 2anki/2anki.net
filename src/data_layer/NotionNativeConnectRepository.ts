import type { Knex } from 'knex';

export interface NativeConnectAttempt {
  id: number;
  owner: number;
  challenge: string;
  pendingGrant: string | null;
  failedCompletions: number;
  expiresAt: Date;
}

export interface CreateNativeConnectAttempt {
  owner: number;
  stateHash: string;
  challenge: string;
  expiresAt: Date;
}

export interface PendingNativeConnectGrant {
  handoffHash: string;
  pendingGrant: string;
  expiresAt: Date;
}

export interface INotionNativeConnectRepository {
  create(input: CreateNativeConnectAttempt): Promise<void>;
  claimState(
    stateHash: string,
    now: Date
  ): Promise<NativeConnectAttempt | null>;
  storePendingGrant(
    id: number,
    grant: PendingNativeConnectGrant
  ): Promise<void>;
  findByHandoffHash(handoffHash: string): Promise<NativeConnectAttempt | null>;
  recordFailedCompletion(id: number): Promise<number>;
  consume(id: number, handoffHash: string): Promise<boolean>;
  delete(id: number): Promise<void>;
  deleteExpired(now: Date): Promise<number>;
  deleteOldestForOwner(owner: number, keep: number): Promise<number>;
}

interface AttemptRow {
  id: number;
  owner: number;
  challenge: string;
  pending_grant: string | null;
  failed_completions: number;
  expires_at: Date | number | string;
}

const ATTEMPT_COLUMNS = [
  'id',
  'owner',
  'challenge',
  'pending_grant',
  'failed_completions',
  'expires_at',
];

function toAttempt(row: AttemptRow): NativeConnectAttempt {
  return {
    id: row.id,
    owner: Number(row.owner),
    challenge: row.challenge,
    pendingGrant: row.pending_grant,
    failedCompletions: row.failed_completions,
    expiresAt: new Date(row.expires_at),
  };
}

export class NotionNativeConnectRepository implements INotionNativeConnectRepository {
  private readonly table = 'notion_native_connect_attempts';

  constructor(private readonly database: Knex) {}

  async create(input: CreateNativeConnectAttempt): Promise<void> {
    await this.database(this.table).insert({
      owner: input.owner,
      state_hash: input.stateHash,
      challenge: input.challenge,
      expires_at: input.expiresAt,
    });
  }

  buildClaimStateQuery(stateHash: string, now: Date): Knex.QueryBuilder {
    return this.database(this.table)
      .where({ state_hash: stateHash })
      .whereNull('state_used_at')
      .where('expires_at', '>', now)
      .update({ state_used_at: now });
  }

  async claimState(
    stateHash: string,
    now: Date
  ): Promise<NativeConnectAttempt | null> {
    const claimed = await this.buildClaimStateQuery(stateHash, now);
    if (claimed !== 1) {
      return null;
    }
    const row = (await this.database(this.table)
      .where({ state_hash: stateHash })
      .first(ATTEMPT_COLUMNS)) as AttemptRow | undefined;
    return row == null ? null : toAttempt(row);
  }

  async storePendingGrant(
    id: number,
    grant: PendingNativeConnectGrant
  ): Promise<void> {
    await this.database(this.table).where({ id }).update({
      handoff_hash: grant.handoffHash,
      pending_grant: grant.pendingGrant,
      expires_at: grant.expiresAt,
    });
  }

  async findByHandoffHash(
    handoffHash: string
  ): Promise<NativeConnectAttempt | null> {
    const row = (await this.database(this.table)
      .where({ handoff_hash: handoffHash })
      .first(ATTEMPT_COLUMNS)) as AttemptRow | undefined;
    return row == null ? null : toAttempt(row);
  }

  async recordFailedCompletion(id: number): Promise<number> {
    await this.database(this.table)
      .where({ id })
      .increment('failed_completions', 1);
    const row = (await this.database(this.table)
      .where({ id })
      .first('failed_completions')) as
      | { failed_completions: number }
      | undefined;
    return row?.failed_completions ?? 0;
  }

  buildConsumeQuery(id: number, handoffHash: string): Knex.QueryBuilder {
    return this.database(this.table)
      .where({ id, handoff_hash: handoffHash })
      .del();
  }

  async consume(id: number, handoffHash: string): Promise<boolean> {
    const deleted = await this.buildConsumeQuery(id, handoffHash);
    return deleted === 1;
  }

  async delete(id: number): Promise<void> {
    await this.database(this.table).where({ id }).del();
  }

  buildDeleteExpiredQuery(now: Date): Knex.QueryBuilder {
    return this.database(this.table).where('expires_at', '<=', now).del();
  }

  async deleteExpired(now: Date): Promise<number> {
    return this.buildDeleteExpiredQuery(now);
  }

  buildDeleteOldestForOwnerQuery(
    owner: number,
    keep: number
  ): Knex.QueryBuilder {
    const newest = this.database(this.table)
      .select('id')
      .where({ owner })
      .orderBy('id', 'desc')
      .limit(keep);
    return this.database(this.table)
      .where({ owner })
      .whereNotIn('id', newest)
      .del();
  }

  async deleteOldestForOwner(owner: number, keep: number): Promise<number> {
    return this.buildDeleteOldestForOwnerQuery(owner, keep);
  }
}
