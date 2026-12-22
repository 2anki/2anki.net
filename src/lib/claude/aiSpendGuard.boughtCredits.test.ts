import { vi, type Mock } from 'vitest';
import {
  AiBudgetDeps,
  AiCreditsExhaustedError,
  assertAiBudget,
  getAiBudgetStatus,
  readAiBudgetStatus,
  resetAiSpendClaims,
  withAiBudget,
} from './aiSpendGuard';
import {
  AiCreditBalance,
  buildBalance,
  CREDIT_UNIT_USD,
} from './aiCredits/balance';
import { AiGiftBalance } from './aiCredits/gift/giftBalance';
import { currentGiftId } from './aiCredits/gift/giftFunding';
import { BOUGHT_CREDITS_RESERVED_PER_CALL } from './aiCredits/creditPaidUpload/boughtCredits';
import { paidWithBoughtCredits } from './aiCredits/creditPaidUpload/boughtCreditsFunding';
import {
  reservedCreditsFor,
  resetInflightReservations,
} from './aiCredits/inflightReservations';
import { track } from '../../services/events/track';
import { recordClaudeUsage } from './recordClaudeUsage';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const trackMock = track as Mock;
const NOW = new Date('2026-11-29T12:00:00.000Z');
const USER = 41;
const GIFT_ID = 9;
const BOUGHT = { userId: USER, boughtCredits: true };
const GIFT_THEN_BOUGHT = { ...BOUGHT, aiGift: 'only' as const };
const PACK_WINDOW_START = new Date('2026-11-20T00:00:00.000Z');
const PACK_WINDOW_END = new Date('2027-02-18T00:00:00.000Z');

function packBalance(credits: number): AiCreditBalance {
  return buildBalance(
    0,
    250,
    (250 - credits) * CREDIT_UNIT_USD,
    PACK_WINDOW_START,
    PACK_WINDOW_END,
    'pass'
  );
}

function allowanceBalance(credits: number): AiCreditBalance {
  return {
    ...packBalance(credits),
    allowance: 300,
    windowStart: new Date('2026-11-01T00:00:00.000Z'),
    windowEnd: new Date('2026-12-01T00:00:00.000Z'),
    resets: 'month',
  };
}

function giftBalance(credits: number): AiGiftBalance {
  return {
    giftId: GIFT_ID,
    credits: Math.max(0, Math.round(credits)),
    rawCredits: credits,
    spent: Math.max(0, Math.round(100 - credits)),
    claimedAt: new Date('2026-11-28T10:00:00.000Z'),
    expiresAt: new Date('2026-12-04T22:00:00.000Z'),
    firstUsedAt: new Date('2026-11-28T10:30:00.000Z'),
  };
}

function makeDeps(overrides: {
  balance?: AiCreditBalance | null;
  pooled?: AiCreditBalance | null;
  balanceError?: Error;
  gift?: AiGiftBalance | null;
}): AiBudgetDeps & { computeBalance: Mock; computeBoughtBalance: Mock } {
  const computeBoughtBalance =
    overrides.balanceError == null
      ? vi.fn().mockResolvedValue(overrides.balance ?? null)
      : vi.fn().mockRejectedValue(overrides.balanceError);
  return {
    computeBalance: vi
      .fn()
      .mockResolvedValue(overrides.pooled ?? overrides.balance ?? null),
    computeBoughtBalance,
    computeGiftBalance: vi.fn().mockResolvedValue(overrides.gift ?? null),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => NOW,
  };
}

