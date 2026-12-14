import type { NextFunction, Request, Response } from 'express';

import { readConnectorClaim } from '../../lib/mcp/connectorClaim';

interface UserLookup {
  getById(id: string): Promise<unknown>;
}

// A signed-out visitor who arrived from their own chat connector buys for that
// account. A signed-in session always wins over the link.
export const makeResolveConnectorClaim =
  (users: () => UserLookup) =>
  async (req: Request, res: Response, next: NextFunction) => {
    const claimed =
      res.locals.owner == null ? readConnectorClaim(req.body?.claim_uid) : null;
    if (claimed != null && (await users().getById(String(claimed))) != null) {
      res.locals.claimedOwner = claimed;
      res.locals.connectorClaim = req.body.claim_uid;
    }
    next();
  };
