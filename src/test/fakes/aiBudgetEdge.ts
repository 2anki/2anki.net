import { afterEach } from 'vitest';
import {
  CREDIT_UNIT_USD,
  type AiCreditBalanceReaders,
} from '../../lib/claude/aiCredits/balance';
import type { AnonymousPassBalanceReaders } from '../../lib/claude/aiCredits/anonymousPassBalance';

const GRANT_CREDITS = 250;
const SEVEN_DAY_PASS_CREDITS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export const aiBudgetEdge = {
  grantCredits: GRANT_CREDITS,
  spentUsd: 0,
  passSpentUsd: 0,
  balanceReads: 0,
  readUserIds: [] as number[],
  readPassIds: [] as number[],
};

export function resetAiBudgetEdge(): void {
  aiBudgetEdge.grantCredits = GRANT_CREDITS;
  aiBudgetEdge.spentUsd = 0;
  aiBudgetEdge.passSpentUsd = 0;
  aiBudgetEdge.balanceReads = 0;
  aiBudgetEdge.readUserIds = [];
  aiBudgetEdge.readPassIds = [];
}

export function spendEveryCredit(): void {
  aiBudgetEdge.spentUsd = aiBudgetEdge.grantCredits * CREDIT_UNIT_USD;
  aiBudgetEdge.passSpentUsd = SEVEN_DAY_PASS_CREDITS * CREDIT_UNIT_USD;
}

export class UnexpectedDatabaseCallError extends Error {
  constructor(operation: string) {
    super(`the AI budget edge fake was asked to ${operation} the database`);
    this.name = 'UnexpectedDatabaseCallError';
  }
}

const unexpectedDatabaseCalls: UnexpectedDatabaseCallError[] = [];

function refuseDatabaseUse(operation: string): never {
  const error = new UnexpectedDatabaseCallError(operation);
  unexpectedDatabaseCalls.push(error);
  throw error;
}

const unreachableDatabase = new Proxy(function unreachableDatabase() {}, {
  apply: () => refuseDatabaseUse('query'),
  get: (_target, property) => {
    if (typeof property === 'symbol' || property === 'then') {
      return undefined;
    }
    return refuseDatabaseUse(`read "${property}" from`);
  },
});

afterEach(() => {
  const first = unexpectedDatabaseCalls[0];
  unexpectedDatabaseCalls.length = 0;
  if (first !== undefined) {
    throw first;
  }
});

export function unreachableDatabaseModule() {
  return { getDatabase: () => unreachableDatabase };
}

export function fakeAiCreditReadersModule() {
  const readers: AiCreditBalanceReaders = {
    getPlanInputs: async (userId) => {
      aiBudgetEdge.balanceReads += 1;
      aiBudgetEdge.readUserIds.push(userId);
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

export function fakeAnonymousPassCreditReadersModule() {
  const readers: AnonymousPassBalanceReaders = {
    getPass: async (anonymousPassId) => {
      aiBudgetEdge.balanceReads += 1;
      aiBudgetEdge.readPassIds.push(anonymousPassId);
      return { kind: '7d', expiresAt: new Date(Date.now() + DAY_MS) };
    },
    passCostSince: async () => aiBudgetEdge.passSpentUsd,
  };
  return { createAnonymousPassCreditReaders: () => readers };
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