// A ledger the way the usage table keeps it: calls finish, their cost is
// recorded, and the next balance read sees it.
function spendingLedger(options: { pack: number; gift?: number }) {
  const spent = { pack: 0, gift: 0 };
  let running = 0;
  let mostAtOnce = 0;
  const deps: AiBudgetDeps = {
    computeBalance: async () => packBalance(options.pack - spent.pack),
    computeBoughtBalance: async () =>
      options.pack - spent.pack > 0
        ? packBalance(options.pack - spent.pack)
        : packBalance(0),
    computeGiftBalance: async () =>
      options.gift == null ? null : giftBalance(options.gift - spent.gift),
    settleRecordedSpend: async () => undefined,
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => NOW,
  };
  const call =
    (cost: number, outcome: 'ok' | 'fail' = 'ok') =>
    async (): Promise<{ gift: number | null; bought: boolean }> => {
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      const paidBy = { gift: currentGiftId(), bought: paidWithBoughtCredits() };
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      if (outcome === 'fail') throw new Error('the call failed');
      if (paidBy.gift != null) spent.gift += cost;
      else spent.pack += cost;
      return paidBy;
    };
  return { deps, call, spent, mostAtOnce: () => mostAtOnce };
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  trackMock.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

describe('withAiBudget on bought credits', () => {
  it('runs a call on a pack that covers the hold and marks it as paid with bought credits', async () => {
    const run = vi.fn(async () => paidWithBoughtCredits());

    const paid = await withAiBudget(
      BOUGHT,
      run,
      makeDeps({ balance: packBalance(250) })
    );

    expect(paid).toBe(true);
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('holds the larger per-call reservation while the call runs', async () => {
    let heldDuringCall = 0;
    await withAiBudget(
      BOUGHT,
      async () => {
        heldDuringCall = reservedCreditsFor(USER);
      },
      makeDeps({ balance: packBalance(250) })
    );

    expect(heldDuringCall).toBe(BOUGHT_CREDITS_RESERVED_PER_CALL);
  });

  it.each([
    ['a balance below the hold', makeDeps({ balance: packBalance(49) })],
    ['an expired or absent grant', makeDeps({ balance: null })],
    [
      'a balance that cannot be read',
      makeDeps({ balanceError: new Error('db down') }),
    ],
    [
      'a balance carrying a plan allowance',
      makeDeps({ balance: allowanceBalance(250) }),
    ],
    [
      'a pooled balance whose only grant is not a purchase',
      makeDeps({ balance: null, pooled: packBalance(250) }),
    ],
  ])('refuses the call on %s, never running it', async (_case, deps) => {
    const run = vi.fn();

    await expect(withAiBudget(BOUGHT, run, deps)).rejects.toBeInstanceOf(
      AiCreditsExhaustedError
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses the call when the guard cannot start', async () => {
    vi.resetModules();
    vi.doMock('../../data_layer', () => ({
      getDatabase: () => {
        throw new Error('no database');
      },
    }));
    const guard = await import('./aiSpendGuard');
    const run = vi.fn();

    await expect(guard.withAiBudget(BOUGHT, run)).rejects.toBeInstanceOf(
      guard.AiCreditsExhaustedError
    );
    expect(run).not.toHaveBeenCalled();
    vi.doUnmock('../../data_layer');
    vi.resetModules();
  });

  it('keeps a plain signed-in caller failing open on an unreadable balance', async () => {
    const run = vi.fn().mockResolvedValue('ran');

    const result = await withAiBudget(
      USER,
      run,
      makeDeps({ balanceError: new Error('db down') })
    );

    expect(result).toBe('ran');
  });
});

describe('calls that find every hold taken wait instead of being refused', () => {
  it('runs all 8 calls on a 250 pack, at most 5 at once', async () => {
    const ledger = spendingLedger({ pack: 250 });

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        withAiBudget(BOUGHT, ledger.call(15), ledger.deps)
      )
    );

    expect(results.map((r) => r.status)).toEqual(Array(8).fill('fulfilled'));
    expect(ledger.mostAtOnce()).toBe(5);
    expect(ledger.spent.pack).toBe(120);
  });

  it('runs 16 calls on 100 gift credits two at a time until the gift is truly spent, then refuses', async () => {
    const ledger = spendingLedger({ pack: 0, gift: 100 });
    let giftSpentAtFirstRefusal: number | null = null;

    const results = await Promise.allSettled(
      Array.from({ length: 16 }, () =>
        withAiBudget(
          { userId: USER, aiGift: 'only' },
          ledger.call(15),
          ledger.deps
        ).catch((error: unknown) => {
          giftSpentAtFirstRefusal ??= ledger.spent.gift;
          throw error;
        })
      )
    );

    const refused = results.filter((r) => r.status === 'rejected');
    expect(ledger.mostAtOnce()).toBe(2);
    expect(giftSpentAtFirstRefusal).toBeGreaterThanOrEqual(100);
    expect(
      refused.every(
        (r) =>
          r.status === 'rejected' && r.reason instanceof AiCreditsExhaustedError
      )
    ).toBe(true);
    expect(results.length - refused.length).toBeGreaterThanOrEqual(7);
  });

  it('completes 6 calls on 30 gift credits and a full pack, the gift first', async () => {
    const ledger = spendingLedger({ pack: 250, gift: 30 });

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        withAiBudget(GIFT_THEN_BOUGHT, ledger.call(15), ledger.deps)
      )
    );

    expect(results).toHaveLength(6);
    expect(ledger.spent.gift).toBeGreaterThanOrEqual(30);
    expect(results.filter((paid) => paid.bought)).not.toHaveLength(0);
    expect(results.every((paid) => paid.gift != null || paid.bought)).toBe(
      true
    );
  });

  it('lets a waiting call run when the running one fails', async () => {
    const ledger = spendingLedger({ pack: 60 });

    const [first, second] = await Promise.allSettled([
      withAiBudget(BOUGHT, ledger.call(15, 'fail'), ledger.deps),
      withAiBudget(BOUGHT, ledger.call(15), ledger.deps),
    ]);

    expect(first.status).toBe('rejected');
    expect(second).toEqual({
      status: 'fulfilled',
      value: { gift: null, bought: true },
    });
    expect(ledger.mostAtOnce()).toBe(1);
  });

  it('settles every call when every running call fails', async () => {
    const ledger = spendingLedger({ pack: 60 });

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        withAiBudget(BOUGHT, ledger.call(15, 'fail'), ledger.deps)
      )
    );

    expect(
      results.map((r) => r.status === 'rejected' && String(r.reason))
    ).toEqual(Array(4).fill('Error: the call failed'));
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('refuses the waiters once the finished calls leave less than a hold', async () => {
    const ledger = spendingLedger({ pack: 120 });

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        withAiBudget(BOUGHT, ledger.call(40), ledger.deps)
      )
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(ledger.spent.pack).toBe(80);
  });

  it('makes a plan account wait for a hold too, running once the first call releases it', async () => {
    const deps = makeDeps({ balance: allowanceBalance(8) });
    let release!: () => void;
    const first = withAiBudget(
      USER,
      () => new Promise<void>((resolve) => (release = resolve)),
      deps
    );
    await new Promise((resolve) => setImmediate(resolve));

    const second = vi.fn().mockResolvedValue('second');
    const waiting = withAiBudget(USER, second, deps);
    await new Promise((resolve) => setImmediate(resolve));
    expect(second).not.toHaveBeenCalled();

    release();
    await first;
    await expect(waiting).resolves.toBe('second');
  });
});

