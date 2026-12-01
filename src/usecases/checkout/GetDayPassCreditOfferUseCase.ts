import {
  CheckoutSessionReadError,
  DayPassCreditDecision,
  DayPassCreditEligibility,
} from './dayPassCredit';
import { formatDisplay } from './GetPassPricingUseCase';

export type DayPassCreditOfferView =
  | { eligible: false }
  | {
      eligible: true;
      amount: number;
      currency: string;
      display: string;
      semesterDisplay: string;
      dayPassDisplay: string;
      endsAt: string;
      semesterStartsAt: string | null;
    };

export class GetDayPassCreditOfferUseCase {
  constructor(private readonly eligibility: DayPassCreditEligibility) {}

  async execute(userId: number): Promise<DayPassCreditOfferView> {
    const decision = await this.decideQuietly(userId);
    if (decision == null || !decision.eligible) {
      return { eligible: false };
    }
    return {
      eligible: true,
      amount: decision.amount,
      currency: decision.currency,
      display: formatDisplay(decision.amount, decision.currency),
      semesterDisplay: formatDisplay(
        decision.semesterAmount,
        decision.currency
      ),
      dayPassDisplay: formatDisplay(decision.dayPassAmount, decision.currency),
      endsAt: decision.offerEndsAt.toISOString(),
      semesterStartsAt: decision.semesterStartsAt?.toISOString() ?? null,
    };
  }

  // Showing the offer is optional, so a failed read of the attached checkout
  // hides it. A rejected Stripe key still fails the request, so the Stripe
  // access alert fires; the page hides the offer on any failed answer.
  private async decideQuietly(
    userId: number
  ): Promise<DayPassCreditDecision | null> {
    try {
      return await this.eligibility.decide(userId);
    } catch (error) {
      if (error instanceof CheckoutSessionReadError) {
        console.warn('checkout.day_pass_credit.session_read_failed', {
          user_id: userId,
        });
        return null;
      }
      throw error;
    }
  }
}
