// The free AI credits gift, every number in one place. It is paid for from a
// promotional Anthropic credit that lapses on 2027-01-02 15:43 UTC, so the
// window closes before then and the total is capped: spend past the promotion
// is billed. The cap counts every grant since the gift began, the first round
// (which ended 2026-12-04) included. That credit also pays for every other
// Claude call on the site, and since 2026-12-09 the cap is no longer sized to
// fit inside it: the owner accepted that the gift may spend past the promotion.

export const AI_GIFT_CREDITS_PER_CLAIM = 100;

// Exposure (credits already spent from gift grants plus unspent credits of
// grants that have not expired) may never pass this. A new grant needs room
// for a whole AI_GIFT_CREDITS_PER_CLAIM.
export const AI_GIFT_TOTAL_BUDGET_CREDITS = 30000;

// A grant's clock starts at its first AI call, not when it is made.
export const AI_GIFT_VALID_DAYS = 7;
export const AI_GIFT_VALIDITY_MS = AI_GIFT_VALID_DAYS * 24 * 60 * 60 * 1000;

export const AI_GIFT_CLAIMS_CLOSE_AT = new Date('2026-12-31T12:00:00.000Z');
export const AI_GIFT_CREDITS_EXPIRE_BY = new Date('2027-01-02T12:00:00.000Z');

export const AI_GIFT_MAX_CLAIMS_PER_IP = 3;

// What each gift-paid Claude call holds while it runs. Sized near the most one
// call can cost, so a 100-credit gift has at most two calls running at once
// and can overshoot by little more than one call.
export const AI_GIFT_RESERVED_CREDITS_PER_CALL = 50;

export const AI_GIFT_IP_WINDOW_MS = 24 * 60 * 60 * 1000;

export function giftClaimsOpen(now: Date): boolean {
  return now.getTime() < AI_GIFT_CLAIMS_CLOSE_AT.getTime();
}

export function giftExpiresAfterFirstUse(firstUsedAt: Date): Date {
  const natural = firstUsedAt.getTime() + AI_GIFT_VALIDITY_MS;
  return new Date(Math.min(natural, AI_GIFT_CREDITS_EXPIRE_BY.getTime()));
}

export function giftBudgetHasRoom(exposureCredits: number): boolean {
  return (
    exposureCredits + AI_GIFT_CREDITS_PER_CLAIM <= AI_GIFT_TOTAL_BUDGET_CREDITS
  );
}