describe('the gift first, then bought credits', () => {
  it('pays from the gift while it has credits, leaving the pack unread', async () => {
    const deps = makeDeps({ balance: packBalance(250), gift: giftBalance(60) });

    const fundedBy = await withAiBudget(
      GIFT_THEN_BOUGHT,
      async () => ({ gift: currentGiftId(), bought: paidWithBoughtCredits() }),
      deps
    );

    expect(fundedBy).toEqual({ gift: GIFT_ID, bought: false });
    expect(deps.computeBoughtBalance).not.toHaveBeenCalled();
  });

  it('pays from the pack once the gift is spent', async () => {
    const fundedBy = await withAiBudget(
      GIFT_THEN_BOUGHT,
      async () => ({ gift: currentGiftId(), bought: paidWithBoughtCredits() }),
      makeDeps({ balance: packBalance(250), gift: giftBalance(0) })
    );

    expect(fundedBy).toEqual({ gift: null, bought: true });
  });

  it('keeps a gift-only call stopped on a spent gift when it carries no bought credits', async () => {
    const deps = makeDeps({ balance: packBalance(250), gift: giftBalance(0) });

    await expect(
      withAiBudget({ userId: USER, aiGift: 'only' }, vi.fn(), deps)
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(deps.computeBoughtBalance).not.toHaveBeenCalled();
  });
});

describe('assertAiBudget and the budget status on bought credits', () => {
  it('admits a pack that covers the hold', async () => {
    await expect(
      assertAiBudget(BOUGHT, makeDeps({ balance: packBalance(50) }))
    ).resolves.toBeUndefined();
  });

  it.each([
    ['below the hold', packBalance(49)],
    ['absent', null],
  ])('refuses a pack balance %s', async (_case, balance) => {
    await expect(
      assertAiBudget(BOUGHT, makeDeps({ balance }))
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
  });

  it('says exhausted on an unreadable balance', async () => {
    const status = await getAiBudgetStatus(
      BOUGHT,
      makeDeps({ balanceError: new Error('db down') })
    );

    expect(status).toEqual({ exhausted: true, balance: null });
  });

  it('says a gift with credits pays before the pack is read', async () => {
    const deps = makeDeps({ balance: null, gift: giftBalance(30) });

    const status = await readAiBudgetStatus(GIFT_THEN_BOUGHT, deps);

    expect(status.exhausted).toBe(false);
    expect(deps.computeBoughtBalance).not.toHaveBeenCalled();
  });

  it('records no exhausted event for a pack with credits below the hold', async () => {
    await getAiBudgetStatus(BOUGHT, makeDeps({ balance: packBalance(20) }));
    await new Promise((resolve) => setImmediate(resolve));

    expect(trackMock).not.toHaveBeenCalledWith(
      'ai_credits_exhausted',
      expect.anything()
    );
  });
});

describe('the usage event for a call paid with bought credits', () => {
  const usage = { input_tokens: 10_000, output_tokens: 5_000 };

  function usageProps(): Record<string, unknown> {
    return trackMock.mock.calls.find(
      ([name]) => name === 'ai_usage_recorded'
    )?.[1]?.props as Record<string, unknown>;
  }

  // What the charged-spend query sums: cost of rows not marked unbillable and
  // not stamped with a gift (`chargedCost` in AiUsageMetricsRepository).
  function chargedUsd(): number {
    return trackMock.mock.calls
      .filter(([name]) => name === 'ai_usage_recorded')
      .map(([, event]) => (event as { props: Record<string, unknown> }).props)
      .filter((props) => props.billable !== false && props.gift_id == null)
      .reduce((sum, props) => sum + Number(props.cost_usd), 0);
  }

  it('carries paid_with, is billable and carries no gift, so charged spend counts it', async () => {
    await withAiBudget(
      BOUGHT,
      async () =>
        recordClaudeUsage({
          surface: 'conversion',
          model: 'claude-sonnet-4-5',
          usage,
          userId: USER,
        }),
      makeDeps({ balance: packBalance(250) })
    );

    const props = usageProps();
    expect(props).toMatchObject({ paid_with: 'bought_credits' });
    expect(props).not.toHaveProperty('billable');
    expect(props).not.toHaveProperty('gift_id');
  });

  it('lowers the bought balance read afterwards by the call cost', async () => {
    const ledgerDeps: AiBudgetDeps = {
      ...makeDeps({}),
      computeBoughtBalance: async () =>
        buildBalance(
          0,
          250,
          chargedUsd(),
          PACK_WINDOW_START,
          PACK_WINDOW_END,
          'pass'
        ),
    };
    const before = await readAiBudgetStatus(BOUGHT, ledgerDeps);

    await withAiBudget(
      BOUGHT,
      async () =>
        recordClaudeUsage({
          surface: 'conversion',
          model: 'claude-sonnet-4-5',
          usage,
          userId: USER,
        }),
      ledgerDeps
    );
    const after = await readAiBudgetStatus(BOUGHT, ledgerDeps);

    const cost = Number(usageProps().cost_usd);
    expect(cost).toBeGreaterThan(0);
    expect(before.balance?.rawCredits).toBe(250);
    expect(after.balance?.rawCredits).toBeCloseTo(
      250 - cost / CREDIT_UNIT_USD,
      6
    );
  });

  it('leaves a plan-paid call without the prop', async () => {
    await withAiBudget(
      USER,
      async () =>
        recordClaudeUsage({
          surface: 'conversion',
          model: 'claude-sonnet-4-5',
          usage,
          userId: USER,
        }),
      makeDeps({ balance: allowanceBalance(250) })
    );

    expect(usageProps()).not.toHaveProperty('paid_with');
  });
});
