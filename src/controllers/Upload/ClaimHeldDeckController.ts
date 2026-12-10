import { Request, Response } from 'express';

import {
  ClaimHeldDeckUseCase,
  HeldDeckExpiredError,
  NoHeldDeckError,
} from '../../usecases/uploads/ClaimHeldDeckUseCase';
import { MonthlyLimitError } from '../../usecases/users/CheckMonthlyCardLimitUseCase';
import { EmptyDeckError } from '../../usecases/jobs/EmptyDeckError';
import type { UploadErrorBody } from '../../types/UploadErrorBody';
import { getOwner } from '../../lib/User/getOwner';
import { monthlyLimitRefusalBody } from '../../lib/User/monthlyLimitRefusal';
import { isPaying } from '../../lib/isPaying';
import { track } from '../../services/events/track';
import { anonIdCookie } from './anonIdCookie';
import { analyticsAnonId } from '../../lib/http/consentRegion';

export class ClaimHeldDeckController {
  constructor(private readonly useCase: ClaimHeldDeckUseCase) {}

  async check(req: Request, res: Response): Promise<Response> {
    const hold = await this.useCase.peek(
      anonIdCookie(req),
      String(getOwner(res)),
      isPaying(res.locals)
    );
    if (hold == null) {
      return res.status(204).send();
    }
    return res.status(200).json({
      cardCount: hold.cardCount,
      cardsHeldBack: hold.cardsHeldBack,
    });
  }

  async claim(req: Request, res: Response): Promise<Response> {
    const owner = String(getOwner(res));
    try {
      const result = await this.useCase.execute({
        anonId: anonIdCookie(req),
        owner,
        paying: isPaying(res.locals),
        requestId: res.locals.requestId,
      });
      if (result.kind === 'plan') {
        track('monthly_partial_claimed', {
          userId: Number(owner),
          anonymousId: analyticsAnonId(req, anonIdCookie(req)),
          props: {
            card_count: result.cardCount,
            also_claimed: result.alsoClaimed ?? 0,
            ...(result.source === 'mcp' ? { source: 'mcp' } : {}),
          },
        });
      } else {
        track('anonymous_partial_claimed', {
          userId: Number(owner),
          anonymousId: analyticsAnonId(req, anonIdCookie(req)),
          props: {
            arm: 'treatment',
            ...(result.passFirstArm == null
              ? {}
              : { pass_first_arm: result.passFirstArm }),
          },
        });
      }
      return res.status(200).json({
        downloadKey: result.downloadKey,
        cardCount: result.cardCount,
        deckName: result.deckName,
        kind: result.kind,
        ...(result.alsoClaimed != null
          ? { alsoClaimed: result.alsoClaimed }
          : {}),
        ...(result.cardsLeftOut != null
          ? { cardsLeftOut: result.cardsLeftOut }
          : {}),
        ...(result.cardsHeldBack != null
          ? {
              cardsHeldBack: result.cardsHeldBack,
              heldForPlan: result.heldForPlan === true,
              cutAt: result.cutAt,
            }
          : {}),
        ...(result.deckCardCap == null
          ? {}
          : { deckCardCap: result.deckCardCap }),
      });
    } catch (err) {
      if (err instanceof NoHeldDeckError) {
        return res.status(404).json({ code: 'no_held_deck' });
      }
      if (err instanceof HeldDeckExpiredError) {
        return res.status(410).json({ code: 'held_deck_expired' });
      }
      if (err instanceof MonthlyLimitError) {
        return res.status(409).json(monthlyLimitRefusalBody(err));
      }
      if (err instanceof EmptyDeckError) {
        const body: UploadErrorBody = {
          code: 'empty_export',
          message: err.message,
          empty_reason: err.reason,
        };
        return res.status(400).json(body);
      }
      throw err;
    }
  }
}

export default ClaimHeldDeckController;
