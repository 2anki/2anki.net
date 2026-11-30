import type { Knex } from 'knex';
import { refundAwareExpiry } from './RefundedPaymentIntentsRepository';

export interface AiCreditGrantWindow {
  windowStart: Date;
  windowEnd: Date;
}

// The grant sources that are purchases: a 250-credit pack bought on the web
// or in the app.
export const PURCHASED_GRANT_SOURCES = ['pack', 'apple'] as const;

const AI_USAGE_EVENT_NAME = 'ai_usage_recorded';

export interface GrantCreditsLeft {
  id: number;
  expiresAt: Date;
  creditsLeft: number;
  createdAt: Date;
}

export interface IAiCreditGrantsReader {
  sumActiveCredits(userId: number, now: Date): Promise<number>;
  sumActivePurchasedCredits(userId: number, now: Date): Promise<number>;
  activeGrantWindow(
    userId: number,
    now: Date
  ): Promise<AiCreditGrantWindow | null>;
}

export interface AiCreditPackGrant {
  userId: number;
  amountCredits: number;
  expiresAt: Date;
  stripeSessionId: string;
  paymentIntentId: string | null;
}

export interface RefundablePackGrant {
  id: number;
  userId: number;
  amountCredits: number;
  expiresAt: Date;
  refundedCents: number;
  reversed: boolean;
}

export interface PackRefundUpdate {
  grantId: number;
  fromRefundedCents: number;
  toRefundedCents: number;
  amountCredits: number;
  reversedAt: Date | null;
}

export interface IPackRefundGrants {
  findPackGrantByPaymentIntent(
    paymentIntentId: string
  ): Promise<RefundablePackGrant | null>;
  findPackGrantBySessionId(
    stripeSessionId: string
  ): Promise<RefundablePackGrant | null>;
  findPackGrantById(grantId: number): Promise<RefundablePackGrant | null>;
  hasUnlinkedActivePack(userId: number, now: Date): Promise<boolean>;
  linkPaymentIntent(grantId: number, paymentIntentId: string): Promise<void>;
  applyPackRefund(update: PackRefundUpdate): Promise<boolean>;
}

interface RefundablePackGrantRow {
  id: number | string;
  user_id: number | string;
  amount_credits: number | string;
  expires_at: Date | string;
  refunded_cents: number | string;
  reversed_at: Date | string | null;
}

function toRefundablePackGrant(
  row: RefundablePackGrantRow
): RefundablePackGrant {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    amountCredits: Number(row.amount_credits),
    expiresAt: new Date(row.expires_at),
    refundedCents: Number(row.refunded_cents),
    reversed: row.reversed_at != null,
  };
}

const REFUNDABLE_PACK_COLUMNS = [
  'id',
  'user_id',
  'amount_credits',
  'expires_at',
  'refunded_cents',
  'reversed_at',
];

export interface AiCreditAppleGrant {
  userId: number;
  amountCredits: number;
  expiresAt: Date;
  appleTransactionId: string;
}

export interface IAiCreditGrantsWriter {
  insertPackGrant(grant: AiCreditPackGrant): Promise<boolean>;
  insertAppleGrant(grant: AiCreditAppleGrant): Promise<boolean>;
}

// The unique dedupe column is named for the Stripe session that created the
// table. An Apple consumable dedupes on its transaction id in the same column,
// prefixed so the two id spaces can never collide.
export function appleGrantDedupeKey(appleTransactionId: string): string {
  return `apple:${appleTransactionId}`;
}

