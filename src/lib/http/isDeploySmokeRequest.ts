import type express from 'express';

import { isDirectLoopbackRequest } from './isDirectLoopbackRequest';

export const DEPLOY_SMOKE_HEADER = 'x-2anki-deploy-smoke';

/**
 * The deploy smoke check talks to the new color on its loopback port before
 * Apache routes any traffic to it, so a request that carries the smoke header
 * straight from the box itself is the smoke check. Only analytics consult this;
 * it never lifts a limit.
 */
export function isDeploySmokeRequest(req: express.Request): boolean {
  return (
    req.headers?.[DEPLOY_SMOKE_HEADER] === '1' && isDirectLoopbackRequest(req)
  );
}
