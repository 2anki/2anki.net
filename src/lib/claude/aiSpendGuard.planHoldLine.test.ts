import { vi, type Mock } from 'vitest';
import {
  AiBudgetDeps,
  AiCreditsExhaustedError,
  CREDIT_HOLD_WAIT_MAX_MS,
  ConversionCancelledError,
  planHoldWaitersFor,
  resetAiSpendClaims,
  runAsDocumentPart,
  withAiBudget,
} from './aiSpendGuard';
import { AiCreditBalance } from './aiCredits/balance';
import { AiGiftBalance } from './aiCredits/gift/giftBalance';
import {
  RESERVED_CREDITS_PER_INFLIGHT_CALL,
  reservedCreditsFor,
  resetInflightReservations,
} from './aiCredits/inflightReservations';
import { runCancellableConversion } from './conversionCancel';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const USER = 42;
const NOW = new Date('2026-12-22T12:00:00.000Z');
const MINUTE = 60 * 1000;

function balanceWith(rawCredits: number): AiCreditBalance {
  return {
    rawCredits,
    credits: Math.max(0, Math.round(rawCredits)),
    spent: Math.max(0, Math.round(300 - rawCredits)),
    allowance: 300,
    windowStart: new Date('2026-12-01T00:00:00.000Z'),
    windowEnd: new Date('2027-01-01T00:00:00.000Z'),
    resets: 'period',
  };
}

function giftWith(credits: number): AiGiftBalance {
  return {
    giftId: 9,
    credits,
    rawCredits: credits,
    spent: 100 - credits,
    claimedAt: new Date('2026-12-22T10:00:00.000Z'),
    expiresAt: new Date('2026-12-24T10:00:00.000Z'),
    firstUsedAt: new Date('2026-12-22T10:30:00.000Z'),
  };
}

