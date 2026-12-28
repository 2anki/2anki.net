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

const byEmail = (query: Knex.QueryBuilder, email: string) =>
  query.whereRaw('TRIM(LOWER(email)) = ?', [email.toLowerCase().trim()]);

export class LifetimeGrantsRepository {
  constructor(private readonly database: Knex) {}

  /**
   * Sets users.patreon for every account with this email and records, per
   * account, whether it already had lifetime. Refused in the UPDATE itself
   * once the payment intent is in refunded_payment_intents, so a checkout
   * Stripe delivers after its refund unlocks nothing. A redelivery keeps the
   * first row, so held_before always describes the account before the payment.
   */
  grantForPayment(email: string, paymentIntentId: string): Promise<number> {
    return this.database.transaction(async (trx) => {
      const accounts: { id: number | string; patreon: boolean | number }[] =
        await byEmail(trx('users'), email).select('id', 'patreon');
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
            .where('payment_intent_id', paymentIntentId);
        })
        .update({ patreon: true });
      if (updated === 0) {
        return 0;
      }
      await trx(LIFETIME_GRANTS_TABLE)
        .insert(
          accounts.map((account) => ({
            user_id: account.id,
            payment_intent_id: paymentIntentId,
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

  otherActiveGrantQuery(userId: number, paymentIntentId: string) {
    return this.database(LIFETIME_GRANTS_TABLE)
      .where('user_id', userId)
      .whereNot('payment_intent_id', paymentIntentId)
      .whereNull('reversed_at')
      .whereNotExists((refunded) => {
        refunded
          .select(1)
          .from(REFUNDED_PAYMENT_INTENTS_TABLE)
          .whereRaw('?? = ??', [
            `${REFUNDED_PAYMENT_INTENTS_TABLE}.payment_intent_id`,
            `${LIFETIME_GRANTS_TABLE}.payment_intent_id`,
          ]);
      })
      .first('id');
  }

  async hasOtherActiveGrant(
    userId: number,
    paymentIntentId: string
  ): Promise<boolean> {
    const row = await this.otherActiveGrantQuery(userId, paymentIntentId);
    return row != null;
  }

  /**
   * Marks the grant reversed and ends the account's lifetime in one
   * transaction. A grant already reversed changes nothing, so a redelivered
   * refund cannot take back access that was restored by hand after review.
   */
  reverse(grant: LifetimeGrant, reversedAt: Date): Promise<boolean> {
    return this.database.transaction(async (trx) => {
      const marked = await trx(LIFETIME_GRANTS_TABLE)
        .where('id', grant.id)
        .whereNull('reversed_at')
        .update({ reversed_at: reversedAt });
      if (marked === 0) {
        return false;
      }
      await trx('users')
        .where('id', grant.userId)
        .where('patreon', true)
        .update({ patreon: false });
      return true;
    });
  }
}

export default LifetimeGrantsRepository;
