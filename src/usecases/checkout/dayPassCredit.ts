import type StripeTypes from 'stripe';
import type {
  DayPassCredit,
  IDayPassCreditRepository,
  RecentDayPass,
} from '../../data_layer/DayPassCreditRepository';
import type { IUserPassRepository } from '../../data_layer/UserPassRepository';
import type { ActivePassRow } from '../../lib/claude/aiCredits/allowance';
import type {
  PricingService,
  ResolvedPassPrice,
} from '../../services/PricingService';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { isStripeAccessError } from '../../lib/misc/isStripeAccessError';
import { PASS_DURATION_MS } from '../passes/passDurations';
import { HeldEntitlements, resolvePurchaseBlock } from './resolvePurchaseBlock';

export const DAY_PASS_CREDIT_WINDOW_MS = 48 * 60 * 60 * 1000;
export const DAY_PASS_CREDIT_SURFACE = 'day_pass_credit';
const STRIPE_MINIMUM_CHARGE = 50;
const CHECKOUT_LONGEST_MS = (23 * 60 + 55) * 60 * 1000;
const CHECKOUT_SHORTEST_MS = 31 * 60 * 1000;

export type DayPassCreditRefusal =
  | 'plan_held'
  | 'no_recent_day_pass'
  | 'credit_used'
  | 'price_unavailable';

export interface DayPassCreditOffer {
  eligible: true;
  dayPassPaymentIntentId: string;
  endsAt: Date;
  offerEndsAt: Date;
  checkoutExpiresAt: Date;
  semesterStartsAt: Date | null;
  amount: number;
  currency: string;
  semesterAmount: number;
  dayPassAmount: number;
  semesterProductId: string;
  credit: DayPassCredit | null;
  openSessionUrl: string | null;
}

export type DayPassCreditDecision =
  | DayPassCreditOffer
  | { eligible: false; reason: DayPassCreditRefusal };

export interface DayPassCreditEligibilityDeps {
  credits: Pick<
    IDayPassCreditRepository,
    'findRecentDayPass' | 'findByDayPass'
  >;
  passes: Pick<IUserPassRepository, 'findActivePasses'>;
  sessions: Pick<StripeTypes.Checkout.SessionResource, 'retrieve'>;
  pricing: Pick<PricingService, 'resolve'>;
  heldEntitlements: (userId: number) => Promise<HeldEntitlements>;
  now: () => Date;
}

export class CheckoutSessionReadError extends HttpCodedError {
  constructor(readonly stripeError: unknown) {
    super(
      "Checkout can't be opened right now. Try again in a minute.",
      503,
      'day_pass_credit_checkout_unreadable'
    );
  }
}

type EarlierSession =
  | { status: 'none' }
  | { status: 'paid' }
  | { status: 'open'; url: string };

const refuse = (reason: DayPassCreditRefusal): DayPassCreditDecision => ({
  eligible: false,
  reason,
});

// A Day Pass holder is the one pass buyer the duplicate-purchase rule lets
// through: the credit exists to move them up while their pass still runs.
const holdsBlockingPlan = (held: HeldEntitlements): boolean => {
  const block = resolvePurchaseBlock('pass', held);
  if (block == null) {
    return false;
  }
  return !(block.code === 'pass_still_active' && held.activePassKind === '24h');
};

// A signed-in Day Pass starts when it is paid for and runs no later than a day
// from now, so its purchase time is its end minus one day. Claimed signed-out
// passes, Apple passes and passes stacked behind another one are filtered out
// by the repository, and any other running pass is refused.
const creditEndsAt = (dayPass: RecentDayPass): Date =>
  new Date(
    dayPass.expiresAt.getTime() -
      PASS_DURATION_MS['24h'] +
      DAY_PASS_CREDIT_WINDOW_MS
  );

const latestExpiry = (running: ActivePassRow[]): Date | null =>
  running.reduce<Date | null>(
    (latest, pass) =>
      latest == null || pass.expiresAt > latest ? pass.expiresAt : latest,
    null
  );

const isMissingSession = (error: unknown): boolean =>
  (error as { code?: string } | null)?.code === 'resource_missing';

