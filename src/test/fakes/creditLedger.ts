import type { EventRow } from '../../data_layer/EventsRepository';
import { InMemoryAiCreditGrantsRepository } from '../../data_layer/AiCreditGrantsRepository';
import type { PackRefundStore } from '../../data_layer/createPackRefundStore';
import type { PlanInputs } from '../../lib/claude/aiCredits/allowance';
import type {
  AiCreditBalanceReaders,
  GrantCreditsLeft,
} from '../../lib/claude/aiCredits/balance';
import type { UsageSettlementStore } from '../../lib/claude/aiCredits/settleUsageOnBoughtCredits';

export const LEDGER_USER_ID = 7;
export const DAY_MS = 24 * 60 * 60 * 1000;

export type AccountLock = <T>(
  userId: number,
  run: () => Promise<T>
) => Promise<T>;

export function serialisingLock(): AccountLock {
  const tails = new Map<number, Promise<unknown>>();
  return async <T>(userId: number, run: () => Promise<T>): Promise<T> => {
    const previous = tails.get(userId) ?? Promise.resolve();
    const current = previous.then(run, run);
    tails.set(
      userId,
      current.catch(() => undefined)
    );
    return current;
  };
}

export const noLock: AccountLock = (_userId, run) => run();

// Grants, usage rows and plan inputs held in memory, read the way the
// repositories read Postgres: a stamp counts against the grant it names
// whatever its time, and charged spend leaves out refusals and gift calls.
export class CreditLedger {
  readonly grants = new InMemoryAiCreditGrantsRepository();
  readonly events: EventRow[] = [];
  readonly statementLimits: number[] = [];
  private readonly boughtAt: number[] = [];

  constructor(
    readonly planAt: (at: number) => PlanInputs,
    private readonly delay: () => Promise<void> = async () => undefined
  ) {}

  async buyPack(
    at: number,
    paymentIntentId: string | null,
    credits = 250,
    lifeMs = 90 * DAY_MS
  ): Promise<number> {
    await this.grants.insertPackGrant({
      userId: LEDGER_USER_ID,
      amountCredits: credits,
      expiresAt: new Date(at + lifeMs),
      stripeSessionId: `cs_${this.boughtAt.length + 1}`,
      paymentIntentId,
    });
    this.boughtAt.push(at);
    return this.boughtAt.length;
  }

  grantCredits(grantId: number): number {
    return this.grants.grants[grantId - 1].amountCredits;
  }

  private live(now: number) {
    return this.grants.grants
      .map((grant, index) => ({
        grant,
        id: index + 1,
        boughtAt: this.boughtAt[index],
      }))
      .filter(
        ({ grant, boughtAt }) =>
          boughtAt <= now && now < grant.expiresAt.getTime()
      );
  }

  private stampedAgainst(grantId: number): number {
    return this.events.reduce((sum, row) => {
      const byGrant = row.props.bought_credit_grants as
        | Record<string, number>
        | undefined;
      return sum + (byGrant?.[String(grantId)] ?? 0);
    }, 0);
  }

  private grantsLeft(now: number): GrantCreditsLeft[] {
    return this.live(now)
      .sort(
        (a, b) =>
          a.grant.expiresAt.getTime() - b.grant.expiresAt.getTime() ||
          a.id - b.id
      )
      .map(({ grant, id, boughtAt }) => ({
        id,
        expiresAt: grant.expiresAt,
        createdAt: new Date(boughtAt),
        creditsLeft: grant.amountCredits - this.stampedAgainst(id),
      }));
  }

  private charged(since: number) {
    return this.events.filter(
      (row) =>
        (row.created_at as Date).getTime() >= since &&
        row.props.billable !== false &&
        row.props.gift_id == null
    );
  }

