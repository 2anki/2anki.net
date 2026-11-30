import type { Knex } from 'knex';
import type StripeTypes from 'stripe';
import type { RefundablePackGrant } from '../../data_layer/AiCreditGrantsRepository';
import {
  createPackRefundStore,
  type PackRefundScope,
  type PackRefundStore,
} from '../../data_layer/createPackRefundStore';
import type { EventsSink } from '../../services/events/EventsSink';
import {
  computeAiCreditBalance,
  purchasedCreditsOnly,
} from '../../lib/claude/aiCredits/balance';
import { withStripeRetry } from '../../lib/storage/jobs/helpers/withStripeRetry';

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

// One Stripe read per legacy pack, bounded: 4 s per request with no network
// retry, and one more try after a rate limit, so the webhook answers well
// inside Stripe's delivery timeout. A failure throws, the webhook answers 500
// and Stripe delivers the event again later; nothing is removed meanwhile.
export const SESSION_LOOKUP_TIMEOUT_MS = 4000;

export async function findCheckoutSessionForPayment(
  stripe: Pick<StripeTypes, 'checkout'>,
  paymentIntentId: string
): Promise<StripeTypes.Checkout.Session | null> {
  const sessions = await withStripeRetry(
    () =>
      stripe.checkout.sessions.list(
        { payment_intent: paymentIntentId, limit: 1 },
        { timeout: SESSION_LOOKUP_TIMEOUT_MS, maxNetworkRetries: 0 }
      ),
    'checkout.sessions.list',
    { maxAttempts: 2, baseDelayMs: 250 }
  );
  return sessions.data[0] ?? null;
}

function sessionPaymentIntentId(
  session: StripeTypes.Checkout.Session
): string | null {
  const intent = session.payment_intent;
  if (typeof intent === 'string') return intent;
  return intent?.id ?? null;
}

/**
 * Takes back the unspent credits of a pack whose payment was refunded or lost
 * to a dispute. Only reached from the Stripe webhook after signature
 * verification. A full refund or a lost dispute removes every unspent credit
 * of that pack; a partial refund removes the same share of them, rounded
 * down. The removal lowers the grant's credits, which every ledger read
 * already starts from, so nothing reads it as a special case.
 *
 * Unspent means: what the ledger has left on that grant (its credits less
 * the bought credits stamped against it), capped by the account's own bought
 * balance. Spend recorded before the ledger carries no stamp, so the cap is
 * what keeps it counted: a pack-only account's balance still subtracts that
 * spend as main does, and a removal can never push the balance below zero or
 * take more than the grant holds. Credits already spent stay spent.
 *
 * The pack's state is read again and the removal written under the
 * account's settlement lock, so a call settling at the same moment is
 * counted before or after, never halfway. The update only matches the
 * refund state it read, so a redelivered event changes nothing.
 */
export class RemoveRefundedPackCreditsUseCase {
  constructor(
    private readonly store: PackRefundStore,
    private readonly stripe: Pick<StripeTypes, 'checkout'>,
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
    return this.store.withAccountLock(grant.userId, (scope) =>
      this.removeUnderLock(scope, grant.id, charge, now)
    );
  }

  private async removeUnderLock(
    scope: PackRefundScope,
    grantId: number,
    charge: ReversedCharge,
    now: Date
  ): Promise<RemoveRefundedPackCreditsOutcome> {
    const grant = await scope.grants.findPackGrantById(grantId);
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

    const bought = purchasedCreditsOnly(scope.readers);
    const [grantsLeft, balance] = await Promise.all([
      bought.activeGrantsLeft(grant.userId, now),
      computeAiCreditBalance(grant.userId, now, bought),
    ]);
    const ledgerLeft =
      grantsLeft.find((left) => left.id === grant.id)?.creditsLeft ?? 0;
    const unspent = Math.max(
      0,
      Math.min(ledgerLeft, balance?.rawCredits ?? 0, grant.amountCredits)
    );
    const creditsRemoved = Math.floor(unspent * share);
    const applied = await scope.grants.applyPackRefund({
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

  // A pack bought before packs stored their payment intent is found through
  // the Checkout Session that charged it. Only a session that charged this
  // very payment intent and was a credit pack checkout names a grant, and
  // only the grant created from that session is touched.
  private async findPack(
    paymentIntentId: string
  ): Promise<RefundablePackGrant | null> {
    const linked =
      await this.store.grants.findPackGrantByPaymentIntent(paymentIntentId);
    if (linked != null) {
      return linked;
    }
    const session = await findCheckoutSessionForPayment(
      this.stripe,
      paymentIntentId
    );
    if (
      session == null ||
      session.metadata?.credit_pack !== '1' ||
      sessionPaymentIntentId(session) !== paymentIntentId
    ) {
      return null;
    }
    const grant = await this.store.grants.findPackGrantBySessionId(session.id);
    if (grant != null) {
      await this.store.grants.linkPaymentIntent(grant.id, paymentIntentId);
    }
    return grant;
  }
}

export function createRemoveRefundedPackCreditsUseCase(
  database: Knex,
  stripe: Pick<StripeTypes, 'checkout'>,
  eventsSink: Pick<EventsSink, 'record'>
): RemoveRefundedPackCreditsUseCase {
  return new RemoveRefundedPackCreditsUseCase(
    createPackRefundStore(database),
    stripe,
    eventsSink
  );
}
