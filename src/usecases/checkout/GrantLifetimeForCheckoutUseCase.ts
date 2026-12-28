import type LifetimeGrantsRepository from '../../data_layer/LifetimeGrantsRepository';
import type { IRefundedPaymentIntentsRepository } from '../../data_layer/RefundedPaymentIntentsRepository';

export interface LifetimeCheckout {
  email: string;
  paymentIntentId: string | null;
  checkoutSessionId: string;
}

export type GrantLifetimeOutcome =
  | { status: 'already_reversed' }
  | { status: 'granted'; rowsAffected: number };

export const checkoutSessionSource = (checkoutSessionId: string) =>
  `checkout_session:${checkoutSessionId}`;

/**
 * Grants lifetime for a paid lifetime checkout and records the grant. A
 * checkout that took no payment intent is recorded under its session id, so
 * a later full refund of another lifetime payment still sees this source and
 * keeps the account's access.
 */
export class GrantLifetimeForCheckoutUseCase {
  constructor(
    private readonly grants: Pick<LifetimeGrantsRepository, 'grantForPayment'>,
    private readonly refunded: Pick<
      IRefundedPaymentIntentsRepository,
      'isRefunded'
    >
  ) {}

  async execute(checkout: LifetimeCheckout): Promise<GrantLifetimeOutcome> {
    const { paymentIntentId } = checkout;
    if (
      paymentIntentId != null &&
      (await this.refunded.isRefunded(paymentIntentId))
    ) {
      return { status: 'already_reversed' };
    }
    const rowsAffected = await this.grants.grantForPayment(
      checkout.email,
      paymentIntentId ?? checkoutSessionSource(checkout.checkoutSessionId)
    );
    return { status: 'granted', rowsAffected };
  }
}