  readers(): AiCreditBalanceReaders {
    const sum = async (_userId: number, now: Date) =>
      this.live(now.getTime()).reduce(
        (total, { grant }) => total + grant.amountCredits,
        0
      );
    const left = async (_userId: number, now: Date) => {
      await this.delay();
      return this.grantsLeft(now.getTime());
    };
    return {
      getPlanInputs: async (_userId, now) => {
        await this.delay();
        return this.planAt(now.getTime());
      },
      sumActiveCredits: sum,
      sumActivePurchasedCredits: sum,
      activeGrantsLeft: left,
      activePurchasedGrantsLeft: left,
      activeGrantWindow: async (_userId, now) => {
        const active = this.live(now.getTime());
        if (active.length === 0) return null;
        return {
          windowStart: new Date(Math.min(...active.map((g) => g.boughtAt))),
          windowEnd: new Date(
            Math.max(...active.map((g) => g.grant.expiresAt.getTime()))
          ),
        };
      },
      userCostSince: async (_userId, since) =>
        this.charged(since.getTime()).reduce(
          (total, row) => total + Number(row.props.cost_usd),
          0
        ),
      userCostSplitSince: async (_userId, since) => {
        await this.delay();
        const rows = this.charged(since.getTime());
        const unsplit = rows.filter(
          (row) =>
            row.props.bought_credits == null &&
            row.props.bought_credits_split_failed == null
        );
        return {
          costUsd: rows.reduce((t, row) => t + Number(row.props.cost_usd), 0),
          boughtCredits: rows.reduce(
            (t, row) => t + Number(row.props.bought_credits ?? 0),
            0
          ),
          unsplitCostUsd: unsplit.reduce(
            (t, row) => t + Number(row.props.cost_usd),
            0
          ),
          lastUnsplitAt:
            unsplit.length === 0
              ? null
              : new Date(
                  Math.max(
                    ...unsplit.map((row) => (row.created_at as Date).getTime())
                  )
                ),
        };
      },
    };
  }

  settlementStore(lock: AccountLock): UsageSettlementStore {
    const readers = this.readers();
    const insert = async (row: EventRow) => {
      this.events.push(row);
    };
    return {
      activeGrantsLeft: readers.activeGrantsLeft,
      insert,
      withAccountLock: (userId, settle) =>
        lock(userId, () => settle({ readers, insert })),
    };
  }

  refundStore(lock: AccountLock): PackRefundStore {
    const readers = this.readers();
    const grants = this.grants;
    const delay = this.delay;
    const lockedGrants = {
      findPackGrantByPaymentIntent:
        grants.findPackGrantByPaymentIntent.bind(grants),
      findPackGrantBySessionId: grants.findPackGrantBySessionId.bind(grants),
      findPackGrantById: async (grantId: number) => {
        await delay();
        return grants.findPackGrantById(grantId);
      },
      hasUnlinkedActivePack: grants.hasUnlinkedActivePack.bind(grants),
      linkPaymentIntent: grants.linkPaymentIntent.bind(grants),
      applyPackRefund: grants.applyPackRefund.bind(grants),
    };
    return {
      grants,
      withAccountLock: (userId, run) =>
        lock(userId, () =>
          run({
            grants: lockedGrants,
            readers,
            limitStatementsTo: async (ms) => {
              this.statementLimits.push(ms);
            },
          })
        ),
    };
  }
}

export function usageRow(costUsd: number, at: number): EventRow {
  return {
    name: 'ai_usage_recorded',
    user_id: LEDGER_USER_ID,
    props: { surface: 'conversion', cost_usd: costUsd },
    created_at: new Date(at),
  };
}

export const NO_PLAN: PlanInputs = {
  passes: [],
  subscriptions: [],
  patreon: false,
  ankifyAccess: false,
};

export function monthlyPlan(anchor: number) {
  return (at: number): PlanInputs => {
    const date = new Date(anchor);
    let n = 0;
    const startOf = (k: number) =>
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + k, 1);
    while (startOf(n + 1) <= at) n += 1;
    return {
      ...NO_PLAN,
      subscriptions: [
        {
          periodStart: new Date(startOf(n)),
          periodEnd: new Date(startOf(n + 1)),
          unitAmount: 799,
        },
      ],
    };
  };
}