export class AiCreditGrantsRepository
  implements IAiCreditGrantsReader, IAiCreditGrantsWriter, IPackRefundGrants
{
  private readonly table = 'ai_credit_grants';

  constructor(private readonly database: Knex) {}

  buildSumActiveCreditsQuery(userId: number, now: Date): Knex.QueryBuilder {
    return this.database(this.table)
      .where('user_id', userId)
      .where('expires_at', '>', now)
      .sum({ credits: 'amount_credits' });
  }

  async sumActiveCredits(userId: number, now: Date): Promise<number> {
    const row = (await this.buildSumActiveCreditsQuery(userId, now).first()) as
      | { credits: number | string | null }
      | undefined;
    return Number(row?.credits ?? 0);
  }

  buildSumActivePurchasedCreditsQuery(
    userId: number,
    now: Date
  ): Knex.QueryBuilder {
    return this.buildSumActiveCreditsQuery(userId, now).whereIn('source', [
      ...PURCHASED_GRANT_SOURCES,
    ]);
  }

  async sumActivePurchasedCredits(userId: number, now: Date): Promise<number> {
    const row = (await this.buildSumActivePurchasedCreditsQuery(
      userId,
      now
    ).first()) as { credits: number | string | null } | undefined;
    return Number(row?.credits ?? 0);
  }

  // Each unexpired grant with its credits less what usage events charged to
  // it (`bought_credit_grants` on ai_usage_recorded), soonest to expire first.
  // A stamp counts against the grant it names whatever the row's timestamp: a
  // row keeps the time its call was recorded, which can be before the grant
  // was bought (a pack bought while the call ran) or skewed from the
  // database clock.
  buildActiveGrantsLeftQuery(
    userId: number,
    now: Date,
    sources: readonly string[] | null
  ): Knex.QueryBuilder {
    const query = this.database({ g: this.table })
      .select(
        'g.id',
        'g.expires_at',
        'g.created_at',
        this.database.raw(
          `g.amount_credits - coalesce((select sum((e.props->'bought_credit_grants'->>(g.id::text))::numeric) from events e where e.name = ? and e.user_id = g.user_id and e.props->'bought_credit_grants'->>(g.id::text) is not null), 0) as credits_left`,
          [AI_USAGE_EVENT_NAME]
        )
      )
      .where('g.user_id', userId)
      .where('g.expires_at', '>', now)
      .orderBy([
        { column: 'g.expires_at', order: 'asc' },
        { column: 'g.id', order: 'asc' },
      ]);
    return sources == null ? query : query.whereIn('g.source', [...sources]);
  }

  private async readGrantsLeft(
    query: Knex.QueryBuilder
  ): Promise<GrantCreditsLeft[]> {
    const rows = (await query) as {
      id: number | string;
      expires_at: Date | string;
      created_at: Date | string;
      credits_left: number | string;
    }[];
    return rows.map((row) => ({
      id: Number(row.id),
      expiresAt: new Date(row.expires_at),
      createdAt: new Date(row.created_at),
      creditsLeft: Number(row.credits_left),
    }));
  }

  activeGrantsLeft(userId: number, now: Date): Promise<GrantCreditsLeft[]> {
    return this.readGrantsLeft(
      this.buildActiveGrantsLeftQuery(userId, now, null)
    );
  }

  activePurchasedGrantsLeft(
    userId: number,
    now: Date
  ): Promise<GrantCreditsLeft[]> {
    return this.readGrantsLeft(
      this.buildActiveGrantsLeftQuery(userId, now, PURCHASED_GRANT_SOURCES)
    );
  }

  buildActiveGrantWindowQuery(userId: number, now: Date): Knex.QueryBuilder {
    return this.database(this.table)
      .where('user_id', userId)
      .where('expires_at', '>', now)
      .min({ window_start: 'created_at' })
      .max({ window_end: 'expires_at' });
  }

  async activeGrantWindow(
    userId: number,
    now: Date
  ): Promise<AiCreditGrantWindow | null> {
    const row = (await this.buildActiveGrantWindowQuery(
      userId,
      now
    ).first()) as
      | { window_start: Date | string | null; window_end: Date | string | null }
      | undefined;
    if (row?.window_start == null || row.window_end == null) {
      return null;
    }
    return {
      windowStart: new Date(row.window_start),
      windowEnd: new Date(row.window_end),
    };
  }

  // A refund Stripe delivered before checkout.session.completed is recorded
  // in refunded_payment_intents first, so the grant lands already expired.
  buildInsertPackGrantQuery(grant: AiCreditPackGrant): Knex.QueryBuilder {
    return this.database(this.table)
      .insert({
        user_id: grant.userId,
        source: 'pack',
        amount_credits: grant.amountCredits,
        expires_at:
          grant.paymentIntentId == null
            ? grant.expiresAt
            : refundAwareExpiry(
                this.database,
                grant.paymentIntentId,
                grant.expiresAt
              ),
        stripe_session_id: grant.stripeSessionId,
        payment_intent_id: grant.paymentIntentId,
      })
      .onConflict('stripe_session_id')
      .ignore()
      .returning('id');
  }

  async insertPackGrant(grant: AiCreditPackGrant): Promise<boolean> {
    const inserted = (await this.buildInsertPackGrantQuery(grant)) as unknown[];
    return inserted.length > 0;
  }

  buildFindPackGrantByPaymentIntentQuery(
    paymentIntentId: string
  ): Knex.QueryBuilder {
    return this.database(this.table)
      .select(REFUNDABLE_PACK_COLUMNS)
      .where('source', 'pack')
      .where('payment_intent_id', paymentIntentId)
      .orderBy('id')
      .first();
  }

  async findPackGrantByPaymentIntent(
    paymentIntentId: string
  ): Promise<RefundablePackGrant | null> {
    const row = (await this.buildFindPackGrantByPaymentIntentQuery(
      paymentIntentId
    )) as RefundablePackGrantRow | undefined;
    return row == null ? null : toRefundablePackGrant(row);
  }

  buildFindPackGrantBySessionIdQuery(
    stripeSessionId: string
  ): Knex.QueryBuilder {
    return this.database(this.table)
      .select(REFUNDABLE_PACK_COLUMNS)
      .where('source', 'pack')
      .where('stripe_session_id', stripeSessionId)
      .first();
  }

  async findPackGrantBySessionId(
    stripeSessionId: string
  ): Promise<RefundablePackGrant | null> {
    const row = (await this.buildFindPackGrantBySessionIdQuery(
      stripeSessionId
    )) as RefundablePackGrantRow | undefined;
    return row == null ? null : toRefundablePackGrant(row);
  }

  buildLinkPaymentIntentQuery(
    grantId: number,
    paymentIntentId: string
  ): Knex.QueryBuilder {
    return this.database(this.table)
      .where('id', grantId)
      .whereNull('payment_intent_id')
      .update({ payment_intent_id: paymentIntentId });
  }

  async linkPaymentIntent(
    grantId: number,
    paymentIntentId: string
  ): Promise<void> {
    await this.buildLinkPaymentIntentQuery(grantId, paymentIntentId);
  }

  // A pack granted before packs stored their payment intent, still running:
  // the only kind a refund with no linked pack could be for.
  buildUnlinkedActivePackQuery(userId: number, now: Date): Knex.QueryBuilder {
    return this.database(this.table)
      .select('id')
      .where('user_id', userId)
      .where('source', 'pack')
      .whereNull('payment_intent_id')
      .where('expires_at', '>', now)
      .first();
  }

  async hasUnlinkedActivePack(userId: number, now: Date): Promise<boolean> {
    return (await this.buildUnlinkedActivePackQuery(userId, now)) != null;
  }

  buildFindPackGrantByIdQuery(grantId: number): Knex.QueryBuilder {
    return this.database(this.table)
      .select(REFUNDABLE_PACK_COLUMNS)
      .where('source', 'pack')
      .where('id', grantId)
      .first();
  }

  async findPackGrantById(
    grantId: number
  ): Promise<RefundablePackGrant | null> {
    const row = (await this.buildFindPackGrantByIdQuery(grantId)) as
      | RefundablePackGrantRow
      | undefined;
    return row == null ? null : toRefundablePackGrant(row);
  }

  // Matches only while the pack still carries the refund state the caller
  // read, so two deliveries of one event cannot both apply it.
  buildApplyPackRefundQuery(update: PackRefundUpdate): Knex.QueryBuilder {
    return this.database(this.table)
      .where('id', update.grantId)
      .where('source', 'pack')
      .where('refunded_cents', update.fromRefundedCents)
      .whereNull('reversed_at')
      .update({
        amount_credits: update.amountCredits,
        refunded_cents: update.toRefundedCents,
        reversed_at: update.reversedAt,
      });
  }

  async applyPackRefund(update: PackRefundUpdate): Promise<boolean> {
    const updated = (await this.buildApplyPackRefundQuery(update)) as number;
    return updated > 0;
  }

  buildInsertAppleGrantQuery(grant: AiCreditAppleGrant): Knex.QueryBuilder {
    return this.database(this.table)
      .insert({
        user_id: grant.userId,
        source: 'apple',
        amount_credits: grant.amountCredits,
        expires_at: grant.expiresAt,
        stripe_session_id: appleGrantDedupeKey(grant.appleTransactionId),
      })
      .onConflict('stripe_session_id')
      .ignore()
      .returning('id');
  }

  async insertAppleGrant(grant: AiCreditAppleGrant): Promise<boolean> {
    const inserted = (await this.buildInsertAppleGrantQuery(
      grant
    )) as unknown[];
    return inserted.length > 0;
  }
}

