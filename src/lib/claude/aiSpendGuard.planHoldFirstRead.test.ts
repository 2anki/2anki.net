import { vi, type Mock } from 'vitest';
import { AiBudgetDeps, resetAiSpendClaims, withAiBudget } from './aiSpendGuard';
import { AiCreditBalance } from './aiCredits/balance';
import { resetInflightReservations } from './aiCredits/inflightReservations';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const USER = 42;
const NOW = new Date('2026-12-22T12:00:00.000Z');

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

function makeDeps(
  balance: AiCreditBalance
): AiBudgetDeps & { computeBalance: Mock; settleRecordedSpend: Mock } {
  return {
    computeBalance: vi.fn().mockResolvedValue(balance),
    computeGiftBalance: vi.fn().mockResolvedValue(null),
    reader: {
      userRecordedCostSince: vi.fn().mockResolvedValue(0),
      eventCountSince: vi.fn().mockResolvedValue(0),
    },
    sendAlert: vi.fn().mockResolvedValue(undefined),
    settleRecordedSpend: vi.fn().mockResolvedValue(undefined),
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

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plan hold line: the first balance read of a call', () => {
  it('reads again when a running call is released during the first read of a call that never waited', async () => {
    const balance = balanceWith(300);
    const deps = makeDeps(balance);
    const running = gate();
    const runningDone = withAiBudget(
      USER,
      async () => {
        await running.wait;
        return 'running';
      },
      deps
    );
    await flush();
    const readsBefore = deps.computeBalance.mock.calls.length;

    const firstRead = gate();
    deps.computeBalance.mockImplementationOnce(async () => {
      await firstRead.wait;
      return balance;
    });
    const newcomer = vi.fn().mockResolvedValue('newcomer');
    const newcomerDone = withAiBudget(USER, newcomer, deps);
    await flush();
    expect(deps.computeBalance.mock.calls.length - readsBefore).toBe(1);

    running.open();
    await runningDone;
    firstRead.open();

    await expect(newcomerDone).resolves.toBe('newcomer');
    expect(deps.computeBalance.mock.calls.length - readsBefore).toBe(2);
  });

  it('waits for pending usage writes before the first balance read', async () => {
    const deps = makeDeps(balanceWith(300));
    const pendingWrites = gate();
    deps.settleRecordedSpend.mockImplementationOnce(() => pendingWrites.wait);
    const call = vi.fn().mockResolvedValue('done');

    const done = withAiBudget(USER, call, deps);
    await flush();
    expect(deps.computeBalance).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();

    pendingWrites.open();
    await expect(done).resolves.toBe('done');
    expect(deps.computeBalance).toHaveBeenCalled();
  });
});
