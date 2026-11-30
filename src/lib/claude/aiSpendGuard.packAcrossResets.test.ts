import { vi, type Mock } from 'vitest';
import {
  AiBudgetDeps,
  AiCreditsExhaustedError,
  assertAiBudget,
  resetAiSpendClaims,
  withAiBudget,
} from './aiSpendGuard';
import {
  AiCreditBalanceReaders,
  computeAiCreditBalance,
} from './aiCredits/balance';
import { PlanInputs } from './aiCredits/allowance';
import { resetInflightReservations } from './aiCredits/inflightReservations';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const NOW = new Date('2026-06-10T12:00:00.000Z');
const PACK_BOUGHT = new Date('2026-05-10T00:00:00.000Z');
const PACK_EXPIRES = new Date('2026-08-08T00:00:00.000Z');

const subscriber: PlanInputs = {
  passes: [],
  subscriptions: [
    {
      periodStart: new Date('2026-06-01T00:00:00.000Z'),
      periodEnd: new Date('2026-07-01T00:00:00.000Z'),
      unitAmount: 799,
    },
  ],
  patreon: false,
  ankifyAccess: false,
};

interface RecordedSpend {
  at: Date;
  usd: number;
}

function subscriberWithPack(spends: RecordedSpend[]): AiCreditBalanceReaders {
  return {
    getPlanInputs: async () => subscriber,
    sumActiveCredits: async () => 250,
    activeGrantWindow: async () => ({
      windowStart: PACK_BOUGHT,
      windowEnd: PACK_EXPIRES,
    }),
    userCostSince: async (_userId, since) =>
      spends
        .filter((spend) => spend.at.getTime() >= since.getTime())
        .reduce((sum, spend) => sum + spend.usd, 0),
  };
}

function guardDeps(readers: AiCreditBalanceReaders): AiBudgetDeps & {
  sendAlert: Mock;
} {
  return {
    computeBalance: (userId, now) =>
      computeAiCreditBalance(userId, now, readers),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => NOW,
  };
}

const packSpentLastPeriod: RecordedSpend = {
  at: new Date('2026-05-20T00:00:00.000Z'),
  usd: 5.5,
};
const planSpentThisPeriod: RecordedSpend = {
  at: new Date('2026-06-05T00:00:00.000Z'),
  usd: 3,
};

describe('the spend guard for a subscriber whose pack was spent before the reset', () => {
  beforeEach(() => {
    resetAiSpendClaims();
    resetInflightReservations();
  });

  it('refuses once this period plan credits are spent too', async () => {
    const deps = guardDeps(
      subscriberWithPack([packSpentLastPeriod, planSpentThisPeriod])
    );

    await expect(assertAiBudget(42, deps)).rejects.toThrow(
      AiCreditsExhaustedError
    );
  });

  it('does not run a metered call on the refilled pack', async () => {
    const deps = guardDeps(
      subscriberWithPack([packSpentLastPeriod, planSpentThisPeriod])
    );
    const run = vi.fn().mockResolvedValue('cards');

    await expect(withAiBudget(42, run, deps)).rejects.toThrow(
      AiCreditsExhaustedError
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('still runs the call on the plan credits the reset restored', async () => {
    const deps = guardDeps(subscriberWithPack([packSpentLastPeriod]));
    const run = vi.fn().mockResolvedValue('cards');

    await expect(withAiBudget(42, run, deps)).resolves.toBe('cards');
  });

  it('still runs the call on pack credits left after the reset', async () => {
    const deps = guardDeps(
      subscriberWithPack([
        { at: new Date('2026-05-20T00:00:00.000Z'), usd: 4 },
        planSpentThisPeriod,
      ])
    );
    const run = vi.fn().mockResolvedValue('cards');

    await expect(withAiBudget(42, run, deps)).resolves.toBe('cards');
  });
});
