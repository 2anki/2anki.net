import type { NextFunction, Request, Response } from 'express';

import {
  knownAccountLoginAttempt,
  PasswordLoginThrottle,
} from '../../lib/auth/passwordLoginThrottle';
import { resolveClientIp } from '../../lib/rateLimit/ipHelpers';

const PASSWORD_CONFIRMED_STATUS = 200;

// For signed-in routes that check the account password. Each request counts
// as a failure before the handler runs, as on sign-in, so a burst of parallel
// guesses cannot all pass the check; only a confirmed password clears it.
export function throttlePasswordConfirmation(
  throttle = new PasswordLoginThrottle()
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const owner: unknown = res.locals.owner;
    if (owner == null) {
      next();
      return;
    }
    const attempt = knownAccountLoginAttempt(
      Number(owner),
      resolveClientIp(req)
    );
    const verdict = throttle.verdict(attempt);
    if (!verdict.allowed) {
      console.info('auth.password_confirm', { outcome: verdict.reason });
      res.set('Retry-After', String(verdict.retryAfterSeconds));
      res.status(429).json({ message: 'Too many attempts. Try again later.' });
      return;
    }
    throttle.recordFailure(attempt);
    res.on('finish', () => {
      if (res.statusCode === PASSWORD_CONFIRMED_STATUS) {
        throttle.recordSuccess(attempt);
      }
    });
    next();
  };
}
