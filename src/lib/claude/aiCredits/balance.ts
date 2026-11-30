import {
  resolveAllowance,
  resolveEarlierAllowance,
  PlanInputs,
  CreditWindowReset,
} from './allowance';

export const CREDIT_UNIT_USD = 0.01;

export interface AiCreditBalance {
  rawCredits: number;
  credits: number;
  spent: number;
  allowance: number;
  windowStart: Date;
  windowEnd: Date | null;
  resets: CreditWindowReset;
}

export interface GrantWindow {
  windowStart: Date;
  windowEnd: Date;
}

export interface AiCreditBalanceReaders {
  getPlanInputs(userId: number, now: Date): Promise<PlanInputs | null>;
  sumActiveCredits(userId: number, now: Date): Promise<number>;
  sumActivePurchasedCredits?(userId: number, now: Date): Promise<number>;
  activeGrantWindow(userId: number, now: Date): Promise<GrantWindow | null>;
  userCostSince(userId: number, since: Date): Promise<number>;
}

export function buildBalance(
  allowanceCredits: number,
  grantCredits: number,
  spendUsd: number,
  windowStart: Date,
  windowEnd: Date | null,
  resets: CreditWindowReset
): AiCreditBalance {
  const spentCredits = spendUsd / CREDIT_UNIT_USD;
  const rawCredits = allowanceCredits + grantCredits - spentCredits;
  return {
    rawCredits,
    credits: Math.max(0, Math.round(rawCredits)),
    spent: Math.max(0, Math.round(spentCredits)),
    allowance: allowanceCredits,
    windowStart,
    windowEnd,
    resets,
  };
}

// A user with unexpired pack credits but no active plan still owns a real
// balance — it just cannot be spent until they resubscribe. Building it purely
// from the grant (zero plan allowance, the grant's own earliest-anchor to
// latest-expiry window, spend counted from that start) is what keeps a paused
// pack visible on the account page instead of vanishing when the plan lapses.
async function computeGrantOnlyBalance(
  userId: number,
  now: Date,
  grantCredits: number,
  readers: AiCreditBalanceReaders
): Promise<AiCreditBalance | null> {
  if (grantCredits <= 0) {
    return null;
  }
  const window = await readers.activeGrantWindow(userId, now);
  if (window == null) {
    return null;
  }
  const spendUsd = await readers.userCostSince(userId, window.windowStart);
  return buildBalance(
    0,
    grantCredits,
    spendUsd,
    window.windowStart,
    window.windowEnd,
    'pass'
  );
}

// The same readers with only purchased grants (`pack`, `apple`) counted, for
// the balance bought credits pay from: a grant from any other source never
// lets an upload spend as if it had been bought. A reader without the
// purchased sum counts none.
export function purchasedCreditsOnly(
  readers: AiCreditBalanceReaders
): AiCreditBalanceReaders {
  return {
    ...readers,
    sumActiveCredits: (userId, now) =>
      readers.sumActivePurchasedCredits?.(userId, now) ?? Promise.resolve(0),
  };
}

// Pack credits last 90 days and plan windows are a month or longer, so a pack
// spans a handful of earlier windows; the cap only stops a malformed plan from
// looping.
const MAX_EARLIER_WINDOWS = 12;

interface EarlierPlanWindow {
  planStart: Date;
  end: Date;
  credits: number;
}

// The plan windows between the earliest active pack's purchase and the start
// of the current window, newest first. A span the plan did not cover carries
// no credits, so all of its spend came from packs.
function earlierPlanWindows(
  inputs: PlanInputs,
  packStart: Date,
  currentWindowStart: Date
): EarlierPlanWindow[] {
  const windows: EarlierPlanWindow[] = [];
  let cursor = currentWindowStart.getTime();
  while (cursor > packStart.getTime()) {
    const allowance =
      windows.length < MAX_EARLIER_WINDOWS
        ? resolveEarlierAllowance(inputs, new Date(cursor - 1))
        : null;
    if (allowance == null || allowance.windowStart.getTime() >= cursor) {
      windows.push({ planStart: packStart, end: new Date(cursor), credits: 0 });
      return windows;
    }
    windows.push({
      planStart: allowance.windowStart,
      end: new Date(cursor),
      credits: allowance.credits,
    });
    cursor = allowance.windowStart.getTime();
  }
  return windows;
}

