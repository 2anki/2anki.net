import type { Knex } from 'knex';
import type StripeTypes from 'stripe';
import {
  AiCreditGrantsRepository,
  type IPackRefundGrants,
  type RefundablePackGrant,
} from '../../data_layer/AiCreditGrantsRepository';
import { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';
import type { EventsSink } from '../../services/events/EventsSink';
import {
  packCreditsLeftNow,
  unspentCreditsOfGrant,
} from '../../lib/claude/aiCredits/packCreditsLeft';

export type PackReversalReason = 'refund' | 'dispute';

// A charge Stripe reversed: refunded (cumulative amount, as Stripe reports
// it) or lost to a dispute, which takes the whole payment back.
export interface ReversedCharge {
  paymentIntentId: string | null;
  reason: PackReversalReason;
  full: boolean;
  amountCents: number;
  reversedCents: number;
}

export type RemoveRefundedPackCreditsOutcome =
  | { status: 'no_payment_intent' }
  | { status: 'not_a_pack' }
  | { status: 'already_applied' }
  | { status: 'removed'; creditsRemoved: number; full: boolean };

export type PackCreditsLeftReader = (
  userId: number,
  now: Date
) => Promise<number>;

/**
 * Takes back the unspent credits of a pack whose payment was refunded or lost
 * to a dispute. Only reached from the Stripe webhook after signature
 * verification. Credits already spent stay spent, so the balance never goes
 * negative. A full refund or a lost dispute removes every unspent credit of
 * that pack; a partial refund removes the same share of them, rounded down.
 * The pack keeps the cumulative refunded amount it has applied (and marks a
 * full reversal), and the update only matches that stored state, so a
 * redelivered event changes nothing.
 *
 * A pack bought before packs carried their payment intent is found through
 * the Checkout Session Stripe created it with, and linked on the way. A
 * charge that paid for anything else is left alone.
 */
export class RemoveRefundedPackCreditsUseCase {
  constructor(
    private readonly grants: IPackRefundGrants,
    private readonly stripe: Pick<StripeTypes, 'checkout'>,
    private readonly packCreditsLeft: PackCreditsLeftReader,
    private readonly eventsSink?: Pick<EventsSink, 'record'>
  ) {}

  async execute(
    charge: ReversedCharge,
    now: Date = new Date()
  ): Promise<RemoveRefundedPackCreditsOutcome> {
    const paymentIntentId = charge.paymentIntentId;
    if (paymentIntentId == null || paymentIntentId === '') {
      return { status: 'no_payment_intent' };
    }
    const grant = await this.findPack(paymentIntentId);
    if (grant == null) {
      return { status: 'not_a_pack' };
    }
    if (grant.reversed) {
      return { status: 'already_applied' };
    }
    const toRefundedCents = charge.full
      ? Math.max(charge.reversedCents, charge.amountCents, grant.refundedCents)
      : charge.reversedCents;
    const stillPaidCents = charge.amountCents - grant.refundedCents;
    if (
      !charge.full &&
      (toRefundedCents <= grant.refundedCents || stillPaidCents <= 0)
    ) {
      return { status: 'already_applied' };
    }
    const share = charge.full
      ? 1
      : Math.min(1, (toRefundedCents - grant.refundedCents) / stillPaidCents);

    const [packCreditsLeft, activeGrants] = await Promise.all([
      this.packCreditsLeft(grant.userId, now),
      this.grants.listActivePurchasedGrants(grant.userId, now),
    ]);
    const unspent = unspentCreditsOfGrant(
      grant.id,
      activeGrants,
      packCreditsLeft
    );
    const creditsRemoved = Math.floor(unspent * share);
    const applied = await this.grants.applyPackRefund({
      grantId: grant.id,
      fromRefundedCents: grant.refundedCents,
      toRefundedCents,
      amountCredits: grant.amountCredits - creditsRemoved,
      reversedAt: charge.full ? now : null,
    });
    if (!applied) {
      return { status: 'already_applied' };
    }
    this.eventsSink?.record({
      name: 'credits_refunded',
      user_id: grant.userId,
      props: {
        reason: charge.reason,
        full: charge.full,
        credits_removed: creditsRemoved,
      },
      created_at: now,
    });
    return { status: 'removed', creditsRemoved, full: charge.full };
  }

  private async findPack(
    paymentIntentId: string
  ): Promise<RefundablePackGrant | null> {
    const linked =
      await this.grants.findPackGrantByPaymentIntent(paymentIntentId);
    if (linked != null) {
      return linked;
    }
    const sessions = await this.stripe.checkout.sessions.list({
      payment_intent: paymentIntentId,
      limit: 1,
    });
    const session = sessions.data[0];
    if (session == null || session.metadata?.credit_pack !== '1') {
      return null;
    }
    const grant = await this.grants.findPackGrantBySessionId(session.id);
    if (grant != null) {
      await this.grants.linkPaymentIntent(grant.id, paymentIntentId);
    }
    return grant;
  }
}

export function createRemoveRefundedPackCreditsUseCase(
  database: Knex,
  stripe: Pick<StripeTypes, 'checkout'>,
  eventsSink: Pick<EventsSink, 'record'>
): RemoveRefundedPackCreditsUseCase {
  const readers = createAiCreditReaders(database);
  return new RemoveRefundedPackCreditsUseCase(
    new AiCreditGrantsRepository(database),
    stripe,
    (userId, now) => packCreditsLeftNow(userId, now, readers),
    eventsSink
  );
}
