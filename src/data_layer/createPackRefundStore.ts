import type { Knex } from 'knex';
import type { AiCreditBalanceReaders } from '../lib/claude/aiCredits/balance';
import {
  AiCreditGrantsRepository,
  type IPackRefundGrants,
} from './AiCreditGrantsRepository';
import { createAiCreditReaders } from './createAiCreditReaders';
import {
  buildAccountSettlementLock,
  buildSettlementTimeouts,
} from './createUsageSettlementStore';

export interface PackRefundScope {
  grants: IPackRefundGrants;
  readers: AiCreditBalanceReaders;
  // Caps every later statement of this transaction at the time left, so the
  // removal is written before the caller's deadline or not at all.
  limitStatementsTo(ms: number): Promise<void>;
}

export interface PackRefundStore {
  grants: IPackRefundGrants;
  withAccountLock<T>(
    userId: number,
    run: (scope: PackRefundScope) => Promise<T>
  ): Promise<T>;
}

export function buildStatementLimit(database: Knex, ms: number): Knex.Raw {
  const bounded = Math.max(1, Math.floor(ms));
  return database.raw(`set local statement_timeout = ${bounded}`);
}

// The same per-account lock and timeouts as usage settlement, so a removal
// and a call settling for the same account never read the ledger at once:
// the unspent amount is read and the removal written under the lock, in one
// transaction, on that transaction's connection.
export function createPackRefundStore(
  database: Knex,
  readersFor: (handle: Knex) => AiCreditBalanceReaders = createAiCreditReaders
): PackRefundStore {
  return {
    grants: new AiCreditGrantsRepository(database),
    withAccountLock: (userId, run) =>
      database.transaction(async (trx) => {
        for (const timeout of buildSettlementTimeouts(trx)) {
          await timeout;
        }
        await buildAccountSettlementLock(trx, userId);
        return run({
          grants: new AiCreditGrantsRepository(trx),
          readers: readersFor(trx),
          limitStatementsTo: async (ms) => {
            await buildStatementLimit(trx, ms);
          },
        });
      }),
  };
}
