import type { AiCreditBalance } from '../balance';

// What each Claude call paid with bought credits holds while it runs: the
// same size as the gift's hold, near the most one call can cost. A pack has a
// fixed price and its holder has no plan, so the plan's small hold (which lets
// one conversion start a call per 10 credits at once) would let a 250-credit
// pack run some 25 chunks together and end several times over its balance.
export const BOUGHT_CREDITS_RESERVED_PER_CALL = 50;

// Bought credits pay for an upload's Claude calls only for an account with no
// plan allowance (every unexpired ai_credit_grants row is a pack bought on the
// web or in the app), and only while what is left, less the holds of calls
// already running, covers one more whole hold. An account with a plan
// allowance (an Ankify comp without a subscription) is not paid
// for this way, so its uploads stay as they were.
export function boughtCreditsCover(
  balance: AiCreditBalance | null,
  reserved: number = 0
): boolean {
  return (
    balance != null &&
    balance.allowance === 0 &&
    balance.credits - reserved >= BOUGHT_CREDITS_RESERVED_PER_CALL
  );
}
