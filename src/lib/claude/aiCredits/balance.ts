import { resolveAllowance, PlanInputs, CreditWindowReset } from './allowance';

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

// An unexpired grant with what is left of it: its credits less the bought
// credits charged to it on usage events (`bought_credit_grants`). It is not
// floored at zero: a grant charged past its credits (only a twice-failed
// split does that) takes the excess out of the other grants rather than
// letting it vanish.
export interface GrantCreditsLeft {
  id: number;
  expiresAt: Date;
  creditsLeft: number;
  createdAt?: Date;
}

// What an account was charged since an instant: every charged call's cost,
// and the part of it paid from bought credits (`bought_credits`, in credits).
// A call recorded before bought credits were split out carries no part, so it
// reads as paid by the plan, as it always did.
export interface UsageCostSplit {
  costUsd: number;
  boughtCredits: number;
  // The charged cost of rows with no split at all (spend recorded before
  // the ledger, or by an account that held no grant then), and when the
  // last of them was recorded.
  unsplitCostUsd?: number;
  lastUnsplitAt?: Date | null;
}

export interface AiCreditBalanceReaders {
  getPlanInputs(userId: number, now: Date): Promise<PlanInputs | null>;
  sumActiveCredits(userId: number, now: Date): Promise<number>;
  sumActivePurchasedCredits?(userId: number, now: Date): Promise<number>;
  activeGrantsLeft(userId: number, now: Date): Promise<GrantCreditsLeft[]>;
  activePurchasedGrantsLeft?(
    userId: number,
    now: Date
  ): Promise<GrantCreditsLeft[]>;
  activeGrantWindow(userId: number, now: Date): Promise<GrantWindow | null>;
  userCostSince(userId: number, since: Date): Promise<number>;
  userCostSplitSince(userId: number, since: Date): Promise<UsageCostSplit>;
}

export function sumCreditsLeft(grants: GrantCreditsLeft[]): number {
  return grants.reduce((sum, grant) => sum + grant.creditsLeft, 0);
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
    activeGrantsLeft: (userId, now) =>
      readers.activePurchasedGrantsLeft?.(userId, now) ?? Promise.resolve([]),
  };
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
    // The plan's allowance pays only for this window's spend that was not
    // charged to bought credits; each grant keeps what was not charged to it
    // over its whole life, so a plan reset restores the plan alone. Adding
    // this window's bought part back to the grants is that same sum written
    // as allowance + grants − spend.
    const [grants, spend] = await Promise.all([
      readers.activeGrantsLeft(userId, now),
      readers.userCostSplitSince(userId, allowance.windowStart),
    ]);
    return buildBalance(
      allowance.credits,
      sumCreditsLeft(grants) + spend.boughtCredits,
      spend.costUsd,
      allowance.windowStart,
      allowance.windowEnd,
      allowance.resets
    );
  }
  const grantCredits = await readers.sumActiveCredits(userId, now);
  return computeGrantOnlyBalance(userId, now, grantCredits, readers);
}
