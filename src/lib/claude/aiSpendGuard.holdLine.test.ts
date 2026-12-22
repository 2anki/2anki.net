import { vi, type Mock } from 'vitest';
import {
  AiBudgetDeps,
  AiCreditsExhaustedError,
  CREDIT_HOLD_WAIT_MAX_MS,
  CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS,
  creditHoldWaitersFor,
  creditLinesTracked,
  resetAiSpendClaims,
  takeCreditPaidStop,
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

function planBalance(credits: number): AiCreditBalance {
  return buildBalance(
    300,
    0,
    (300 - credits) * CREDIT_UNIT_USD,
    new Date('2026-11-01T00:00:00.000Z'),
    new Date('2026-12-01T00:00:00.000Z'),
    'month'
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
  readMs?: number;
  callMs?: number;
  failingReads?: number[];
}) {
  const readLatency = () =>
    options.readMs == null
      ? Promise.resolve()
      : new Promise((resolve) => setTimeout(resolve, options.readMs));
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
      const read = state.reads;
      await readLatency();
      if (options.failingReads?.includes(read)) {
        throw new Error('the balance read failed');
      }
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
      await new Promise((resolve) => setTimeout(resolve, options.callMs ?? 1));
      state.running -= 1;
      if (onGift) state.pendingGift += cost;
      else state.pendingPack += cost;
      if (outcome === 'fail') throw new Error('the call failed');
    };
  return { deps, call, state };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Attaches the handler at once, so a call refused while the test is awaiting
// something else is never an unhandled rejection.
function settledOf<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  return promise.then(
    (value) => ({ status: 'fulfilled', value }) as const,
    (reason: unknown) => ({ status: 'rejected', reason }) as const
  );
}

async function runAllWithFakeTimers(
  calls: Promise<PromiseSettledResult<unknown>>[],
  stepMs: number
): Promise<PromiseSettledResult<unknown>[]> {
  let done = false;
  const all = Promise.all(calls).then((results) => {
    done = true;
    return results;
  });
  while (!done) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  return all;
}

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

  it.each([
    [256, 9, 30],
    [1024, 9, 30],
    [1024, 0, 1],
  ])(
    'reads the balance at most three times per chunk for %i chunks with reads taking %i ms and failing calls taking %i ms',
    async (chunks, readMs, callMs) => {
      vi.useFakeTimers();
      const book = ledger({ pack: 250, readMs, callMs });
      let attempt = 0;
      const mostlyFailing = () => {
        attempt += 1;
        return book.call(0, 'c', attempt % 10 === 0 ? 'ok' : 'fail')();
      };

      const results = await runAllWithFakeTimers(
        Array.from({ length: chunks }, () =>
          settledOf(withAiBudget(BOUGHT, mostlyFailing, book.deps))
        ),
        1
      );

      expect(results).toHaveLength(chunks);
      expect(book.state.reads).toBeLessThanOrEqual(3 * chunks);
      expect(creditLinesTracked()).toBe(0);
    },
    30_000
  );

  it('keeps nothing per account once a job ends, and nothing for plain calls', async () => {
    const book = ledger({ pack: 250 });

    await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        withAiBudget(BOUGHT, book.call(10), book.deps)
      )
    );
    await withAiBudget(USER, async () => undefined, book.deps);

    expect(creditLinesTracked()).toBe(0);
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
    const first = settledOf(
      withAiBudget(BOUGHT, book.call(30, 'a'), book.deps)
    );
    await flush();
    const second = settledOf(
      withAiBudget(BOUGHT, book.call(30, 'b'), book.deps)
    );
    await flush();
    const third = settledOf(
      withAiBudget(BOUGHT, book.call(30, 'c'), book.deps)
    );

    const results = await Promise.all([first, second, third]);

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
    const failing = settledOf(
      withAiBudget(GIFT_ONLY, book.call(0, 'a', 'fail'), book.deps)
    );
    await flush();
    const waiting = settledOf(
      withAiBudget(GIFT_ONLY, book.call(10, 'b'), book.deps)
    );

    expect((await failing).status).toBe('rejected');
    expect((await waiting).status).toBe('fulfilled');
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
    const second = settledOf(withAiBudget(BOUGHT, secondRun, book.deps));
    await flush();

    finishFirst();
    await first;
    releaseRead();

    const outcome = await second;
    expect(outcome.status).toBe('rejected');
    expect(outcome.status === 'rejected' && outcome.reason).toBeInstanceOf(
      AiCreditsExhaustedError
    );
    expect(secondRun).not.toHaveBeenCalled();
  });

  it.each(Array.from({ length: 24 }, (_, hops) => hops))(
    'admits nothing on a stale balance when a hold is released %i microtasks after the read returns',
    async (hops) => {
      const book = ledger({ pack: 60 });
      let finishFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => (finishFirst = resolve));
      const first = settledOf(
        withAiBudget(
          BOUGHT,
          async () => {
            await firstGate;
            book.state.pendingPack += 60;
          },
          book.deps
        )
      );
      await flush();
      const plainRead = book.deps.computeBoughtBalance!;
      book.deps.computeBoughtBalance = async (userId, now) => {
        const value = await plainRead(userId, now);
        void (async () => {
          for (let i = 0; i < hops; i += 1) await Promise.resolve();
          finishFirst();
        })();
        return value;
      };
      const secondRun = vi.fn();
      const second = settledOf(withAiBudget(BOUGHT, secondRun, book.deps));

      await first;
      const outcome = await second;

      expect(outcome.status).toBe('rejected');
      expect(secondRun).not.toHaveBeenCalled();
    }
  );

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
    const second = settledOf(withAiBudget(GIFT_ONLY, secondRun, book.deps));
    await flush();

    vi.setSystemTime(new Date('2026-12-04T22:01:00.000Z'));
    finishFirst();
    await first;

    const outcome = await second;
    expect(outcome.status === 'rejected' && outcome.reason).toBeInstanceOf(
      AiCreditsExhaustedError
    );
    expect(secondRun).not.toHaveBeenCalled();
  });
});

