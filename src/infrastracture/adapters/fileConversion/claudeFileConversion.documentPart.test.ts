import { vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { AiBudgetDeps } from '../../../lib/claude/aiSpendGuard';
import type { AiCreditBalance } from '../../../lib/claude/aiCredits/balance';

const guard = vi.hoisted(() => ({ deps: null as AiBudgetDeps | null }));

vi.mock('../../../lib/claude/aiSpendGuard', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../lib/claude/aiSpendGuard')>();
  return {
    ...actual,
    withAiBudget: <T>(
      subject: Parameters<typeof actual.withAiBudget>[0],
      run: () => Promise<T>
    ) => actual.withAiBudget(subject, run, guard.deps ?? undefined),
  };
});

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import { createAnthropicCardModelProvider } from '../../../lib/claude/providers/anthropicCardModel';
import { convertWithClaude } from './claudeFileConversion';
import {
  planHoldWaitersFor,
  resetAiSpendClaims,
} from '../../../lib/claude/aiSpendGuard';
import {
  RESERVED_CREDITS_PER_INFLIGHT_CALL,
  resetInflightReservations,
} from '../../../lib/claude/aiCredits/inflightReservations';

const USER = 42;
const MINUTE = 60 * 1000;

function balanceWith(rawCredits: number): AiCreditBalance {
  return {
    rawCredits,
    credits: rawCredits,
    spent: 300 - rawCredits,
    allowance: 300,
    windowStart: new Date('2026-12-01T00:00:00.000Z'),
    windowEnd: new Date('2027-01-01T00:00:00.000Z'),
    resets: 'period',
  };
}

function clientWithHeldCalls(): {
  client: Anthropic;
  finishNext: () => void;
} {
  const finishers: Array<() => void> = [];
  const stream = () => {
    const finalMessage = new Promise((resolve) => {
      finishers.push(() =>
        resolve({
          model: 'claude-sonnet-5',
          content: [{ type: 'text', text: '<p>ok</p>' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 10 },
        })
      );
    });
    return { finalMessage: () => finalMessage };
  };
  const client = { messages: { stream } } as unknown as Anthropic;
  return { client, finishNext: () => finishers.shift()?.() };
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  guard.deps = {
    computeBalance: vi
      .fn()
      .mockResolvedValue(balanceWith(RESERVED_CREDITS_PER_INFLIGHT_CALL)),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
  };
});

afterEach(() => {
  vi.useRealTimers();
  guard.deps = null;
});

describe('convertWithClaude as a part of a document', () => {
  it('keeps a file waiting past five minutes in line while the files ahead of it keep finishing', async () => {
    const { client, finishNext } = clientWithHeldCalls();
    const convertFile = () =>
      convertWithClaude(
        createAnthropicCardModelProvider(client),
        'system prompt',
        [{ type: 'text', text: 'f' }],
        { userId: USER, anonymousPassId: null }
      );
    const files = [convertFile(), convertFile(), convertFile()];
    await vi.advanceTimersByTimeAsync(0);
    expect(planHoldWaitersFor(USER)).toBe(2);

    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    finishNext();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(planHoldWaitersFor(USER)).toBe(1);
    finishNext();
    await vi.advanceTimersByTimeAsync(0);
    finishNext();

    await expect(Promise.all(files)).resolves.toEqual([
      '<p>ok</p>',
      '<p>ok</p>',
      '<p>ok</p>',
    ]);
  });
});
