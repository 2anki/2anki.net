import { NextFunction, Request, Response } from 'express';
import { isSameOriginJsonRequest } from '../../lib/auth/magicLinkBinding';

// SameSite=Lax still sends the session cookie on a form POST from a sibling
// subdomain, so a route that changes state on POST also needs this check.
export function requireSameOriginJson(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (isSameOriginJsonRequest(req)) {
    next();
    return;
  }
  res.status(403).json({ message: 'Forbidden' });
}
