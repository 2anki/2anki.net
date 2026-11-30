import { resolveAllowance } from '../../lib/claude/aiCredits/allowance';
import {
  AiCreditBalanceReaders,
  CREDIT_UNIT_USD,
  GrantCreditsLeft,
} from '../../lib/claude/aiCredits/balance';

export type SettlementReaders = Pick<
  AiCreditBalanceReaders,
  'getPlanInputs' | 'activeGrantsLeft' | 'userCostSplitSince'
>;

export interface SettlementState {
  planCreditsLeft: number;
  grants: GrantCreditsLeft[];
}

// How a charged call's credits were paid: the part bought credits paid, and
// which grant paid how much of it. The rest was the plan's.
export interface BoughtCreditSplit {
  boughtCredits: number;
  byGrant: Record<string, number>;
}

const NO_SPLIT_SPEND = { costUsd: 0, boughtCredits: 0 };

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
  return {
    planCreditsLeft:
      allowance == null ? 0 : allowance.credits - planSpentCredits,
    grants,
  };
}

function roundCredits(credits: number): number {
  return Math.round(credits * 1e6) / 1e6;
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
  const soonestFirst = [...state.grants].sort(
    (a, b) => a.expiresAt.getTime() - b.expiresAt.getTime() || a.id - b.id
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
