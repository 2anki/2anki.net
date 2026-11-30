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
      state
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
// `bought_credits`, so the window counts all of it) and in full to the grant
// that expires last (`bought_credit_grants`). That charges more than the true
// split, never less: the plan part is at least the plan's true share, the
// grant part at least the packs' true share, and the grant that expires last
// outlives every grant the true split could have charged. A failure only ever
// costs the account credits, never hands them out.
function chargedToPlanAndLastGrant(
  row: EventRow,
  charged: ChargedUsage,
  grants: GrantCreditsLeft[]
): EventRow {
  const last = [...grants].sort(
    (a, b) => b.expiresAt.getTime() - a.expiresAt.getTime() || b.id - a.id
  )[0];
  return {
    ...row,
    props: {
      ...row.props,
      bought_credit_grants: {
        [String(last.id)]: charged.costUsd / CREDIT_UNIT_USD,
      },
      bought_credits_split_failed: true,
    },
  };
}

// Writes an ai_usage_recorded row. A charged call of an account holding
// unexpired grants is split when it settles: the plan pays first, then the
// grants that expire soonest, and the row carries the bought part
// (`bought_credits`) and which grant paid it (`bought_credit_grants`). That is
// what lets a grant stay spent across plan resets and lapses without reading
// any earlier period. Every other row is written as before. A failed split is
// tried once more; a second failure charges the plan and the last grant in
// full (above). When the grants could not be read at all, the error reaches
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
      '[ai-credits] split failed twice; charged the plan and the last grant in full',
      error instanceof Error ? error.name : 'Error'
    );
    await store.insert(chargedToPlanAndLastGrant(row, charged, grants));
  }
}
