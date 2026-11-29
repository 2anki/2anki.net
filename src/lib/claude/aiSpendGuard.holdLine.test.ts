import { vi, type Mock } from 'vitest';
import {
  AiBudgetDeps,
  AiCreditsExhaustedError,
  CREDIT_HOLD_WAIT_MAX_MS,
  creditHoldWaitersFor,
  resetAiSpendClaims,
  takeCreditWaitCeilingStop,
  withAiBudget,
} from './aiSpendGuard';
import {
  AiCreditBalance,
  buildBalance,
  CREDIT_UNIT_USD,
} from './aiCredits/balance';
import { AiGiftBalance } from './aiCredits/gift/giftBalance';
import { currentGiftId } from './aiCredits/gift/giftFunding';
import {
  reservedCreditsFor,
  resetInflightReservations,
} from './aiCredits/inflightReservations';
import { track } from '../../services/events/track';
import { recordClaudeUsage } from './recordClaudeUsage';
import { runOnBoughtCredits } from './aiCredits/creditPaidUpload/boughtCreditsFunding';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const trackMock = track as Mock;
const USER = 41;
const BOUGHT = { userId: USER, boughtCredits: true };
const GIFT_ONLY = { userId: USER, aiGift: 'only' as const };

function pack(credits: number): AiCreditBalance {
  return buildBalance(
    0,
    250,
    (250 - credits) * CREDIT_UNIT_USD,
    new Date('2026-11-20T00:00:00.000Z'),
    new Date('2027-02-18T00:00:00.000Z'),
    'pass'
  );
}

function gift(credits: number, expiresAt: Date): AiGiftBalance {
  return {
    giftId: 9,
    credits: Math.max(0, Math.round(credits)),
    rawCredits: credits,
    spent: 0,
    claimedAt: new Date('2026-11-28T10:00:00.000Z'),
    expiresAt,
    firstUsedAt: new Date('2026-11-28T10:30:00.000Z'),
  };
}

// A usage ledger the way the events sink keeps it: a finished call's cost is
// pending until the sink's durable writes settle, then the balance read sees
// it. Every balance read is counted.
function ledger(options: {
  pack: number;
  gift?: { credits: number; expiresAt: Date };
}) {
  const state = {
    pendingPack: 0,
    recordedPack: 0,
    pendingGift: 0,
    recordedGift: 0,
    reads: 0,
    ran: 0,
    running: 0,
    started: [] as string[],
  };
  const deps: AiBudgetDeps = {
    computeBalance: async () => pack(options.pack - state.recordedPack),
    computeBoughtBalance: async () => {
      state.reads += 1;
      return pack(options.pack - state.recordedPack);
    },
    computeGiftBalance: async (_userId, now) => {
      state.reads += 1;
      if (options.gift == null) return null;
      if (now.getTime() >= options.gift.expiresAt.getTime()) return null;
      return gift(
        options.gift.credits - state.recordedGift,
        options.gift.expiresAt
      );
    },
    settleRecordedSpend: async () => {
      state.recordedPack += state.pendingPack;
      state.pendingPack = 0;
      state.recordedGift += state.pendingGift;
      state.pendingGift = 0;
    },
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => new Date(Date.now()),
  };
  const call =
    (cost: number, label = 'call', outcome: 'ok' | 'fail' = 'ok') =>
    async () => {
      state.running += 1;
      state.ran += 1;
      state.started.push(label);
      const onGift = currentGiftId() != null;
      await new Promise((resolve) => setTimeout(resolve, 1));
      state.running -= 1;
      if (onGift) state.pendingGift += cost;
      else state.pendingPack += cost;
      if (outcome === 'fail') throw new Error('the call failed');
    };
  return { deps, call, state };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  trackMock.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the line of credit-paid calls waiting for a hold', () => {
  it('reads the balance about once per call for 256 chunks, not once per call per release', async () => {
    const book = ledger({ pack: 250 });

    await Promise.allSettled(
      Array.from({ length: 256 }, () =>
        withAiBudget(BOUGHT, book.call(12), book.deps)
      )
    );

    expect(book.state.ran).toBeGreaterThan(10);
    expect(book.state.reads).toBeLessThanOrEqual(256 + 3 * book.state.ran + 10);
    expect(creditHoldWaitersFor(USER)).toBe(0);
  });

  it('serves waiters first in, first out', async () => {
    const book = ledger({ pack: 60 });
    const runs: Promise<unknown>[] = [];
    for (const label of ['a', 'b', 'c', 'd']) {
      runs.push(withAiBudget(BOUGHT, book.call(1, label), book.deps));
      await flush();
    }

    await Promise.all(runs);

    expect(book.state.started).toEqual(['a', 'b', 'c', 'd']);
  });

  it('passes the wake down the line when a woken waiter is refused', async () => {
    const book = ledger({ pack: 60 });
    const first = withAiBudget(BOUGHT, book.call(30, 'a'), book.deps);
    await flush();
    const second = withAiBudget(BOUGHT, book.call(30, 'b'), book.deps);
    await flush();
    const third = withAiBudget(BOUGHT, book.call(30, 'c'), book.deps);

    const results = await Promise.allSettled([first, second, third]);

    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'rejected',
    ]);
    expect(book.state.started).toEqual(['a']);
    expect(creditHoldWaitersFor(USER)).toBe(0);
  }, 2_000);

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'strands no waiter after a mix of successes, failures and refusals (seed %i)',
    async (seed) => {
      let random = seed;
      const next = () => {
        random = (random * 48271) % 2147483647;
        return random / 2147483647;
      };
      const book = ledger({ pack: 160 + Math.floor(next() * 200) });
      const calls = Array.from({ length: 30 }, (_, i) =>
        withAiBudget(
          BOUGHT,
          book.call(
            5 + Math.floor(next() * 40),
            `c${i}`,
            next() < 0.3 ? 'fail' : 'ok'
          ),
          book.deps
        )
      );

      await Promise.allSettled(calls);

      expect(creditHoldWaitersFor(USER)).toBe(0);
      expect(reservedCreditsFor(USER)).toBe(0);
    },
    5_000
  );

  it('wakes the gift line when a gift-paid call fails', async () => {
    const book = ledger({
      pack: 0,
      gift: { credits: 40, expiresAt: new Date('2099-01-01T00:00:00.000Z') },
    });
    const failing = withAiBudget(
      GIFT_ONLY,
      book.call(0, 'a', 'fail'),
      book.deps
    );
    await flush();
    const waiting = withAiBudget(GIFT_ONLY, book.call(10, 'b'), book.deps);

    await expect(failing).rejects.toThrow('the call failed');
    await expect(waiting).resolves.toBeUndefined();
    expect(book.state.started).toEqual(['a', 'b']);
  }, 2_000);
});

