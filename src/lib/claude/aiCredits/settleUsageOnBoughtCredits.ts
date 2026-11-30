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

// Writes an ai_usage_recorded row. A charged call of an account holding
// unexpired grants is split when it settles: the plan pays first, then the
// grants that expire soonest, and the row carries the bought part
// (`bought_credits`) and which grant paid it (`bought_credit_grants`). That is
// what lets a grant stay spent across plan resets and lapses without reading
// any earlier period. Every other row is written as before. A failure while
// splitting writes the row without a split, which the balance reads exactly
// as it did before splits existed.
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
  try {
    const grants = await store.activeGrantsLeft(charged.userId, clock());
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
  } catch (error) {
    console.error(
      '[ai-credits] could not split a charge onto bought credits',
      error instanceof Error ? error.name : 'Error'
    );
    await store.insert(row);
  }
}
