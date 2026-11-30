import { AiCreditBalanceReaders } from './balance';
import { PlanInputs } from './allowance';
import { packCreditsLeftNow, unspentCreditsOfGrant } from './packCreditsLeft';

const NOW = new Date('2026-06-10T12:00:00.000Z');

const noPlan: PlanInputs = {
  passes: [],
  subscriptions: [],
  patreon: false,
  ankifyAccess: false,
};

const subscriber: PlanInputs = {
  ...noPlan,
  subscriptions: [
    {
      periodStart: new Date('2026-06-01T00:00:00.000Z'),
      periodEnd: new Date('2026-07-01T00:00:00.000Z'),
      unitAmount: 799,
    },
  ],
};

function readers(
  plan: PlanInputs,
  purchasedCredits: number,
  spendUsd: number
): AiCreditBalanceReaders {
  return {
    getPlanInputs: async () => plan,
    sumActiveCredits: async () => purchasedCredits + 100,
    sumActivePurchasedCredits: async () => purchasedCredits,
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-06-02T00:00:00.000Z'),
      windowEnd: new Date('2026-08-31T00:00:00.000Z'),
    }),
    userCostSince: async () => spendUsd,
  };
}

describe('packCreditsLeftNow', () => {
  it.each([
    ['an account with no plan', noPlan, 250, 1, 150],
    ['an account with no plan that spent past its packs', noPlan, 250, 3, 0],
    ['a subscriber still on plan credits', subscriber, 250, 1, 250],
    ['a subscriber past the plan allowance', subscriber, 250, 4, 150],
    ['an account with no pack', subscriber, 0, 0, 0],
  ])('reads %s', async (_case, plan, purchased, spendUsd, expected) => {
    expect(
      await packCreditsLeftNow(1, NOW, readers(plan, purchased, spendUsd))
    ).toBeCloseTo(expected);
  });
});

describe('unspentCreditsOfGrant', () => {
  const grants = [
    { id: 2, amountCredits: 250, expiresAt: new Date('2026-09-01') },
    { id: 1, amountCredits: 250, expiresAt: new Date('2026-08-01') },
  ];

  it.each([
    [1, 400, 150],
    [2, 400, 250],
    [1, 200, 0],
    [2, 200, 200],
    [3, 400, 0],
  ])('grant %i with %i pack credits left keeps %i', (id, left, expected) => {
    expect(unspentCreditsOfGrant(id, grants, left)).toBe(expected);
  });
});