// What packs paid for in one earlier window: spend past that window's plan
// allowance (the plan pays first), and never more than was spent after the
// pack was bought.
function packSpendInWindow(
  window: EarlierPlanWindow,
  packStart: Date,
  costSince: (since: Date) => number
): number {
  const spendFrom =
    window.planStart.getTime() > packStart.getTime()
      ? window.planStart
      : packStart;
  const windowSpend =
    (costSince(window.planStart) - costSince(window.end)) / CREDIT_UNIT_USD;
  const spendSincePack =
    (costSince(spendFrom) - costSince(window.end)) / CREDIT_UNIT_USD;
  return Math.min(Math.max(0, windowSpend - window.credits), spendSincePack);
}

// The pack credits still unspent when the current plan window opened. Spend in
// earlier windows past their plan allowance came out of the packs and stays
// spent, so a plan reset restores only the plan's own credits. Spend from
// before the earliest active pack was bought is not counted, the same start
// the pack-only balance uses. With no pack, or a pack bought inside the
// current window, nothing extra is read.
async function packCreditsLeftAtWindowStart(
  userId: number,
  now: Date,
  inputs: PlanInputs,
  windowStart: Date,
  grantCredits: number,
  windowSpendUsd: number,
  readers: AiCreditBalanceReaders
): Promise<number> {
  if (grantCredits <= 0) {
    return grantCredits;
  }
  const grantWindow = await readers.activeGrantWindow(userId, now);
  if (
    grantWindow == null ||
    grantWindow.windowStart.getTime() >= windowStart.getTime()
  ) {
    return grantCredits;
  }
  const packStart = grantWindow.windowStart;
  const windows = earlierPlanWindows(inputs, packStart, windowStart);
  const boundaries = new Set<number>();
  for (const window of windows) {
    boundaries.add(window.planStart.getTime());
    boundaries.add(window.end.getTime());
    boundaries.add(Math.max(window.planStart.getTime(), packStart.getTime()));
  }
  boundaries.delete(windowStart.getTime());
  const instants = [...boundaries];
  const costs = await Promise.all(
    instants.map((instant) => readers.userCostSince(userId, new Date(instant)))
  );
  const costByInstant = new Map<number, number>([
    [windowStart.getTime(), windowSpendUsd],
  ]);
  instants.forEach((instant, index) => {
    costByInstant.set(instant, costs[index]);
  });
  const costSince = (since: Date) => costByInstant.get(since.getTime()) ?? 0;
  const packSpent = windows.reduce(
    (sum, window) => sum + packSpendInWindow(window, packStart, costSince),
    0
  );
  return Math.max(0, grantCredits - packSpent);
}

export async function computeAiCreditBalance(
  userId: number,
  now: Date,
  readers: AiCreditBalanceReaders
): Promise<AiCreditBalance | null> {
  const inputs = await readers.getPlanInputs(userId, now);
  if (inputs == null) {
    return null;
  }
  const allowance = resolveAllowance(inputs, now);
  if (allowance != null) {
    const [grantCredits, spendUsd] = await Promise.all([
      readers.sumActiveCredits(userId, now),
      readers.userCostSince(userId, allowance.windowStart),
    ]);
    const packCreditsLeft = await packCreditsLeftAtWindowStart(
      userId,
      now,
      inputs,
      allowance.windowStart,
      grantCredits,
      spendUsd,
      readers
    );
    return buildBalance(
      allowance.credits,
      packCreditsLeft,
      spendUsd,
      allowance.windowStart,
      allowance.windowEnd,
      allowance.resets
    );
  }
  const grantCredits = await readers.sumActiveCredits(userId, now);
  return computeGrantOnlyBalance(userId, now, grantCredits, readers);
}
