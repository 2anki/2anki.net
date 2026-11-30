import type { Knex } from 'knex';
import type { UsageSettlementStore } from '../lib/claude/aiCredits/settleUsageOnBoughtCredits';
import { AiCreditGrantsRepository } from './AiCreditGrantsRepository';
import { createAiCreditReaders } from './createAiCreditReaders';
import { EventsRepository } from './EventsRepository';
import { ADVISORY_LOCK_NAMESPACES } from './JobLockRepository';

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
// and is released on rollback or a dropped connection: a crashed settlement
// cannot leave it behind. Reads inside take a fresh snapshot per statement,
// so each settlement sees every row the one before it committed.
export function createUsageSettlementStore(
  database: Knex
): UsageSettlementStore {
  const grants = new AiCreditGrantsRepository(database);
  const events = new EventsRepository(database);
  return {
    activeGrantsLeft: (userId, now) => grants.activeGrantsLeft(userId, now),
    insert: (row) => events.insertEvents([row]),
    withAccountLock: (userId, settle) =>
      database.transaction(async (trx) => {
        await buildAccountSettlementLock(trx, userId);
        await settle({
          readers: createAiCreditReaders(trx),
          insert: (row) => new EventsRepository(trx).insertEvents([row]),
        });
      }),
  };
}
