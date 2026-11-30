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
import { resolveAccountForStripePayer } from '../../lib/integrations/stripe';

export type PackReversalReason = 'refund' | 'dispute';

// Who paid, as the charge tells it: what maps a charge to an account
// without asking Stripe. A dispute carries none.
export interface ChargePayer {
  customerId: string | null;
  email: string | null;
  metadata: StripeTypes.Metadata | null;
}

// A charge Stripe reversed: refunded (cumulative amount, as Stripe reports
// it) or lost to a dispute, which takes the whole payment back.
export interface ReversedCharge {
  paymentIntentId: string | null;
  reason: PackReversalReason;
  full: boolean;
  amountCents: number;
  reversedCents: number;
  payer: ChargePayer | null;
}

export type RemoveRefundedPackCreditsOutcome =
  | { status: 'no_payment_intent' }
  | { status: 'not_a_pack' }
  | { status: 'already_applied' }
  | { status: 'removed'; creditsRemoved: number; full: boolean };

export type PayerAccountResolver = (
  payer: ChargePayer
) => Promise<number | null>;

export class PackReversalDeadlineError extends Error {
  constructor() {
    super('pack_reversal_deadline');
    this.name = 'PackReversalDeadlineError';
  }
}

// The whole pack branch answers within 8 s: a 4 s Stripe read at most, the
// 2 s lock wait, and the statements. Past it the webhook answers 500, Stripe
// delivers again later, and nothing has been removed: every step checks the
// time left, and the removal itself runs under a statement timeout of the
// time left, so it lands before the deadline or rolls back.
export const PACK_REVERSAL_DEADLINE_MS = 8000;
export const SESSION_LOOKUP_TIMEOUT_MS = 4000;

export async function findCheckoutSessionForPayment(
  stripe: Pick<StripeTypes, 'checkout'>,
  paymentIntentId: string,
  timeoutMs: number = SESSION_LOOKUP_TIMEOUT_MS
): Promise<StripeTypes.Checkout.Session | null> {
  const sessions = await withStripeRetry(
    () =>
      stripe.checkout.sessions.list(
        { payment_intent: paymentIntentId, limit: 1 },
        { timeout: timeoutMs, maxNetworkRetries: 0 }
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

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new PackReversalDeadlineError()), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/**
 * Takes back the unspent credits of a pack whose payment was refunded or lost
 * to a dispute. Only reached from the Stripe webhook after signature
 * verification. A full refund or a lost dispute removes every unspent credit
 * of that pack; a partial refund removes the same share of them, rounded
 * down. The removal lowers the grant's credits, which every ledger read
 * already starts from.
 *
 * Unspent means what the ledger has left on that grant (its credits less the
 * bought credits stamped against it), capped by the account's bought balance
 * less what the packs expiring after it still hold. Spend recorded before
 * the ledger carries no stamp, and packs are spent soonest-to-expire first,
 * so for an account with no plan that unstamped spend belongs to the older
 * packs: the cap keeps a refund of one pack from taking credits that belong
 * to a later pack the person did not refund, and never takes the balance
 * below zero. A plan account's cap is its balance, as the plan pays first.
 *
 * Whether a refund concerns a pack at all is decided from the database
 * first: a grant linked to this payment intent, or, for packs bought before
 * grants stored it, an unlinked running pack on the payer's account. Only
 * then is Stripe asked which Checkout Session charged the payment, so a
 * refund of anything else behaves as before and never waits on Stripe.
 */
export class RemoveRefundedPackCreditsUseCase {
  constructor(
    private readonly store: PackRefundStore,
    private readonly stripe: Pick<StripeTypes, 'checkout'>,
    private readonly accountForPayer: PayerAccountResolver,
    private readonly eventsSink?: Pick<EventsSink, 'record'>,
    private readonly clock: () => number = Date.now,
    private readonly deadlineMs: number = PACK_REVERSAL_DEADLINE_MS
  ) {}

  execute(
    charge: ReversedCharge,
    now: Date = new Date()
  ): Promise<RemoveRefundedPackCreditsOutcome> {
    const deadlineAt = this.clock() + this.deadlineMs;
    const timeLeft = () => deadlineAt - this.clock();
    return withDeadline(this.reverse(charge, now, timeLeft), this.deadlineMs);
  }

  private async reverse(
    charge: ReversedCharge,
    now: Date,
    timeLeft: () => number
  ): Promise<RemoveRefundedPackCreditsOutcome> {
    const paymentIntentId = charge.paymentIntentId;
    if (paymentIntentId == null || paymentIntentId === '') {
      return { status: 'no_payment_intent' };
    }
    const grant = await this.findPack(paymentIntentId, charge, now, timeLeft);
    if (grant == null) {
      return { status: 'not_a_pack' };
    }
    return this.store.withAccountLock(grant.userId, (scope) =>
      this.removeUnderLock(scope, grant.id, charge, now, timeLeft)
    );
  }

  private async removeUnderLock(
    scope: PackRefundScope,
    grantId: number,
    charge: ReversedCharge,
    now: Date,
    timeLeft: () => number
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
    const self = grantsLeft.find((left) => left.id === grant.id);
    const heldByLaterPacks =
      self == null || balance == null || balance.allowance > 0
        ? 0
        : grantsLeft
            .filter(
              (left) =>
                left.id !== grant.id &&
                (left.expiresAt.getTime() > self.expiresAt.getTime() ||
                  (left.expiresAt.getTime() === self.expiresAt.getTime() &&
                    left.id > grant.id))
            )
            .reduce((sum, left) => sum + Math.max(0, left.creditsLeft), 0);
    const unspent = Math.max(
      0,
      Math.min(
        self?.creditsLeft ?? 0,
        (balance?.rawCredits ?? 0) - heldByLaterPacks,
        grant.amountCredits
      )
    );
    const creditsRemoved = Math.floor(unspent * share);
    const left = timeLeft();
    if (left <= 0) {
      throw new PackReversalDeadlineError();
    }
    await scope.limitStatementsTo(left);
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

  private async findPack(
    paymentIntentId: string,
    charge: ReversedCharge,
    now: Date,
    timeLeft: () => number
  ): Promise<RefundablePackGrant | null> {
    const linked =
      await this.store.grants.findPackGrantByPaymentIntent(paymentIntentId);
    if (linked != null) {
      return linked;
    }
    if (charge.payer == null) {
      return null;
    }
    const accountId = await this.accountForPayer(charge.payer);
    if (
      accountId == null ||
      !(await this.store.grants.hasUnlinkedActivePack(accountId, now))
    ) {
      return null;
    }
    const lookupBudget = Math.min(SESSION_LOOKUP_TIMEOUT_MS, timeLeft());
    if (lookupBudget <= 0) {
      throw new PackReversalDeadlineError();
    }
    const session = await findCheckoutSessionForPayment(
      this.stripe,
      paymentIntentId,
      lookupBudget
    );
    if (timeLeft() <= 0) {
      throw new PackReversalDeadlineError();
    }
    if (
      session == null ||
      session.metadata?.credit_pack !== '1' ||
      sessionPaymentIntentId(session) !== paymentIntentId
    ) {
      return null;
    }
    const grant = await this.store.grants.findPackGrantBySessionId(session.id);
    if (grant == null || grant.userId !== accountId) {
      return null;
    }
    await this.store.grants.linkPaymentIntent(grant.id, paymentIntentId);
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
    async (payer) =>
      (
        await resolveAccountForStripePayer(
          database,
          payer.metadata,
          payer.customerId,
          payer.email
        )
      )?.id ?? null,
    eventsSink
  );
}
