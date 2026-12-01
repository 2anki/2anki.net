import type { NextFunction, Request, Response } from 'express';
import { InMemoryRateLimiter } from '../../lib/rateLimit/InMemoryRateLimiter';

const ONE_MINUTE_MS = 60 * 1000;

/**
 * Per-account limiter for signed-in routes that cost an upstream call each.
 * Keyed by the authenticated owner rather than the ip, so a campus or office
 * behind one address does not share a budget. Mount it after authentication.
 */
export function ownerRateLimit(limitPerMinute: number) {
  const limiter = new InMemoryRateLimiter({
    windowMs: ONE_MINUTE_MS,
    perKeyMax: limitPerMinute,
    globalMax: Number.POSITIVE_INFINITY,
  });
  return function limit(_req: Request, res: Response, next: NextFunction) {
    const owner: unknown = res.locals.owner;
    if (owner == null || limiter.check(String(owner))) {
      next();
      return;
    }
    res
      .status(429)
      .json({ message: 'Too many requests. Try again in a minute.' });
  };
}