describe('a balance read that fails', () => {
  it('reads again in place after one failed read, so every call runs and nothing is flagged', async () => {
    const book = ledger({ pack: 250, failingReads: [3] });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        settledOf(withAiBudget(BOUGHT, book.call(10, `c${i}`), book.deps))
      )
    );

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(book.state.started).toEqual(
      Array.from({ length: 10 }, (_, i) => `c${i}`)
    );
    expect(takeCreditPaidStop(USER)).toBeNull();
  });

  it('stops at a second failed read in a row, keeping what ran a prefix of the document and saying it stopped', async () => {
    const book = ledger({ pack: 250, failingReads: [3, 4] });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        settledOf(withAiBudget(BOUGHT, book.call(10, `c${i}`), book.deps))
      )
    );

    const ran = results.filter((r) => r.status === 'fulfilled').length;
    expect(ran).toBe(2);
    expect(book.state.started).toEqual(['c0', 'c1']);
    expect(takeCreditPaidStop(USER)).toBe('stopped');
    expect(creditLinesTracked()).toBe(0);
  });
});

describe('a provider outage, every call failing', () => {
  it.each([
    ['a pack', BOUGHT, { pack: 250 }],
    [
      'the gift',
      GIFT_ONLY,
      {
        pack: 0,
        gift: { credits: 100, expiresAt: new Date('2099-01-01T00:00:00.000Z') },
      },
    ],
  ])(
    'tries 30 calls on %s for 1 024 chunks, as many as a plan tries, then stops',
    async (_wallet, subject, options) => {
      vi.useFakeTimers();
      const book = ledger({ ...options, callMs: 30 });

      const results = await runAllWithFakeTimers(
        Array.from({ length: 1024 }, () =>
          settledOf(withAiBudget(subject, book.call(0, 'c', 'fail'), book.deps))
        ),
        10
      );

      expect(results).toHaveLength(1024);
      expect(book.state.ran).toBe(CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS);
      expect(takeCreditPaidStop(USER)).toBe('stopped');
      expect(creditLinesTracked()).toBe(0);
    },
    30_000
  );

  it('matches a plan account, which tries one wave of 30 calls on a 300-credit allowance and refuses the rest', async () => {
    vi.useFakeTimers();
    const book = ledger({ pack: 0, callMs: 30 });
    book.deps.computeBalance = async () =>
      buildBalance(
        300,
        0,
        0,
        new Date('2026-11-01T00:00:00.000Z'),
        new Date('2026-12-01T00:00:00.000Z'),
        'month'
      );

    const results = await runAllWithFakeTimers(
      Array.from({ length: 1024 }, () =>
        settledOf(withAiBudget(USER, book.call(0, 'c', 'fail'), book.deps))
      ),
      10
    );

    expect(results).toHaveLength(1024);
    expect(book.state.ran).toBe(CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS);
  }, 30_000);

  it('tries 30 calls on a plan with 40 credits left, though every call joined the line before the count was reached', async () => {
    vi.useFakeTimers();
    const book = ledger({ pack: 0, callMs: 30 });
    book.deps.computeBalance = async () => planBalance(40);

    const results = await runAllWithFakeTimers(
      Array.from({ length: 1024 }, () =>
        settledOf(withAiBudget(USER, book.call(0, 'c', 'fail'), book.deps))
      ),
      10
    );

    expect(results).toHaveLength(1024);
    expect(book.state.ran).toBe(CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS);
  }, 30_000);

  it('keeps a plan line waiting after 29 failures, so the 30th call succeeding lets the 31st run', async () => {
    vi.useFakeTimers();
    const book = ledger({ pack: 0, callMs: 30 });
    book.deps.computeBalance = async () => planBalance(300);
    const failingUntilThirtieth = () =>
      book.call(0, 'c', book.state.ran < 29 ? 'fail' : 'ok')();

    const results = await runAllWithFakeTimers(
      Array.from({ length: 31 }, () =>
        settledOf(withAiBudget(USER, failingUntilThirtieth, book.deps))
      ),
      10
    );

    expect(book.state.ran).toBe(31);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(29);
  }, 30_000);

  it('keeps going while some calls succeed', async () => {
    const book = ledger({ pack: 250 });
    let attempt = 0;
    const flaky = () => {
      attempt += 1;
      return book.call(0, 'c', attempt % 10 === 0 ? 'ok' : 'fail')();
    };

    await Promise.all(
      Array.from({ length: 120 }, () =>
        settledOf(withAiBudget(BOUGHT, flaky, book.deps))
      )
    );

    expect(book.state.ran).toBe(120);
    expect(takeCreditPaidStop(USER)).toBeNull();
  });
});

