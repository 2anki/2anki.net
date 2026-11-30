import { resolveAllowance } from './allowance';
import {
  AiCreditBalanceReaders,
  CREDIT_UNIT_USD,
  GrantCreditsLeft,
  UsageCostSplit,
} from './balance';

export type SettlementReaders = Pick<
  AiCreditBalanceReaders,
  'getPlanInputs' | 'activeGrantsLeft' | 'userCostSplitSince'
>;

export interface SettlementState {
  planCreditsLeft: number;
  grants: GrantCreditsLeft[];
  // Plan overspend by rows with no split, which drew on the grants that
  // existed then (bought before `overflowBefore`), soonest to expire first,
  // without a stamp saying so.
  unsplitOverflow?: number;
  overflowBefore?: Date | null;
}

// How a charged call's credits were paid: the part bought credits paid, and
// which grant paid how much of it. The rest was the plan's.
export interface BoughtCreditSplit {
  boughtCredits: number;
  byGrant: Record<string, number>;
}

const NO_SPLIT_SPEND: UsageCostSplit = { costUsd: 0, boughtCredits: 0 };

// What the plan and each grant have left at the moment a call is charged. An
// account with no plan has nothing on the plan side.
export async function readSettlementState(
  userId: number,
  now: Date,
  readers: SettlementReaders
): Promise<SettlementState> {
  const inputs = await readers.getPlanInputs(userId, now);
  const allowance = inputs == null ? null : resolveAllowance(inputs, now);
  const [grants, spend] = await Promise.all([
    readers.activeGrantsLeft(userId, now),
    allowance == null
      ? Promise.resolve(NO_SPLIT_SPEND)
      : readers.userCostSplitSince(userId, allowance.windowStart),
  ]);
  const planSpentCredits =
    spend.costUsd / CREDIT_UNIT_USD - spend.boughtCredits;
  const planCreditsLeft =
    allowance == null ? 0 : allowance.credits - planSpentCredits;
  const unsplitCredits = (spend.unsplitCostUsd ?? 0) / CREDIT_UNIT_USD;
  return {
    planCreditsLeft,
    grants,
    unsplitOverflow:
      allowance == null
        ? 0
        : Math.min(
            Math.max(0, -planCreditsLeft),
            Math.max(0, unsplitCredits - allowance.credits)
          ),
    overflowBefore: spend.lastUnsplitAt ?? null,
  };
}

function roundCredits(credits: number): number {
  return Math.round(credits * 1e6) / 1e6;
}

// Rows recorded before the ledger carry no stamp, so the plan reads past its
// allowance by what they took from the grants. Packs are spent soonest to
// expire first, and only a grant that existed by the last such row can have
// paid, so that overflow is taken off those grants' credits before a new
// charge is placed: the charge then lands on the grants that still hold the
// credits. Overspend by stamped rows (calls past every balance) is not
// placed, as it never came out of a grant. Nothing is stamped for it.
function withUnsplitOverflowPlaced(
  soonestFirst: GrantCreditsLeft[],
  state: SettlementState
): GrantCreditsLeft[] {
  let toPlace = state.unsplitOverflow ?? 0;
  const before = state.overflowBefore?.getTime();
  if (toPlace <= 0 || before == null) {
    return soonestFirst;
  }
  return soonestFirst.map((grant) => {
    if (grant.createdAt == null || grant.createdAt.getTime() > before) {
      return grant;
    }
    const taken = Math.min(toPlace, Math.max(0, grant.creditsLeft));
    toPlace -= taken;
    return { ...grant, creditsLeft: grant.creditsLeft - taken };
  });
}

// The plan pays first, as the balance has always spent it; what it cannot
// cover comes from the grants that expire soonest, each up to what it has
// left. Anything past both stays on the plan, which is where a call that
// overshoots a plan-only account lands today: it never drives a grant below
// zero.
export function splitChargeOnBoughtCredits(
  costCredits: number,
  state: SettlementState
): BoughtCreditSplit {
  const planPays = Math.min(costCredits, Math.max(0, state.planCreditsLeft));
  let owed = costCredits - planPays;
  const byGrant: Record<string, number> = {};
  const soonestFirst = withUnsplitOverflowPlaced(
    [...state.grants].sort(
      (a, b) => a.expiresAt.getTime() - b.expiresAt.getTime() || a.id - b.id
    ),
    state
  );
  let boughtCredits = 0;
  for (const grant of soonestFirst) {
    const take = Math.min(owed, Math.max(0, grant.creditsLeft));
    if (take > 0) {
      const charged = roundCredits(take);
      byGrant[String(grant.id)] = charged;
      boughtCredits += charged;
      owed -= take;
    }
  }
  return { boughtCredits: roundCredits(boughtCredits), byGrant };
}