describe('what the line reads before admitting a call', () => {
  it('waits for the finished calls to be written, so a full pack at 75 credits a call ends no lower than minus 125', async () => {
    const book = ledger({ pack: 250 });

    await Promise.allSettled(
      Array.from({ length: 16 }, () =>
        withAiBudget(BOUGHT, book.call(75), book.deps)
      )
    );
    await book.deps.settleRecordedSpend?.();

    expect(250 - book.state.recordedPack).toBeGreaterThanOrEqual(-125);
  });

  it('reads again when a hold is released during a read, so a stale balance admits nothing', async () => {
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => (releaseRead = resolve));
    const book = ledger({ pack: 100 });
    const plainRead = book.deps.computeBoughtBalance!;
    let reads = 0;
    book.deps.computeBoughtBalance = async (userId, now) => {
      reads += 1;
      const value = await plainRead(userId, now);
      if (reads === 2) await readGate;
      return value;
    };
    let finishFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => (finishFirst = resolve));
    const first = withAiBudget(
      BOUGHT,
      async () => {
        await firstGate;
        book.state.pendingPack += 60;
      },
      book.deps
    );
    await flush();
    const secondRun = vi.fn();
    const second = withAiBudget(BOUGHT, secondRun, book.deps);
    await flush();

    finishFirst();
    await first;
    releaseRead();

    await expect(second).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(secondRun).not.toHaveBeenCalled();
  });

  it('reads the gift at the current time, so a gift that expired while a call waited does not pay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T21:55:00.000Z'));
    const book = ledger({
      pack: 0,
      gift: { credits: 40, expiresAt: new Date('2026-12-04T22:00:00.000Z') },
    });
    let finishFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => (finishFirst = resolve));
    const first = withAiBudget(GIFT_ONLY, () => firstGate, book.deps);
    await flush();
    const secondRun = vi.fn();
    const second = withAiBudget(GIFT_ONLY, secondRun, book.deps);
    await flush();

    vi.setSystemTime(new Date('2026-12-04T22:01:00.000Z'));
    finishFirst();
    await first;

    await expect(second).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(secondRun).not.toHaveBeenCalled();
  });
});

describe('the wait ceiling', () => {
  it('stops a call that waited the whole ceiling and records that it took too long', async () => {
    vi.useFakeTimers();
    const book = ledger({ pack: 250 });
    const stuck = new Promise<void>(() => undefined);
    const holders = Array.from({ length: 5 }, () =>
      withAiBudget(BOUGHT, () => stuck, book.deps)
    );
    await vi.advanceTimersByTimeAsync(0);
    const waiterRun = vi.fn();
    const waiter = withAiBudget(BOUGHT, waiterRun, book.deps);
    const settled = waiter.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(CREDIT_HOLD_WAIT_MAX_MS - 1_000);
    expect(waiterRun).not.toHaveBeenCalled();
    expect(takeCreditWaitCeilingStop(USER)).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(await settled).toBeInstanceOf(AiCreditsExhaustedError);
    expect(waiterRun).not.toHaveBeenCalled();
    expect(takeCreditWaitCeilingStop(USER)).toBe(true);
    expect(takeCreditWaitCeilingStop(USER)).toBe(false);
    expect(creditHoldWaitersFor(USER)).toBe(0);
    void holders;
  });

  it('is a few minutes, long enough for a running call to finish and short enough not to hold a conversion child', () => {
    expect(CREDIT_HOLD_WAIT_MAX_MS).toBe(5 * 60 * 1000);
  });
});

describe('a call the model refused', () => {
  const usage = { input_tokens: 10_000, output_tokens: 0 };

  function lastUsageProps(): Record<string, unknown> {
    const calls = trackMock.mock.calls.filter(
      ([name]) => name === 'ai_usage_recorded'
    );
    return calls[calls.length - 1][1].props as Record<string, unknown>;
  }

  it('is charged to bought credits, as the gift is charged', async () => {
    await runOnBoughtCredits(async () =>
      recordClaudeUsage({
        surface: 'conversion',
        model: 'claude-sonnet-4-5',
        usage,
        userId: USER,
        billable: false,
      })
    );

    expect(lastUsageProps()).not.toHaveProperty('billable');
    expect(lastUsageProps()).toMatchObject({ paid_with: 'bought_credits' });
  });

  it('stays unbilled for a plan account, as before', async () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-4-5',
      usage,
      userId: USER,
      billable: false,
    });

    expect(lastUsageProps()).toMatchObject({ billable: false });
  });
});
