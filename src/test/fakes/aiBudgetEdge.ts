import {
  CREDIT_UNIT_USD,
  type AiCreditBalanceReaders,
} from '../../lib/claude/aiCredits/balance';

const GRANT_CREDITS = 250;

export const aiBudgetEdge = {
  grantCredits: GRANT_CREDITS,
  spentUsd: 0,
  balanceReads: 0,
};

export function resetAiBudgetEdge(): void {
  aiBudgetEdge.grantCredits = GRANT_CREDITS;
  aiBudgetEdge.spentUsd = 0;
  aiBudgetEdge.balanceReads = 0;
}

export function spendEveryCredit(): void {
  aiBudgetEdge.spentUsd = aiBudgetEdge.grantCredits * CREDIT_UNIT_USD;
}

export function unreachableDatabaseModule() {
  return { getDatabase: () => ({}) };
}

export function fakeAiCreditReadersModule() {
  const readers: AiCreditBalanceReaders = {
    getPlanInputs: async () => {
      aiBudgetEdge.balanceReads += 1;
      return {
        passes: [],
        subscriptions: [],
        patreon: false,
        ankifyAccess: false,
      };
    },
    sumActiveCredits: async () => aiBudgetEdge.grantCredits,
    sumActivePurchasedCredits: async () => aiBudgetEdge.grantCredits,
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-11-20T00:00:00.000Z'),
      windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    }),
    activeGrantsLeft: async () => [],
    userCostSince: async () => aiBudgetEdge.spentUsd,
    userCostSplitSince: async () => ({
      costUsd: aiBudgetEdge.spentUsd,
      boughtCredits: 0,
    }),
  };
  return { createAiCreditReaders: () => readers };
}

export function quietAiUsageMetricsModule<T extends object>(actual: T) {
  class QuietUsageReader {
    userRecordedCostSince = async () => 0;
    eventCountSince = async () => 0;
    anonymousPassRecordedCostSince = async () => 0;
    anonymousPassEventCountSince = async () => 0;
  }
  return { ...actual, AiUsageMetricsRepository: QuietUsageReader };
}

export function quietEventsSinkModule() {
  return {
    getEventsSink: () => ({
      record: () => undefined,
      flushDurable: () => Promise.resolve(),
    }),
    resetEventsSinkForTesting: () => undefined,
  };
}
