import type { Knex } from 'knex';
import type { AiCreditBalanceReaders } from '../lib/claude/aiCredits/balance';
import type { UsageSettlementStore } from '../lib/claude/aiCredits/settleUsageOnBoughtCredits';
import { createAiCreditReaders } from './createAiCreditReaders';
import { EventsRepository } from './EventsRepository';
import { ADVISORY_LOCK_NAMESPACES } from './JobLockRepository';

// A settlement takes about 3 ms; a burst of one document's chunk calls queues
// a few dozen of them. Waiting 2 s for the account's lock, or 5 s for any one
// statement, means something is stuck: the transaction gives up, which frees
// its pooled connection and sends the row down the fallback path, instead of
// holding the account's later settlements and the pool behind it. Both stay
// far below a conversion's own patience (a Claude call runs for minutes).
export const SETTLEMENT_LOCK_TIMEOUT = '2s';
export const SETTLEMENT_STATEMENT_TIMEOUT = '5s';

export function buildSettlementTimeouts(database: Knex): Knex.Raw[] {
  return [
    database.raw(`set local lock_timeout = '${SETTLEMENT_LOCK_TIMEOUT}'`),
    database.raw(
      `set local statement_timeout = '${SETTLEMENT_STATEMENT_TIMEOUT}'`
    ),
  ];
}

export function buildAccountSettlementLock(
  database: Knex,
  userId: number
): Knex.Raw {
  return database.raw('select pg_advisory_xact_lock(?, ?)', [
    ADVISORY_LOCK_NAMESPACES.aiUsageSettlement,
    userId,
  ]);
}

// The lock is transaction scoped, so it is held until the split row commits
// and is released on rollback, a timeout or a dropped connection: a crashed
// settlement cannot leave it behind. Every read and the insert inside run on
// the transaction, after the lock, so each settlement sees every row the one
// before it committed.
export function createUsageSettlementStore(
  database: Knex,
  readersFor: (handle: Knex) => AiCreditBalanceReaders = createAiCreditReaders
): UsageSettlementStore {
  const pool = readersFor(database);
  return {
    activeGrantsLeft: (userId, now) => pool.activeGrantsLeft(userId, now),
    insert: (row) => new EventsRepository(database).insertEvents([row]),
    withAccountLock: (userId, settle) =>
      database.transaction(async (trx) => {
        for (const timeout of buildSettlementTimeouts(trx)) {
          await timeout;
        }
        await buildAccountSettlementLock(trx, userId);
        await settle({
          readers: readersFor(trx),
          insert: (row) => new EventsRepository(trx).insertEvents([row]),
        });
      }),
  };
}
