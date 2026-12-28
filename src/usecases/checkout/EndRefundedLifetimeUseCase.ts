import type StripeTypes from 'stripe';
import type UsersRepository from '../../data_layer/UsersRepository';
import type LifetimeGrantsRepository from '../../data_layer/LifetimeGrantsRepository';
import { getCustomerId } from '../../lib/integrations/stripe';
import {
  findCheckoutSessionForPayment,
  SESSION_LOOKUP_TIMEOUT_MS,
} from '../ai/RemoveRefundedPackCreditsUseCase';

export type LifetimeUsersRepository = Pick<
  UsersRepository,
  'hasLifetimeForPayer' | 'hasAccountForPayer'
>;

export type LifetimeGrants = Pick<
  LifetimeGrantsRepository,
  'findByPaymentIntentId' | 'hasOtherActiveGrant' | 'reverse'
>;

export type LifetimeStripe = Pick<StripeTypes, 'checkout'>;

export interface LifetimeChargePayer {
  email: string | null;
  customerId: string | null;
}

export interface ReversedLifetimeCharge {
  paymentIntentId: string | null;
  full: boolean;
  payer: LifetimeChargePayer | null;
}

export type LifetimeReviewReason =
  | 'held_before_purchase'
  | 'other_lifetime_payment'
  | 'several_accounts'
  | 'no_grant_record';

export type EndRefundedLifetimeOutcome =
  | { status: 'partial_refund' }
  | { status: 'no_payment_intent' }
  | { status: 'no_lifetime_payer' }
  | { status: 'not_lifetime' }
  | { status: 'needs_review'; reason: LifetimeReviewReason }
  | { status: 'no_account' }
  | { status: 'already_ended' }
  | { status: 'ended' };

const STRIPE_READ_OPTIONS = {
  timeout: SESSION_LOOKUP_TIMEOUT_MS,
  maxNetworkRetries: 0,
};

function sessionPaymentIntentId(
  session: StripeTypes.Checkout.Session
): string | null {
  const intent = session.payment_intent;
  if (typeof intent === 'string') return intent;
  return intent?.id ?? null;
}

/**
 * Ends the lifetime access a refunded or lost-to-dispute charge paid for.
 * Only reached from the Stripe webhook after signature verification, and only
 * for a charge that ended neither a pass nor a credit pack.
 *
 * Access ends only when this payment is the account's sole source of
 * lifetime, shown by the lifetime_grants row the checkout webhook wrote for
 * it: the account did not have lifetime before (no legacy Patreon link or
 * manual grant), and no other unreversed grant row covers it. The repository
 * checks both again under a lock on the account before it writes. Locking
 * out a paid account is worse than leaving one refunded, so everything else
 * keeps access and returns needs_review for a person to decide, including
 * every lifetime payment made before grants were recorded.
 *
 * Without a grant row a refund asks Stripe only when its payer holds lifetime
 * in the database, so a subscription refund answers from the database alone;
 * a dispute names no payer and always asks. Subscriptions, passes and comp
 * grants are never touched here.
 */
export class EndRefundedLifetimeUseCase {
  constructor(
    private readonly stripe: LifetimeStripe,
    private readonly users: LifetimeUsersRepository,
    private readonly grants: LifetimeGrants,
    private readonly lifetimePriceIds: () => readonly string[]
  ) {}

  async execute(
    charge: ReversedLifetimeCharge,
    now: Date = new Date()
  ): Promise<EndRefundedLifetimeOutcome> {
    if (!charge.full) {
      return { status: 'partial_refund' };
    }
    const paymentIntentId = charge.paymentIntentId;
    if (paymentIntentId == null || paymentIntentId === '') {
      return { status: 'no_payment_intent' };
    }

    const grants = await this.grants.findByPaymentIntentId(paymentIntentId);
    if (grants.length > 1) {
      return { status: 'needs_review', reason: 'several_accounts' };
    }
    if (grants.length === 1) {
      const [grant] = grants;
      if (grant.reversed) {
        return { status: 'already_ended' };
      }
      if (grant.heldBefore) {
        return { status: 'needs_review', reason: 'held_before_purchase' };
      }
      if (
        await this.grants.hasOtherActiveGrant(grant.userId, paymentIntentId)
      ) {
        return { status: 'needs_review', reason: 'other_lifetime_payment' };
      }
      const reversal = await this.grants.reverse(grant, now);
      if (reversal === 'ended' || reversal === 'already_ended') {
        return { status: reversal };
      }
      return { status: 'needs_review', reason: reversal };
    }

    return this.withoutGrantRecord(charge.payer, paymentIntentId);
  }

  private async withoutGrantRecord(
    payer: LifetimeChargePayer | null,
    paymentIntentId: string
  ): Promise<EndRefundedLifetimeOutcome> {
    if (
      payer != null &&
      !(await this.users.hasLifetimeForPayer(payer.email, payer.customerId))
    ) {
      return { status: 'no_lifetime_payer' };
    }
    const session = await findCheckoutSessionForPayment(
      this.stripe,
      paymentIntentId
    );
    if (
      session == null ||
      sessionPaymentIntentId(session) !== paymentIntentId ||
      session.metadata?.pass_kind != null ||
      session.metadata?.credit_pack === '1' ||
      !(await this.isLifetimeSession(session.id))
    ) {
      return { status: 'not_lifetime' };
    }
    const hasAccount = await this.users.hasAccountForPayer(
      session.customer_details?.email ?? null,
      getCustomerId(session.customer) ?? null
    );
    return hasAccount
      ? { status: 'needs_review', reason: 'no_grant_record' }
      : { status: 'no_account' };
  }

  private async isLifetimeSession(sessionId: string): Promise<boolean> {
    const allowlist = this.lifetimePriceIds();
    if (allowlist.length === 0) {
      return false;
    }
    const expanded = await this.stripe.checkout.sessions.retrieve(
      sessionId,
      { expand: ['line_items'] },
      STRIPE_READ_OPTIONS
    );
    const price = expanded.line_items?.data?.[0]?.price ?? null;
    return [price?.id, price?.product].some(
      (value) => typeof value === 'string' && allowlist.includes(value)
    );
  }
}
