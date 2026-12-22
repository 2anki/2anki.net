import { vi, type Mock } from 'vitest';
import {
  AiBudgetDeps,
  AiCreditsExhaustedError,
  resetAiSpendClaims,
  runAsDocumentPart,
  withAiBudget,
} from './aiSpendGuard';
import { AiCreditBalance } from './aiCredits/balance';
import {
  reservedCreditsFor,
  resetInflightReservations,
} from './aiCredits/inflightReservations';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const USER = 42;
const NOW = new Date('2026-12-22T12:00:00.000Z');
const DOCUMENT_PARTS = 256;
const WORKERS = 4;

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

function makeDeps(balance: AiCreditBalance): AiBudgetDeps & {
  computeBalance: Mock;
} {
  return {
    computeBalance: vi.fn().mockResolvedValue(balance),
    computeGiftBalance: vi.fn().mockResolvedValue(null),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    now: () => NOW,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

interface DocumentRun {
  calls: number;
  refused: number;
}

async function convertDocument(
  deps: AiBudgetDeps,
  parts: number,
  outcome: () => Promise<string>
): Promise<DocumentRun> {
  const run: DocumentRun = { calls: 0, refused: 0 };
  let cursor = 0;
  const call = async () => {
    run.calls += 1;
    await flush();
    return outcome();
  };
  await runAsDocumentPart(async () => {
    const worker = async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= parts) return;
        await withAiBudget(USER, call, deps).catch((error: unknown) => {
          if (error instanceof AiCreditsExhaustedError) run.refused += 1;
        });
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
  });
  return run;
}

const failing = async (): Promise<string> => {
  throw new Error('529 overloaded');
};

const healthy = async (): Promise<string> => 'cards';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('plan hold line: a failing and a healthy document of one account at once', () => {
  it('stops the failing document after 30 calls while the healthy one makes every call', async () => {
    const deps = makeDeps(balanceWith(300));

    const [failed, converted] = await Promise.all([
      convertDocument(deps, DOCUMENT_PARTS, failing),
      convertDocument(deps, DOCUMENT_PARTS, healthy),
    ]);

    expect(failed.calls).toBe(30);
    expect(converted).toEqual({ calls: DOCUMENT_PARTS, refused: 0 });
    expect(reservedCreditsFor(USER)).toBe(0);
  });
});
