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
  type GrantCreditsLeft,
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

type LockedOutcome =
  | Exclude<RemoveRefundedPackCreditsOutcome, { status: 'removed' }>
  | {
      status: 'removed';
      creditsRemoved: number;
      full: boolean;
      userId: number;
    };

// What a pack has unspent, before rounding (the removal rounds down once, so
// the person keeps any fraction). The ledger's figure for the pack, capped so that
// neither the plan's own credits nor the credits of packs expiring after it
// can be taken: the account's bought balance, less what the plan still holds
// beyond the packs (raw − Σ credits left, when positive), less what later
// packs hold. Spend from before the ledger has no stamp and reads as plan
// spend, which leaves the plan short and the pack looking full; this cap is
// what charges that spend to the pack it fell on, as packs are spent soonest
// to expire first, instead of to a pack the person kept.
export function unspentCreditsOf(
  self: GrantCreditsLeft,
  grantsLeft: GrantCreditsLeft[],
  balanceRawCredits: number,
  grantCredits: number
): number {
  const allLeft = grantsLeft.reduce((sum, left) => sum + left.creditsLeft, 0);
  const planHolds = Math.max(0, balanceRawCredits - allLeft);
  const heldByLaterPacks = grantsLeft
    .filter(
      (left) =>
        left.id !== self.id &&
        (left.expiresAt.getTime() > self.expiresAt.getTime() ||
          (left.expiresAt.getTime() === self.expiresAt.getTime() &&
            left.id > self.id))
    )
    .reduce((sum, left) => sum + Math.max(0, left.creditsLeft), 0);
  const cap = balanceRawCredits - planHolds - heldByLaterPacks;
  return Math.max(0, Math.min(self.creditsLeft, cap, grantCredits));
}

// The share a partial refund returns of the unspent credits, rounded down
// once: credits (to a millionth, the ledger's precision) × refunded cents ÷
// cents still paid. Integer arithmetic keeps a floating-point product from
// landing a hair above a whole number and taking one credit too many.
const MICRO = BigInt(1_000_000);

export function refundedShareOf(
  unspentCredits: number,
  returnedCents: number,
  stillPaidCents: number
): number {
  const product =
    BigInt(Math.floor(unspentCredits * 1e6)) * BigInt(returnedCents);
  return Number(product / (BigInt(stillPaidCents) * MICRO));
}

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
 * Unspent means what the ledger has left on that grant, capped so that a
 * refund takes neither the plan's own credits nor those of a pack the person
 * kept, and never takes the balance below zero (`unspentCreditsOf`).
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
    const outcome = await this.store.withAccountLock(grant.userId, (scope) =>
      this.removeUnderLock(scope, grant.id, charge, now, timeLeft)
    );
    if (outcome.status !== 'removed') {
      return outcome;
    }
    this.eventsSink?.record({
      name: 'credits_refunded',
      user_id: outcome.userId,
      props: {
        reason: charge.reason,
        full: charge.full,
        credits_removed: outcome.creditsRemoved,
      },
      created_at: now,
    });
    return {
      status: 'removed',
      creditsRemoved: outcome.creditsRemoved,
      full: outcome.full,
    };
  }

  private async removeUnderLock(
    scope: PackRefundScope,
    grantId: number,
    charge: ReversedCharge,
    now: Date,
    timeLeft: () => number
  ): Promise<LockedOutcome> {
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
    const returnedCents = Math.min(
      stillPaidCents,
      toRefundedCents - grant.refundedCents
    );

    const bought = purchasedCreditsOnly(scope.readers);
    const [grantsLeft, balance] = await Promise.all([
      bought.activeGrantsLeft(grant.userId, now),
      computeAiCreditBalance(grant.userId, now, bought),
    ]);
    const self = grantsLeft.find((left) => left.id === grant.id);
    const unspent =
      self == null
        ? 0
        : unspentCreditsOf(
            self,
            grantsLeft,
            balance?.rawCredits ?? 0,
            grant.amountCredits
          );
    const creditsRemoved = charge.full
      ? Math.floor(unspent)
      : refundedShareOf(unspent, returnedCents, stillPaidCents);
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
    return {
      status: 'removed',
      creditsRemoved,
      full: charge.full,
      userId: grant.userId,
    };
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
