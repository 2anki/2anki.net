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
import { AiCreditBalance } from './aiCredits/balance';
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

function packBalance(credits: number): AiCreditBalance {
  return {
    rawCredits: credits,
    credits,
    spent: 250 - credits,
    allowance: 0,
    windowStart: new Date('2026-11-20T00:00:00.000Z'),
    windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    resets: 'pass',
  };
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
    credits,
    rawCredits: credits,
    spent: 100 - credits,
    claimedAt: new Date('2026-11-28T10:00:00.000Z'),
    expiresAt: new Date('2026-12-04T22:00:00.000Z'),
    firstUsedAt: new Date('2026-11-28T10:30:00.000Z'),
  };
}

function makeDeps(overrides: {
  balance?: AiCreditBalance | null;
  balanceError?: Error;
  gift?: AiGiftBalance | null;
}): AiBudgetDeps & { computeBalance: Mock } {
  const computeBalance =
    overrides.balanceError == null
      ? vi.fn().mockResolvedValue(overrides.balance ?? null)
      : vi.fn().mockRejectedValue(overrides.balanceError);
  return {
    computeBalance,
    computeGiftBalance: vi.fn().mockResolvedValue(overrides.gift ?? null),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => NOW,
  };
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

  it('lets only as many calls run at once as the balance covers whole holds', async () => {
    const deps = makeDeps({ balance: packBalance(120) });
    const releases: (() => void)[] = [];
    const runs = Array.from({ length: 4 }, () =>
      withAiBudget(
        BOUGHT,
        () => new Promise<void>((resolve) => releases.push(resolve)),
        deps
      )
    );
    const allSettled = Promise.allSettled(runs);
    await new Promise((resolve) => setImmediate(resolve));

    expect(releases).toHaveLength(2);
    releases.forEach((release) => release());
    const settled = await allSettled;
    expect(settled.map((s) => s.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected',
    ]);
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

describe('the gift first, then bought credits', () => {
  it('pays from the gift while it has credits, leaving the pack unread', async () => {
    const deps = makeDeps({ balance: packBalance(250), gift: giftBalance(60) });

    const fundedBy = await withAiBudget(
      { ...BOUGHT, aiGift: 'only' },
      async () => ({ gift: currentGiftId(), bought: paidWithBoughtCredits() }),
      deps
    );

    expect(fundedBy).toEqual({ gift: GIFT_ID, bought: false });
    expect(deps.computeBalance).not.toHaveBeenCalled();
  });

  it('pays from the pack once the gift is spent', async () => {
    const fundedBy = await withAiBudget(
      { ...BOUGHT, aiGift: 'only' },
      async () => ({ gift: currentGiftId(), bought: paidWithBoughtCredits() }),
      makeDeps({ balance: packBalance(250), gift: giftBalance(0) })
    );

    expect(fundedBy).toEqual({ gift: null, bought: true });
  });

  it('does not reach the pack while gift credits are only held by calls still running', async () => {
    const deps = makeDeps({ balance: packBalance(250), gift: giftBalance(40) });
    let release!: () => void;
    const first = withAiBudget(
      { ...BOUGHT, aiGift: 'only' },
      () => new Promise<void>((resolve) => (release = resolve)),
      deps
    );
    await new Promise((resolve) => setImmediate(resolve));

    await expect(
      withAiBudget({ ...BOUGHT, aiGift: 'only' }, vi.fn(), deps)
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(deps.computeBalance).not.toHaveBeenCalled();
    release();
    await first;
  });

  it('keeps a gift-only call stopped on a spent gift when it carries no bought credits', async () => {
    const deps = makeDeps({ balance: packBalance(250), gift: giftBalance(0) });

    await expect(
      withAiBudget({ userId: USER, aiGift: 'only' }, vi.fn(), deps)
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(deps.computeBalance).not.toHaveBeenCalled();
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

    const status = await readAiBudgetStatus(
      { ...BOUGHT, aiGift: 'only' },
      deps
    );

    expect(status.exhausted).toBe(false);
    expect(deps.computeBalance).not.toHaveBeenCalled();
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
  it('carries paid_with so bought-credit spend reads apart from plan and gift spend', async () => {
    await withAiBudget(
      BOUGHT,
      async () =>
        recordClaudeUsage({
          surface: 'conversion',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 1000, output_tokens: 500 },
          userId: USER,
        }),
      makeDeps({ balance: packBalance(250) })
    );

    expect(trackMock).toHaveBeenCalledWith(
      'ai_usage_recorded',
      expect.objectContaining({
        userId: USER,
        props: expect.objectContaining({ paid_with: 'bought_credits' }),
      })
    );
  });

  it('leaves a plan-paid call without the prop', async () => {
    await withAiBudget(
      USER,
      async () =>
        recordClaudeUsage({
          surface: 'conversion',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 1000, output_tokens: 500 },
          userId: USER,
        }),
      makeDeps({ balance: allowanceBalance(250) })
    );

    const props = trackMock.mock.calls.find(
      ([name]) => name === 'ai_usage_recorded'
    )?.[1]?.props as Record<string, unknown>;
    expect(props).not.toHaveProperty('paid_with');
  });
});
