import { Request, Response } from 'express';
import { CreatePassCheckoutUseCase } from '../usecases/checkout/CreatePassCheckoutUseCase';
import { parsePricingVariant } from '../usecases/checkout/pricingVariant';
import { parseCheckoutSurface } from '../usecases/checkout/checkoutSurface';
import { readGaMeasurement } from '../usecases/checkout/gaClientId';
import { readCheckoutAttribution } from '../lib/attribution/adClick';
import { checkoutRequestProps } from '../lib/analytics/checkoutRequestProps';
import { trackingAllowedFor } from '../lib/http/consentRegion';
import { passFirstArmProps } from '../lib/upload/passFirstArm';
import {
  connectorOriginEventProps,
  readConnectorCheckoutOrigin,
} from '../lib/mcp/connectorLink';
import type { ResolveCheckoutPassFirstArmUseCase } from '../usecases/checkout/ResolveCheckoutPassFirstArmUseCase';
import type { PassKind } from '../data_layer/UserPassRepository';
import type { EventsSink } from '../services/events/EventsSink';

class PassCheckoutController {
  constructor(
    private readonly useCase: CreatePassCheckoutUseCase,
    private readonly passKind: PassKind,
    private readonly eventsSink: Pick<EventsSink, 'record'>,
    private readonly passFirstArm: Pick<
      ResolveCheckoutPassFirstArmUseCase,
      'execute'
    >
  ) {}

  async createSession(req: Request, res: Response): Promise<void> {
    const claimedOwner = res.locals.claimedOwner as number | undefined;
    const claimToken = res.locals.connectorClaim as string | undefined;
    const userId = (res.locals.owner as number | undefined) ?? claimedOwner;
    const userEmail = res.locals.email as string | undefined;
    const stripeCustomerId = res.locals.stripeCustomerId as string | undefined;
    const variant = parsePricingVariant(req.body?.variant);
    const anonId = (req.cookies?.anon_id as string | undefined) ?? undefined;
    const surface = parseCheckoutSurface(req.body?.surface);
    const connector = readConnectorCheckoutOrigin(req.body?.connector);
    const { gaClientId, gaSessionId } = readGaMeasurement(req);
    const adClick = readCheckoutAttribution(req);
    const anonIdTrackingAllowed = trackingAllowedFor(req);
    const passFirstArm = await this.passFirstArm.execute(
      surface,
      anonId ?? null
    );

    const result = await this.useCase.execute({
      userId,
      userEmail,
      stripeCustomerId,
      variant,
      anonId,
      anonIdTrackingAllowed,
      surface,
      gaClientId,
      gaSessionId,
      adClick,
      ...(passFirstArm === 'off' ? {} : { passFirstArm }),
      ...(connector == null ? {} : { connector }),
      ...(claimToken == null ? {} : { claimToken }),
    });

    // `plan` carries the pass kind so this joins to checkout_completed, which
    // records the same kind from the Stripe session metadata. Passes are most
    // of what sells, and until this fired they contributed no starts at all,
    // which is why checkout_started read lower than checkout_completed.
    this.eventsSink.record({
      name: 'checkout_started',
      user_id: userId ?? null,
      anonymous_id:
        userId == null && anonIdTrackingAllowed ? (anonId ?? null) : null,
      props: {
        plan: this.passKind,
        ...(surface == null ? {} : { surface }),
        ...(variant == null ? {} : { variant }),
        ...passFirstArmProps(passFirstArm),
        ...connectorOriginEventProps(connector),
        ...checkoutRequestProps(req),
      },
    });

    res.json(result);
  }
}

export default PassCheckoutController;
