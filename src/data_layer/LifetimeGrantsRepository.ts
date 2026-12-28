import type { Knex } from 'knex';
import { REFUNDED_PAYMENT_INTENTS_TABLE } from './RefundedPaymentIntentsRepository';

export const LIFETIME_GRANTS_TABLE = 'lifetime_grants';

export interface LifetimeGrant {
  id: number;
  userId: number;
  heldBefore: boolean;
  reversed: boolean;
}

interface LifetimeGrantRow {
  id: number | string;
  user_id: number | string;
  held_before: boolean | number;
  reversed_at: Date | string | null;
}

const toGrant = (row: LifetimeGrantRow): LifetimeGrant => ({
  id: Number(row.id),
  userId: Number(row.user_id),
  heldBefore: Boolean(row.held_before),
  reversed: row.reversed_at != null,
});

export type LifetimeReversal =
  | 'ended'
  | 'already_ended'
  | 'held_before_purchase'
  | 'other_lifetime_payment';

type Queryable = Knex | Knex.Transaction;

export class LifetimeGrantsRepository {
  constructor(private readonly database: Knex) {}

  lockAccountsByEmailQuery(queryable: Queryable, email: string) {
    return queryable('users')
      .whereRaw('TRIM(LOWER(email)) = ?', [email.toLowerCase().trim()])
      .orderBy('id')
      .forUpdate()
      .select('id', 'patreon');
  }

  lockAccountQuery(queryable: Queryable, userId: number) {
    return queryable('users').where('id', userId).forUpdate().first('id');
  }

  /**
   * Sets users.patreon for every account with this email and records, per
   * account, whether it already had lifetime. The source is a Stripe payment
   * intent, or checkout_session:<id> for a checkout that took none. Refused in
   * the UPDATE itself once the payment intent is in refunded_payment_intents,
   * so a checkout Stripe delivers after its refund unlocks nothing. A
   * redelivery keeps the first row, so held_before always describes the
   * account before the payment. The account rows stay locked until commit,
   * so a refund ending another source waits and then sees this grant.
   */
  grantForPayment(email: string, sourceId: string): Promise<number> {
    return this.database.transaction(async (trx) => {
      const accounts: { id: number | string; patreon: boolean | number }[] =
        await this.lockAccountsByEmailQuery(trx, email);
      if (accounts.length === 0) {
        return 0;
      }
      const updated = await trx('users')
        .whereIn(
          'id',
          accounts.map((account) => account.id)
        )
        .whereNotExists((refunded) => {
          refunded
            .select(1)
            .from(REFUNDED_PAYMENT_INTENTS_TABLE)
            .where('payment_intent_id', sourceId);
        })
        .update({ patreon: true });
      if (updated === 0) {
        return 0;
      }
      await trx(LIFETIME_GRANTS_TABLE)
        .insert(
          accounts.map((account) => ({
            user_id: account.id,
            payment_intent_id: sourceId,
            held_before: Boolean(account.patreon),
          }))
        )
        .onConflict(['payment_intent_id', 'user_id'])
        .ignore();
      return updated;
    });
  }

  async findByPaymentIntentId(
    paymentIntentId: string
  ): Promise<LifetimeGrant[]> {
    const rows: LifetimeGrantRow[] = await this.database(LIFETIME_GRANTS_TABLE)
      .where('payment_intent_id', paymentIntentId)
      .select('id', 'user_id', 'held_before', 'reversed_at');
    return rows.map(toGrant);
  }

  /**
   * Any unreversed grant from another source counts: another Stripe payment
   * (refunded or not, since its own reversal may have gone to review), a
   * checkout that took no payment intent, or a manual:<date> row for a hand
   * grant.
   */
  otherActiveGrantQuery(
    queryable: Queryable,
    userId: number,
    paymentIntentId: string
  ) {
    return queryable(LIFETIME_GRANTS_TABLE)
      .where('user_id', userId)
      .whereNot('payment_intent_id', paymentIntentId)
      .whereNull('reversed_at')
      .first('id');
  }

  async hasOtherActiveGrant(
    userId: number,
    paymentIntentId: string
  ): Promise<boolean> {
    const row = await this.otherActiveGrantQuery(
      this.database,
      userId,
      paymentIntentId
    );
    return row != null;
  }

  /**
   * Ends the account's lifetime and marks the grant reversed in one
   * transaction, after locking the account and checking again that this
   * grant is its only source, so a grant committed since the caller checked
   * keeps access. A grant already reversed changes nothing, so a redelivered
   * refund cannot take back access that was restored by hand after review.
   */
  reverse(grant: LifetimeGrant, reversedAt: Date): Promise<LifetimeReversal> {
    return this.database.transaction(async (trx) => {
      await this.lockAccountQuery(trx, grant.userId);
      const stored:
        | (Pick<LifetimeGrantRow, 'held_before' | 'reversed_at'> & {
            payment_intent_id: string;
          })
        | undefined = await trx(LIFETIME_GRANTS_TABLE)
        .where('id', grant.id)
        .first('held_before', 'reversed_at', 'payment_intent_id');
      if (stored == null || stored.reversed_at != null) {
        return 'already_ended';
      }
      if (Boolean(stored.held_before)) {
        return 'held_before_purchase';
      }
      const other = await this.otherActiveGrantQuery(
        trx,
        grant.userId,
        stored.payment_intent_id
      );
      if (other != null) {
        return 'other_lifetime_payment';
      }
      await trx(LIFETIME_GRANTS_TABLE)
        .where('id', grant.id)
        .whereNull('reversed_at')
        .update({ reversed_at: reversedAt });
      await trx('users')
        .where('id', grant.userId)
        .where('patreon', true)
        .update({ patreon: false });
      return 'ended';
    });
  }
}

export default LifetimeGrantsRepository;
