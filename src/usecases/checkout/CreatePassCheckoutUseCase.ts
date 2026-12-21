import type StripeTypes from 'stripe';
import type { PassKind } from '../../data_layer/UserPassRepository';
import { anonIdConsentMetadata, optionalMetadata } from './checkoutMetadata';
import type { AdClickAttribution } from '../../lib/attribution/adClick';
import { createCheckoutSession } from './createCheckoutSession';
import {
  connectorOriginMetadata,
  connectorPricingReturnPath,
  type ConnectorCheckoutOrigin,
} from '../../lib/mcp/connectorLink';
import { CONNECTOR_CLAIM_PARAM } from '../../lib/mcp/connectorClaim';
import type { PassFirstTestArm } from '../../lib/upload/passFirstArm';
import {
  CheckoutCustomerRefresher,
  recoverWith,
} from './StaleCheckoutCustomerRefresher';

export interface CreatePassCheckoutResult {
  url: string;
}

export class CreatePassCheckoutUseCase {
  constructor(
    private readonly stripe: Pick<StripeTypes, 'checkout'>,
    private readonly priceId: string,
    private readonly passKind: PassKind,
    private readonly refresher?: CheckoutCustomerRefresher
  ) {}

  async execute(input: {
    userEmail?: string;
    userId?: number;
    stripeCustomerId?: string | null;
    variant?: string;
    anonId?: string;
    anonIdTrackingAllowed?: boolean;
    surface?: string;
    gaClientId?: string;
    gaSessionId?: string;
    adClick?: AdClickAttribution;
    passFirstArm?: PassFirstTestArm;
    connector?: ConnectorCheckoutOrigin;
    claimToken?: string;
  }): Promise<CreatePassCheckoutResult> {
    const appUrl = process.env.APP_URL ?? 'https://2anki.net';
    const isAnonymous = input.userId == null;
    // Bought for the connector's account by a browser that is not signed in,
    // so nothing about that account may show on the Stripe page.
    const isClaimed = input.claimToken != null;
    const cancelFragment = isClaimed
      ? `#${CONNECTOR_CLAIM_PARAM}=${input.claimToken}`
      : '';

    let successUrl = `${appUrl}/upload?from=pass&session_id={CHECKOUT_SESSION_ID}`;
    if (isAnonymous) {
      successUrl = `${appUrl}/upload?pass_session={CHECKOUT_SESSION_ID}`;
    } else if (isClaimed) {
      successUrl = `${appUrl}/pricing?ref=mcp&r=1&paid=1`;
    }

    const metadata: Record<string, string> = { pass_kind: this.passKind };
    if (isAnonymous) {
      metadata.pass_anonymous = '1';
    } else {
      metadata.user_id = String(input.userId);
    }
    Object.assign(
      metadata,
      optionalMetadata({
        pricing_variant: input.variant,
        anon_id: input.anonId,
        surface: input.surface,
        ga_client_id: input.gaClientId,
        ga_session_id: input.gaSessionId,
        pass_first_arm: input.passFirstArm,
        ...connectorOriginMetadata(input.connector),
        ...input.adClick,
      }),
      anonIdConsentMetadata(input.anonIdTrackingAllowed === true)
    );
    if (!isAnonymous && !isClaimed) {
      metadata.pass_buyer_authenticated = '1';
    }

    const sessionParams: StripeTypes.Checkout.SessionCreateParams = {
      mode: 'payment',
      invoice_creation: { enabled: true },
      line_items: [{ price: this.priceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: `${appUrl}${connectorPricingReturnPath(input.connector)}${cancelFragment}`,
      after_expiration: { recovery: { enabled: true } },
      metadata,
    };

    if (isAnonymous) {
      sessionParams.custom_fields = [
        {
          key: 'account_email',
          label: {
            type: 'custom',
            custom: 'Your 2anki account email (optional)',
          },
          type: 'text',
          optional: true,
        },
      ];
    } else if (!isClaimed) {
      sessionParams.customer_email =
        input.stripeCustomerId == null ? input.userEmail : undefined;
      sessionParams.customer = input.stripeCustomerId ?? undefined;
    }

    const session = await createCheckoutSession(
      this.stripe,
      sessionParams,
      recoverWith(this.refresher, input.userId, input.userEmail)
    );

    return { url: session.url! };
  }
}