describe('a long document at real call times', () => {
  const MINUTE = 60 * 1000;

  it.each([
    ['93 seconds', 93_000, 'pack'],
    ['216 seconds', 216_000, 'pack'],
    ['93 seconds', 93_000, 'gift'],
    ['216 seconds', 216_000, 'gift'],
  ])(
    'converts 17 chunks at %s a call on the %s as far as the credits allow, never stopping at the ceiling',
    async (_label, callMs, wallet) => {
      vi.useFakeTimers();
      const book =
        wallet === 'pack'
          ? ledger({ pack: 250, callMs })
          : ledger({
              pack: 0,
              callMs,
              gift: {
                credits: 100,
                expiresAt: new Date('2099-01-01T00:00:00.000Z'),
              },
            });
      const subject = wallet === 'pack' ? BOUGHT : GIFT_ONLY;

      const results = await runAllWithFakeTimers(
        Array.from({ length: 17 }, () =>
          settledOf(withAiBudget(subject, book.call(15.3), book.deps))
        ),
        MINUTE
      );

      const ran = results.filter((r) => r.status === 'fulfilled').length;
      expect(takeCreditPaidStop(USER)).toBeNull();
      expect(ran).toBe(wallet === 'pack' ? 14 : 7);
    },
    30_000
  );

  it('stops waiters 5 minutes after the last released hold, not 5 minutes after they arrived', async () => {
    vi.useFakeTimers();
    const book = ledger({ pack: 250 });
    const stuck = new Promise<void>(() => undefined);
    let finishFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => (finishFirst = resolve));
    void settledOf(withAiBudget(BOUGHT, () => firstGate, book.deps));
    for (let i = 0; i < 4; i += 1) {
      void settledOf(withAiBudget(BOUGHT, () => stuck, book.deps));
    }
    await vi.advanceTimersByTimeAsync(0);
    const waiters = Array.from({ length: 3 }, () =>
      settledOf(withAiBudget(BOUGHT, () => stuck, book.deps))
    );
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    finishFirst();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);

    expect(takeCreditPaidStop(USER)).toBeNull();
    expect(creditHoldWaitersFor(USER)).toBe(2);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    const outcomes = await Promise.all(waiters.slice(1));
    expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(2);
    expect(takeCreditPaidStop(USER)).toBe('took_too_long');
    expect(creditHoldWaitersFor(USER)).toBe(0);
  });
});

describe('the wait ceiling', () => {
  it('stops a call that waited the whole ceiling and records that it took too long', async () => {
    vi.useFakeTimers();
    const book = ledger({ pack: 250 });
    const stuck = new Promise<void>(() => undefined);
    const holders = Array.from({ length: 5 }, () =>
      settledOf(withAiBudget(BOUGHT, () => stuck, book.deps))
    );
    await vi.advanceTimersByTimeAsync(0);
    const waiterRun = vi.fn();
    const settled = withAiBudget(BOUGHT, waiterRun, book.deps).catch(
      (error: unknown) => error
    );
    await vi.advanceTimersByTimeAsync(CREDIT_HOLD_WAIT_MAX_MS - 1_000);
    expect(waiterRun).not.toHaveBeenCalled();
    expect(takeCreditPaidStop(USER)).toBeNull();

    await vi.advanceTimersByTimeAsync(2_000);

    expect(await settled).toBeInstanceOf(AiCreditsExhaustedError);
    expect(waiterRun).not.toHaveBeenCalled();
    expect(takeCreditPaidStop(USER)).toBe('took_too_long');
    expect(takeCreditPaidStop(USER)).toBeNull();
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
