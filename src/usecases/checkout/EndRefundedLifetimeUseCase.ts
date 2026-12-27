import type StripeTypes from 'stripe';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { LifetimePayerAccount } from '../../data_layer/UsersRepository';
import type { IRefundedPaymentIntentsRepository } from '../../data_layer/RefundedPaymentIntentsRepository';
import { getCustomerId } from '../../lib/integrations/stripe';
import {
  findCheckoutSessionForPayment,
  SESSION_LOOKUP_TIMEOUT_MS,
} from '../ai/RemoveRefundedPackCreditsUseCase';

export type LifetimeUsersRepository = Pick<
  UsersRepository,
  | 'hasLifetimeForPayer'
  | 'findAccountsByEmailOrStripeCustomer'
  | 'endLifetimeById'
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
  | 'guest_checkout'
  | 'no_checkout_email'
  | 'payer_mismatch'
  | 'other_lifetime_payment';

export type EndRefundedLifetimeOutcome =
  | { status: 'partial_refund' }
  | { status: 'no_payment_intent' }
  | { status: 'no_lifetime_payer' }
  | { status: 'not_lifetime' }
  | { status: 'needs_review'; reason: LifetimeReviewReason }
  | { status: 'no_account' }
  | { status: 'already_ended' }
  | { status: 'ended' };

const LIFETIME_MIN_AMOUNT = 9600;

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

function soldPassOrPack(session: StripeTypes.Checkout.Session): boolean {
  return (
    session.metadata?.pass_kind != null || session.metadata?.credit_pack === '1'
  );
}

const normalizedEmail = (email: string | null): string | null =>
  email == null ? null : email.trim().toLowerCase();

/**
 * Ends the lifetime access a refunded or lost-to-dispute charge paid for.
 * Only reached from the Stripe webhook after signature verification, and only
 * for a charge that ended neither a pass nor a credit pack.
 *
 * Lifetime access is the users.patreon flag, and the grant recorded no row
 * keyed to the payment, so the charge is mapped back through the Checkout
 * Session that took it: its line item must be in LIFETIME_PRICE_IDS, and the
 * account must be the single one whose email equals the email typed at that
 * checkout and whose stored Stripe customer is that session's customer. The
 * Stripe customer's current email is never used: the payer can change it.
 *
 * Locking out a paid account is worse than leaving one refunded, so anything
 * ambiguous keeps access and comes back as needs_review: a guest checkout, an
 * account whose email or customer no longer lines up, or another lifetime
 * payment of the same customer that was not refunded.
 *
 * A refund names its payer, so Stripe is asked only when that payer holds
 * lifetime access; any other refund (a subscription invoice, say) answers
 * from the database alone. A dispute names no payer and always asks.
 * Subscriptions, passes and comp grants are never touched here.
 */
export class EndRefundedLifetimeUseCase {
  constructor(
    private readonly stripe: LifetimeStripe,
    private readonly users: LifetimeUsersRepository,
    private readonly refundedIntents: Pick<
      IRefundedPaymentIntentsRepository,
      'isRefunded'
    >,
    private readonly lifetimePriceIds: () => readonly string[]
  ) {}

  async execute(
    charge: ReversedLifetimeCharge
  ): Promise<EndRefundedLifetimeOutcome> {
    if (!charge.full) {
      return { status: 'partial_refund' };
    }
    const paymentIntentId = charge.paymentIntentId;
    if (paymentIntentId == null || paymentIntentId === '') {
      return { status: 'no_payment_intent' };
    }
    if (
      charge.payer != null &&
      !(await this.users.hasLifetimeForPayer(
        charge.payer.email,
        charge.payer.customerId
      ))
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
      soldPassOrPack(session) ||
      !(await this.isLifetimeSession(session.id))
    ) {
      return { status: 'not_lifetime' };
    }

    const customerId = getCustomerId(session.customer);
    if (customerId == null) {
      return { status: 'needs_review', reason: 'guest_checkout' };
    }
    const checkoutEmail = normalizedEmail(
      session.customer_details?.email ?? null
    );
    if (checkoutEmail == null || checkoutEmail === '') {
      return { status: 'needs_review', reason: 'no_checkout_email' };
    }

    const accounts = await this.users.findAccountsByEmailOrStripeCustomer(
      checkoutEmail,
      customerId
    );
    if (accounts.length === 0) {
      return { status: 'no_account' };
    }
    const account = soleMatchingAccount(accounts, checkoutEmail, customerId);
    if (account == null) {
      return { status: 'needs_review', reason: 'payer_mismatch' };
    }
    if (!account.patreon) {
      return { status: 'already_ended' };
    }
    if (await this.hasOtherLifetimePayment(customerId, paymentIntentId)) {
      return { status: 'needs_review', reason: 'other_lifetime_payment' };
    }

    const ended = await this.users.endLifetimeById(account.id);
    return ended === 0 ? { status: 'already_ended' } : { status: 'ended' };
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

  private async hasOtherLifetimePayment(
    customerId: string,
    paymentIntentId: string
  ): Promise<boolean> {
    const page = await this.stripe.checkout.sessions.list(
      { customer: customerId, status: 'complete', limit: 100 },
      STRIPE_READ_OPTIONS
    );
    if (page.has_more) {
      return true;
    }
    for (const other of page.data) {
      const otherIntent = sessionPaymentIntentId(other);
      if (
        otherIntent == null ||
        otherIntent === paymentIntentId ||
        other.mode !== 'payment' ||
        (other.amount_total ?? 0) < LIFETIME_MIN_AMOUNT ||
        soldPassOrPack(other)
      ) {
        continue;
      }
      if (
        !(await this.refundedIntents.isRefunded(otherIntent)) &&
        (await this.isLifetimeSession(other.id))
      ) {
        return true;
      }
    }
    return false;
  }
}

function soleMatchingAccount(
  accounts: LifetimePayerAccount[],
  checkoutEmail: string,
  customerId: string
): LifetimePayerAccount | null {
  if (accounts.length !== 1) {
    return null;
  }
  const [account] = accounts;
  const sameEmail = normalizedEmail(account.email) === checkoutEmail;
  const sameCustomer = account.stripeCustomerId === customerId;
  return sameEmail && sameCustomer ? account : null;
}