const priceOf = (
  semester: ResolvedPassPrice,
  dayPass: ResolvedPassPrice
): Pick<
  DayPassCreditOffer,
  | 'amount'
  | 'currency'
  | 'semesterAmount'
  | 'dayPassAmount'
  | 'semesterProductId'
> | null => {
  if (
    semester.amount == null ||
    semester.currency == null ||
    semester.productId == null ||
    dayPass.amount == null ||
    dayPass.currency == null ||
    semester.currency.toLowerCase() !== dayPass.currency.toLowerCase()
  ) {
    return null;
  }
  const amount = semester.amount - dayPass.amount;
  if (amount < STRIPE_MINIMUM_CHARGE) {
    return null;
  }
  return {
    amount,
    currency: semester.currency.toLowerCase(),
    semesterAmount: semester.amount,
    dayPassAmount: dayPass.amount,
    semesterProductId: semester.productId,
  };
};

export class DayPassCreditEligibility {
  constructor(private readonly deps: DayPassCreditEligibilityDeps) {}

  async decide(userId: number): Promise<DayPassCreditDecision> {
    const now = this.deps.now();
    const dayPass = await this.deps.credits.findRecentDayPass(userId, {
      expiresAfter: new Date(
        now.getTime() + PASS_DURATION_MS['24h'] - DAY_PASS_CREDIT_WINDOW_MS
      ),
      expiresBy: new Date(now.getTime() + PASS_DURATION_MS['24h']),
    });
    if (dayPass == null) {
      return refuse('no_recent_day_pass');
    }
    const endsAt = creditEndsAt(dayPass);
    if (endsAt.getTime() - now.getTime() < CHECKOUT_SHORTEST_MS) {
      return refuse('no_recent_day_pass');
    }

    const held = await this.deps.heldEntitlements(userId);
    if (holdsBlockingPlan(held)) {
      return refuse('plan_held');
    }
    const running = await this.deps.passes.findActivePasses(userId, now);
    if (running.some((pass) => pass.kind !== '24h')) {
      return refuse('plan_held');
    }

    const credit = await this.deps.credits.findByDayPass(
      dayPass.paymentIntentId
    );
    if (
      credit != null &&
      (credit.userId !== userId || credit.redeemedAt != null)
    ) {
      return refuse('credit_used');
    }
    const earlier = await this.earlierSession(credit);
    if (earlier.status === 'paid') {
      return refuse('credit_used');
    }

    const [semester, day] = await Promise.all([
      this.deps.pricing.resolve('120d'),
      this.deps.pricing.resolve('24h'),
    ]);
    const price = priceOf(semester, day);
    if (price == null) {
      console.warn('checkout.day_pass_credit.price_unavailable', {
        semester_source: semester.source,
        day_pass_source: day.source,
      });
      return refuse('price_unavailable');
    }

    return {
      eligible: true,
      dayPassPaymentIntentId: dayPass.paymentIntentId,
      endsAt,
      offerEndsAt: new Date(endsAt.getTime() - CHECKOUT_SHORTEST_MS),
      checkoutExpiresAt: new Date(
        Math.min(endsAt.getTime(), now.getTime() + CHECKOUT_LONGEST_MS)
      ),
      semesterStartsAt: latestExpiry(running),
      ...price,
      credit,
      openSessionUrl: earlier.status === 'open' ? earlier.url : null,
    };
  }

  private async earlierSession(
    credit: DayPassCredit | null
  ): Promise<EarlierSession> {
    if (credit?.checkoutSessionId == null) {
      return { status: 'none' };
    }
    let session: StripeTypes.Checkout.Session;
    try {
      session = await this.deps.sessions.retrieve(credit.checkoutSessionId);
    } catch (error) {
      if (isMissingSession(error)) {
        return { status: 'none' };
      }
      if (isStripeAccessError(error)) {
        throw error;
      }
      throw new CheckoutSessionReadError(error);
    }
    if (session.status === 'complete') {
      return { status: 'paid' };
    }
    if (session.status === 'open' && session.url != null) {
      return { status: 'open', url: session.url };
    }
    return { status: 'none' };
  }
}
