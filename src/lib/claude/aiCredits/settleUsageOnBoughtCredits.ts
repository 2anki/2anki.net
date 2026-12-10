import type { EventRow } from '../../../data_layer/EventsRepository';
import { CREDIT_UNIT_USD, GrantCreditsLeft } from './balance';
import {
  SettlementReaders,
  readSettlementState,
  splitChargeOnBoughtCredits,
} from './boughtCreditSplit';

export const AI_USAGE_EVENT_NAME = 'ai_usage_recorded';

export interface AccountSettlement {
  readers: SettlementReaders;
  insert(row: EventRow): Promise<void>;
}

// Where usage rows are written. `withAccountLock` runs its callback with the
// account's settlements serialised (across processes in production: a
// Postgres advisory lock held until the row is committed), so two calls
// settling at once cannot both claim the same plan credits.
export interface UsageSettlementStore {
  activeGrantsLeft(userId: number, now: Date): Promise<GrantCreditsLeft[]>;
  insert(row: EventRow): Promise<void>;
  withAccountLock(
    userId: number,
    settle: (account: AccountSettlement) => Promise<void>
  ): Promise<void>;
}

function chargedUsageOf(
  row: EventRow
): { userId: number; costUsd: number } | null {
  if (row.name !== AI_USAGE_EVENT_NAME || row.user_id == null) {
    return null;
  }
  const props = row.props;
  const costUsd = Number(props.cost_usd);
  if (
    props.billable === false ||
    props.gift_id != null ||
    !Number.isFinite(costUsd) ||
    costUsd <= 0
  ) {
    return null;
  }
  return { userId: row.user_id, costUsd };
}

interface ChargedUsage {
  userId: number;
  costUsd: number;
}

// A call admitted on bought credits is the pack's to pay even when the
// account also has a plan allowance (a gifted comp on a throwaway address
// gets no free calls), so the plan is passed over for it.
function admittedOnBoughtCredits(row: EventRow): boolean {
  return row.props.paid_with === 'bought_credits';
}

async function settleSplit(
  row: EventRow,
  charged: ChargedUsage,
  grants: GrantCreditsLeft[],
  store: UsageSettlementStore,
  clock: () => Date
): Promise<void> {
  if (grants.length === 0) {
    await store.insert(row);
    return;
  }
  await store.withAccountLock(charged.userId, async (account) => {
    const settledAt = clock();
    const state = await readSettlementState(
      charged.userId,
      settledAt,
      account.readers
    );
    const split = splitChargeOnBoughtCredits(
      charged.costUsd / CREDIT_UNIT_USD,
      admittedOnBoughtCredits(row) ? { ...state, planCreditsLeft: 0 } : state
    );
    await account.insert({
      ...row,
      created_at: settledAt,
      props: {
        ...row.props,
        bought_credits: split.boughtCredits,
        ...(split.boughtCredits > 0
          ? { bought_credit_grants: split.byGrant }
          : {}),
      },
    });
  });
}

// When a split fails twice, the row is charged in full to the plan (no
// `bought_credits`, so the window counts all of it) and, from the last grants
// read successfully (the unlocked read before the lock), a pack share of
// min(cost, credits those grants had left), placed on the grants that expire
// last first. That charges one extra share at most, and never less than the
// true split: the plan part covers the plan's true share, and the pack share
// is at least the true one, because it treats the plan as spent and an
// unlocked read can only overstate what grants have left (concurrent
// settlements spend them), sitting on grants that live at least as long as
// the ones the true split would have charged. A share counted plan-first
// from the same read would undercount whenever a concurrent settlement had
// spent plan credits after the read.
function chargedToPlanWithPackShare(
  row: EventRow,
  charged: ChargedUsage,
  grants: GrantCreditsLeft[]
): EventRow {
  let owed = charged.costUsd / CREDIT_UNIT_USD;
  const byGrant: Record<string, number> = {};
  const lastFirst = [...grants].sort(
    (a, b) => b.expiresAt.getTime() - a.expiresAt.getTime() || b.id - a.id
  );
  for (const grant of lastFirst) {
    const take = Math.min(owed, Math.max(0, grant.creditsLeft));
    if (take > 0) {
      byGrant[String(grant.id)] = take;
      owed -= take;
    }
  }
  return {
    ...row,
    props: {
      ...row.props,
      ...(Object.keys(byGrant).length > 0
        ? { bought_credit_grants: byGrant }
        : {}),
      bought_credits_split_failed: true,
    },
  };
}

// Writes an ai_usage_recorded row. A charged call of an account holding
// unexpired grants is split when it settles: the plan pays first, then the
// grants that expire soonest, and the row carries the bought part
// (`bought_credits`) and which grant paid it (`bought_credit_grants`). That is
// what lets a grant stay spent across plan resets and lapses without reading
// any earlier period. Every other row is written as before. A failed split
// (including a lock or statement timeout) is tried once more; a second
// failure charges the plan in full plus a pack share (above). When the grants could not be read at all, the error reaches
// the events sink, whose own retry and drop are what main does for any usage
// row the database refuses.
export async function writeAiUsageRow(
  row: EventRow,
  store: UsageSettlementStore,
  clock: () => Date = () => new Date()
): Promise<void> {
  const charged = chargedUsageOf(row);
  if (charged == null) {
    await store.insert(row);
    return;
  }
  const lastRead: { grants: GrantCreditsLeft[] | null } = { grants: null };
  const attempt = async () => {
    const grants = await store.activeGrantsLeft(charged.userId, clock());
    lastRead.grants = grants;
    await settleSplit(row, charged, grants, store, clock);
  };
  try {
    await attempt();
    return;
  } catch {
    console.error('[ai-credits] split failed; trying once more');
  }
  try {
    await attempt();
  } catch (error) {
    const grants = lastRead.grants;
    if (grants == null || grants.length === 0) {
      throw error;
    }
    console.error(
      '[ai-credits] split failed twice; charged the plan in full and a pack share',
      error instanceof Error ? error.name : 'Error'
    );
    await store.insert(chargedToPlanWithPackShare(row, charged, grants));
  }
}
