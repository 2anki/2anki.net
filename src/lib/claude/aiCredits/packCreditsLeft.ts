import {
  AiCreditBalanceReaders,
  CREDIT_UNIT_USD,
  computeAiCreditBalance,
  purchasedCreditsOnly,
} from './balance';

export interface PurchasedGrantCredits {
  id: number;
  amountCredits: number;
  expiresAt: Date;
}

// The bought credits an account has not spent yet. The plan pays first, so
// pack credits are what is left of the balance once the plan's own allowance
// is gone, and never more than the packs held when the plan window opened.
// Grants that are not purchases are left out.
export async function packCreditsLeftNow(
  userId: number,
  now: Date,
  readers: AiCreditBalanceReaders
): Promise<number> {
  const balance = await computeAiCreditBalance(
    userId,
    now,
    purchasedCreditsOnly(readers)
  );
  if (balance == null) {
    return 0;
  }
  const windowSpendUsd = await readers.userCostSince(
    userId,
    balance.windowStart
  );
  const packCreditsAtWindowStart =
    balance.rawCredits - balance.allowance + windowSpendUsd / CREDIT_UNIT_USD;
  return Math.max(0, Math.min(packCreditsAtWindowStart, balance.rawCredits));
}

// Packs are spent soonest-to-expire first, so the credits left belong to the
// packs that expire last. A pack's unspent credits are what remains of the
// account's pack credits after every pack expiring after it is counted full.
export function unspentCreditsOfGrant(
  grantId: number,
  activeGrants: PurchasedGrantCredits[],
  packCreditsLeft: number
): number {
  const ordered = [...activeGrants].sort(
    (a, b) => a.expiresAt.getTime() - b.expiresAt.getTime() || a.id - b.id
  );
  const position = ordered.findIndex((grant) => grant.id === grantId);
  if (position < 0) {
    return 0;
  }
  const heldByLaterPacks = ordered
    .slice(position + 1)
    .reduce((sum, grant) => sum + grant.amountCredits, 0);
  return Math.min(
    ordered[position].amountCredits,
    Math.max(0, packCreditsLeft - heldByLaterPacks)
  );
}
