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
import { resetAiSpendClaims } from '../../../lib/claude/aiSpendGuard';
import {
  reservedCreditsFor,
  resetInflightReservations,
} from '../../../lib/claude/aiCredits/inflightReservations';

const USER = 42;
const FILES = 200;
const FILE_CONVERSION_CONCURRENCY = 4;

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

function clientWhoseCallsFail(): { client: Anthropic; calls: () => number } {
  let calls = 0;
  const stream = () => {
    calls += 1;
    const finalMessage = new Promise((resolve) => setTimeout(resolve, 3)).then(
      () => {
        throw new Error('529 overloaded');
      }
    );
    finalMessage.catch(() => undefined);
    return { finalMessage: () => finalMessage };
  };
  const client = { messages: { stream } } as unknown as Anthropic;
  return { client, calls: () => calls };
}

async function convertFilesFourAtATime(client: Anthropic): Promise<void> {
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= FILES) return;
      await convertWithClaude(
        createAnthropicCardModelProvider(client),
        'system prompt',
        [{ type: 'text', text: `file ${index}` }],
        { userId: USER, anonymousPassId: null }
      ).catch(() => undefined);
    }
  };
  await Promise.all(
    Array.from({ length: FILE_CONVERSION_CONCURRENCY }, worker)
  );
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  guard.deps = {
    computeBalance: vi.fn().mockResolvedValue(balanceWith(300)),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
  };
});

afterEach(() => {
  guard.deps = null;
  vi.restoreAllMocks();
});

describe('convertWithClaude for many files of one upload during an outage', () => {
  it('stops after 30 calls of 200 files, four at a time, and releases every hold', async () => {
    const { client, calls } = clientWhoseCallsFail();

    await convertFilesFourAtATime(client);

    expect(calls()).toBe(30);
    expect(reservedCreditsFor(USER)).toBe(0);
  });
});
