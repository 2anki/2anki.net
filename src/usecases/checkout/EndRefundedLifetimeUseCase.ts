import type StripeTypes from 'stripe';
import type UsersRepository from '../../data_layer/UsersRepository';
import { getCustomerId } from '../../lib/integrations/stripe';
import {
  findCheckoutSessionForPayment,
  SESSION_LOOKUP_TIMEOUT_MS,
} from '../ai/RemoveRefundedPackCreditsUseCase';

export type LifetimeUsersRepository = Pick<
  UsersRepository,
  'hasLifetimeForPayer' | 'endLifetimeByEmail'
>;

export type LifetimeStripe = Pick<StripeTypes, 'checkout' | 'customers'>;

export interface LifetimeChargePayer {
  email: string | null;
  customerId: string | null;
}

export interface ReversedLifetimeCharge {
  paymentIntentId: string | null;
  full: boolean;
  payer: LifetimeChargePayer | null;
}

export type EndRefundedLifetimeOutcome =
  | { status: 'partial_refund' }
  | { status: 'no_payment_intent' }
  | { status: 'no_lifetime_payer' }
  | { status: 'not_lifetime' }
  | { status: 'no_email' }
  | { status: 'already_ended' }
  | { status: 'ended'; accountsEnded: number };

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
 * Lifetime access is the users.patreon flag, granted by email with no row
 * keyed to the payment, so the charge is mapped back the way the grant was
 * made: the Checkout Session that took this payment intent, its first line
 * item matched against LIFETIME_PRICE_IDS, and the session customer's email.
 *
 * A refund names its payer, so Stripe is asked only when that payer holds
 * lifetime access; any other refund (a subscription invoice, say) answers
 * from the database alone. A dispute names no payer and always asks.
 * A partial refund keeps access. Subscriptions, passes and comp grants are
 * separate columns and rows and are never touched here.
 */
export class EndRefundedLifetimeUseCase {
  constructor(
    private readonly stripe: LifetimeStripe,
    private readonly users: LifetimeUsersRepository,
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
      session.metadata?.pass_kind != null ||
      session.metadata?.credit_pack === '1'
    ) {
      return { status: 'not_lifetime' };
    }
    if (!(await this.isLifetimeSession(session.id))) {
      return { status: 'not_lifetime' };
    }

    const email = await this.buyerEmail(session);
    if (email == null) {
      return { status: 'no_email' };
    }
    const accountsEnded = await this.users.endLifetimeByEmail(email);
    if (accountsEnded === 0) {
      return { status: 'already_ended' };
    }
    return { status: 'ended', accountsEnded };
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

  private async buyerEmail(
    session: StripeTypes.Checkout.Session
  ): Promise<string | null> {
    const customerId = getCustomerId(session.customer);
    if (customerId == null) {
      return session.customer_details?.email ?? null;
    }
    const customer = await this.stripe.customers.retrieve(
      customerId,
      {},
      STRIPE_READ_OPTIONS
    );
    return 'email' in customer ? customer.email : null;
  }
}
