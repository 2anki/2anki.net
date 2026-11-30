import knex from 'knex';
import { vi } from 'vitest';

import { createAiGiftReaders } from './createAiGiftReaders';

const ledger = vi.hoisted(() => ({
  grantCreditsLeft: 250,
  windowCostUsd: 0,
  windowBoughtCredits: 0,
}));

vi.mock('./createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    getPlanInputs: async () => ({
      passes: [],
      subscriptions: [
        {
          periodStart: new Date(Date.now() - 24 * 60 * 60 * 1000),
          periodEnd: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
          unitAmount: 799,
        },
      ],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: async () => 250,
    activeGrantsLeft: async () => [
      {
        id: 1,
        expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
        creditsLeft: ledger.grantCreditsLeft,
      },
    ],
    activeGrantWindow: async () => null,
    userCostSince: async () => ledger.windowCostUsd,
    userCostSplitSince: async () => ({
      costUsd: ledger.windowCostUsd,
      boughtCredits: ledger.windowBoughtCredits,
    }),
  }),
}));

describe('createAiGiftReaders', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the wall clock, the same time the gift conversion marker used before', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T08:30:00.000Z'));

    const readers = createAiGiftReaders(knex({ client: 'pg' }));

    expect(readers.now().getTime()).toBe(Date.now());
    expect(readers.now().toISOString()).toBe('2026-12-02T08:30:00.000Z');
  });

  it.each([
    ['a subscriber whose plan and pack were both spent', 3, 0, 0, true],
    ['a subscriber whose pack still has credits', 3, 0, 120, false],
    ['a subscriber whose pack paid this window until spent', 4, 100, 0, true],
  ])(
    'reads planSpent from the ledger balance for %s',
    async (_case, costUsd, bought, packLeft, spent) => {
      ledger.windowCostUsd = costUsd;
      ledger.windowBoughtCredits = bought;
      ledger.grantCreditsLeft = packLeft;

      const readers = createAiGiftReaders(knex({ client: 'pg' }));

      expect(await readers.planSpent(7)).toBe(spent);
    }
  );
});