function makeDeps(
  balance: AiCreditBalance,
  gift: AiGiftBalance | null = null
): AiBudgetDeps & { computeBalance: Mock; computeGiftBalance: Mock } {
  return {
    computeBalance: vi.fn().mockResolvedValue(balance),
    computeGiftBalance: vi.fn().mockResolvedValue(gift),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => NOW,
  };
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function heldCall(
  subject: Parameters<typeof withAiBudget>[0],
  deps: AiBudgetDeps,
  label: string
): { done: Promise<string>; release: () => void } {
  const g = gate();
  const done = withAiBudget(
    subject,
    async () => {
      await g.wait;
      return label;
    },
    deps
  );
  return { done, release: g.open };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function heldDocumentParts(
  subject: Parameters<typeof withAiBudget>[0],
  deps: AiBudgetDeps,
  count: number
): { settled: Promise<unknown>[]; finish: (outcome: 'ok' | 'fail') => void } {
  const gates = Array.from({ length: count }, () => gate());
  const outcomes: ('ok' | 'fail')[] = [];
  const settled = gates.map((g, index) =>
    runAsDocumentPart(() =>
      withAiBudget(
        subject,
        async () => {
          await g.wait;
          if (outcomes[index] === 'fail') throw new Error('the call failed');
          return 'cards';
        },
        deps
      )
    ).catch((error: unknown) => error)
  );
  let next = 0;
  const finish = (outcome: 'ok' | 'fail') => {
    outcomes[next] = outcome;
    gates[next].open();
    next += 1;
  };
  return { settled, finish };
}

async function finishAll(
  parts: ReturnType<typeof heldDocumentParts>,
  outcomeOf: (index: number) => 'ok' | 'fail'
): Promise<void> {
  for (let index = 0; index < parts.settled.length; index += 1) {
    parts.finish(outcomeOf(index));
    await parts.settled[index];
    await flush();
  }
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('plan hold line: a release during a waiter read', () => {
  it('reads again and refuses the waiter when the balance it read was spent by a call released mid-read', async () => {
    const deps = makeDeps(balanceWith(2 * RESERVED_CREDITS_PER_INFLIGHT_CALL));
    const first = heldCall(USER, deps, 'first');
    const second = heldCall(USER, deps, 'second');
    await flush();
    expect(reservedCreditsFor(USER)).toBe(
      2 * RESERVED_CREDITS_PER_INFLIGHT_CALL
    );

    const third = vi.fn().mockResolvedValue('third');
    const waiting = withAiBudget(USER, third, deps);
    const outcome = waiting.catch((error: unknown) => error);
    await flush();
    expect(planHoldWaitersFor(USER)).toBe(1);

    const staleRead = gate();
    deps.computeBalance = vi
      .fn()
      .mockImplementationOnce(async () => {
        await staleRead.wait;
        return balanceWith(RESERVED_CREDITS_PER_INFLIGHT_CALL);
      })
      .mockResolvedValue(balanceWith(0));

    first.release();
    await expect(first.done).resolves.toBe('first');
    await flush();
    expect(deps.computeBalance).toHaveBeenCalledTimes(1);

    second.release();
    await expect(second.done).resolves.toBe('second');
    staleRead.open();

    expect(await outcome).toBeInstanceOf(AiCreditsExhaustedError);
    expect(third).not.toHaveBeenCalled();
    expect(reservedCreditsFor(USER)).toBe(0);
  });
});

describe('plan hold line: a waiter whose job is cancelled', () => {
  it('makes no Claude call on the gift when the job was cancelled while it waited', async () => {
    const deps = makeDeps(
      balanceWith(RESERVED_CREDITS_PER_INFLIGHT_CALL),
      giftWith(100)
    );
    const subject = { userId: USER, aiGift: 'fallback' as const };
    const first = heldCall(subject, deps, 'first');
    await flush();

    let cancelled = false;
    const claudeCall = vi.fn().mockResolvedValue('cards');
    const waiting = runCancellableConversion(
      { jobId: 'job-1', cancelled: async () => cancelled },
      () => withAiBudget(subject, claudeCall, deps)
    );
    const outcome = waiting.catch((error: unknown) => error);
    await flush();
    expect(planHoldWaitersFor(subject)).toBe(1);

    cancelled = true;
    deps.computeBalance = vi.fn().mockResolvedValue(balanceWith(0));
    first.release();
    await first.done;

    expect(await outcome).toBeInstanceOf(ConversionCancelledError);
    expect(claudeCall).not.toHaveBeenCalled();
  });
});

describe('plan hold line: a call after 30 document parts that may all fail', () => {
  const PLAN_HOLDS = 30;

  it('keeps a chat reply waiting while the parts run, then refuses it without a call once all of them failed', async () => {
    const deps = makeDeps(
      balanceWith(PLAN_HOLDS * RESERVED_CREDITS_PER_INFLIGHT_CALL)
    );
    const parts = heldDocumentParts(USER, deps, PLAN_HOLDS);
    await flush();
    const chatReply = vi.fn().mockResolvedValue('reply');
    const chat = withAiBudget(USER, chatReply, deps).catch(
      (error: unknown) => error
    );
    await flush();
    expect(planHoldWaitersFor(USER)).toBe(1);

    for (let index = 0; index < PLAN_HOLDS - 1; index += 1) {
      parts.finish('fail');
      await parts.settled[index];
      await flush();
      expect(planHoldWaitersFor(USER)).toBe(1);
    }
    parts.finish('fail');

    expect(await chat).toBeInstanceOf(AiCreditsExhaustedError);
    expect(chatReply).not.toHaveBeenCalled();
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('runs the chat reply once one of the parts succeeds', async () => {
    const deps = makeDeps(
      balanceWith(PLAN_HOLDS * RESERVED_CREDITS_PER_INFLIGHT_CALL)
    );
    const parts = heldDocumentParts(USER, deps, PLAN_HOLDS);
    await flush();
    const chatReply = vi.fn().mockResolvedValue('reply');
    const chat = withAiBudget(USER, chatReply, deps);
    await flush();

    await finishAll(parts, (index) =>
      index === PLAN_HOLDS - 1 ? 'ok' : 'fail'
    );

    await expect(chat).resolves.toBe('reply');
    expect(chatReply).toHaveBeenCalledTimes(1);
  });

  it('refuses a gift-fallback call whose plan ran out while it waited on 30 failures, leaving the gift untouched', async () => {
    const subject = { userId: USER, aiGift: 'fallback' as const };
    const deps = makeDeps(
      balanceWith(PLAN_HOLDS * RESERVED_CREDITS_PER_INFLIGHT_CALL),
      giftWith(100)
    );
    const parts = heldDocumentParts(subject, deps, PLAN_HOLDS);
    await flush();
    const claudeCall = vi.fn().mockResolvedValue('cards');
    const waiting = runAsDocumentPart(() =>
      withAiBudget(subject, claudeCall, deps)
    ).catch((error: unknown) => error);
    await flush();
    expect(planHoldWaitersFor(subject)).toBe(1);

    deps.computeBalance.mockResolvedValue(balanceWith(0));
    await finishAll(parts, () => 'fail');

    expect(await waiting).toBeInstanceOf(AiCreditsExhaustedError);
    expect(claudeCall).not.toHaveBeenCalled();
    expect(deps.computeGiftBalance).not.toHaveBeenCalled();
  });
});

describe('plan hold line: how long a call waits', () => {
  it('stops a call made outside a document after five minutes in line, while the document parts ahead of it keep their turn', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const deps = makeDeps(balanceWith(RESERVED_CREDITS_PER_INFLIGHT_CALL));
    const firstPart = gate();
    const secondPart = gate();
    const running = runAsDocumentPart(() =>
      withAiBudget(
        USER,
        async () => {
          await firstPart.wait;
          return 'part 1';
        },
        deps
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    const queuedSecond = runAsDocumentPart(() =>
      withAiBudget(
        USER,
        async () => {
          await secondPart.wait;
          return 'part 2';
        },
        deps
      )
    );
    const thirdPart = vi.fn().mockResolvedValue('part 3');
    const queuedThird = runAsDocumentPart(() =>
      withAiBudget(USER, thirdPart, deps)
    );
    await vi.advanceTimersByTimeAsync(0);
    const chatReply = vi.fn().mockResolvedValue('reply');
    const chat = withAiBudget(USER, chatReply, deps).catch(
      (error: unknown) => error
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(planHoldWaitersFor(USER)).toBe(3);

    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    firstPart.open();
    await expect(running).resolves.toBe('part 1');
    await vi.advanceTimersByTimeAsync(0);
    expect(planHoldWaitersFor(USER)).toBe(2);

    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await chat).toBeInstanceOf(AiCreditsExhaustedError);
    expect(chatReply).not.toHaveBeenCalled();
    expect(planHoldWaitersFor(USER)).toBe(1);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    secondPart.open();
    await expect(queuedSecond).resolves.toBe('part 2');
    await expect(queuedThird).resolves.toBe('part 3');
    expect(thirdPart).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a call outside a document', <T>(run: () => Promise<T>) => run()],
    ['a document part', runAsDocumentPart],
  ])(
    'gives %s that arrives after a long silent call five minutes from its own arrival',
    async (_label, wrap) => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const deps = makeDeps(balanceWith(RESERVED_CREDITS_PER_INFLIGHT_CALL));
      const longCall = heldCall(USER, deps, 'long');
      await vi.advanceTimersByTimeAsync(CREDIT_HOLD_WAIT_MAX_MS + MINUTE);

      const lateCall = vi.fn().mockResolvedValue('late');
      const late = wrap(() => withAiBudget(USER, lateCall, deps));
      await vi.advanceTimersByTimeAsync(0);
      expect(planHoldWaitersFor(USER)).toBe(1);

      await vi.advanceTimersByTimeAsync(CREDIT_HOLD_WAIT_MAX_MS - MINUTE);
      expect(planHoldWaitersFor(USER)).toBe(1);

      longCall.release();
      await expect(longCall.done).resolves.toBe('long');
      await expect(late).resolves.toBe('late');
    }
  );

  it('stops a late arrival five minutes after it joined when no hold is released', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const deps = makeDeps(balanceWith(RESERVED_CREDITS_PER_INFLIGHT_CALL));
    const longCall = heldCall(USER, deps, 'long');
    await vi.advanceTimersByTimeAsync(CREDIT_HOLD_WAIT_MAX_MS + MINUTE);

    const lateCall = vi.fn().mockResolvedValue('late');
    const late = runAsDocumentPart(() =>
      withAiBudget(USER, lateCall, deps)
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(CREDIT_HOLD_WAIT_MAX_MS);

    expect(await late).toBeInstanceOf(AiCreditsExhaustedError);
    expect(lateCall).not.toHaveBeenCalled();
    longCall.release();
    await longCall.done;
  });
});

describe('plan hold line: a document whose every part fails', () => {
  const DOCUMENT_PARTS = 1024;

  async function convertDocument(
    deps: AiBudgetDeps,
    workers: number,
    outcome: () => Promise<string>
  ): Promise<number> {
    let calls = 0;
    let cursor = 0;
    const call = async () => {
      calls += 1;
      await flush();
      return outcome();
    };
    await runAsDocumentPart(async () => {
      const worker = async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          if (index >= DOCUMENT_PARTS) return;
          await withAiBudget(USER, call, deps).catch(() => undefined);
        }
      };
      await Promise.all(Array.from({ length: workers }, worker));
    });
    return calls;
  }

  const failing = async (): Promise<string> => {
    throw new Error('529 overloaded');
  };

  it.each([
    [300, 4],
    [40, 4],
    [300, 1],
    [40, 1],
  ])(
    'on a %i-credit plan with %i at a time, stops after 30 calls',
    async (credits, workers) => {
      const deps = makeDeps(balanceWith(credits));

      const calls = await convertDocument(deps, workers, failing);

      expect(calls).toBe(30);
      expect(reservedCreditsFor(USER)).toBe(0);
    }
  );

  it.each([
    ['a new document', runAsDocumentPart],
    ['a call outside a document', <T>(run: () => Promise<T>) => run()],
  ])('runs %s after a document stopped by an outage', async (_label, wrap) => {
    const deps = makeDeps(balanceWith(300));
    await convertDocument(deps, 4, failing);

    const next = vi.fn().mockResolvedValue('cards');
    await expect(wrap(() => withAiBudget(USER, next, deps))).resolves.toBe(
      'cards'
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