export interface InMemoryAiCreditGrant {
  userId: number;
  source: 'pack' | 'apple';
  amountCredits: number;
  expiresAt: Date;
  dedupeKey: string;
  paymentIntentId?: string | null;
  refundedCents?: number;
  reversedAt?: Date | null;
}

export class InMemoryAiCreditGrantsRepository
  implements IAiCreditGrantsWriter, IPackRefundGrants
{
  readonly grants: InMemoryAiCreditGrant[] = [];

  async insertPackGrant(grant: AiCreditPackGrant): Promise<boolean> {
    return this.insert({
      userId: grant.userId,
      source: 'pack',
      amountCredits: grant.amountCredits,
      expiresAt: grant.expiresAt,
      dedupeKey: grant.stripeSessionId,
      paymentIntentId: grant.paymentIntentId,
      refundedCents: 0,
      reversedAt: null,
    });
  }

  async findPackGrantByPaymentIntent(
    paymentIntentId: string
  ): Promise<RefundablePackGrant | null> {
    return this.findPack((g) => g.paymentIntentId === paymentIntentId);
  }

  async findPackGrantBySessionId(
    stripeSessionId: string
  ): Promise<RefundablePackGrant | null> {
    return this.findPack((g) => g.dedupeKey === stripeSessionId);
  }

  async linkPaymentIntent(
    grantId: number,
    paymentIntentId: string
  ): Promise<void> {
    const grant = this.grants[grantId - 1];
    if (grant != null && grant.paymentIntentId == null) {
      grant.paymentIntentId = paymentIntentId;
    }
  }

  async findPackGrantById(
    grantId: number
  ): Promise<RefundablePackGrant | null> {
    return this.findPack((_grant, index) => index + 1 === grantId);
  }

  async hasUnlinkedActivePack(userId: number, now: Date): Promise<boolean> {
    return this.grants.some(
      (grant) =>
        grant.userId === userId &&
        grant.source === 'pack' &&
        grant.paymentIntentId == null &&
        grant.expiresAt.getTime() > now.getTime()
    );
  }

  async applyPackRefund(update: PackRefundUpdate): Promise<boolean> {
    const grant = this.grants[update.grantId - 1];
    if (
      grant == null ||
      grant.source !== 'pack' ||
      (grant.refundedCents ?? 0) !== update.fromRefundedCents ||
      grant.reversedAt != null
    ) {
      return false;
    }
    grant.amountCredits = update.amountCredits;
    grant.refundedCents = update.toRefundedCents;
    grant.reversedAt = update.reversedAt;
    return true;
  }

  private findPack(
    matches: (grant: InMemoryAiCreditGrant, index: number) => boolean
  ): RefundablePackGrant | null {
    const index = this.grants.findIndex(
      (grant, at) => grant.source === 'pack' && matches(grant, at)
    );
    if (index < 0) {
      return null;
    }
    const grant = this.grants[index];
    return {
      id: index + 1,
      userId: grant.userId,
      amountCredits: grant.amountCredits,
      expiresAt: grant.expiresAt,
      refundedCents: grant.refundedCents ?? 0,
      reversed: grant.reversedAt != null,
    };
  }

  async insertAppleGrant(grant: AiCreditAppleGrant): Promise<boolean> {
    return this.insert({
      userId: grant.userId,
      source: 'apple',
      amountCredits: grant.amountCredits,
      expiresAt: grant.expiresAt,
      dedupeKey: appleGrantDedupeKey(grant.appleTransactionId),
    });
  }

  private insert(grant: InMemoryAiCreditGrant): boolean {
    if (this.grants.some((g) => g.dedupeKey === grant.dedupeKey)) {
      return false;
    }
    this.grants.push(grant);
    return true;
  }
}

export default AiCreditGrantsRepository;
