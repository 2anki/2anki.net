import type { NextFunction, Request, Response } from 'express';

import { errorName } from '../../lib/log/errorName';
import {
  accountConfirmationSubject,
  type PasswordAttemptCap,
} from '../../services/PasswordAttemptCap';

const PASSWORD_ACCEPTED_STATUS = 200;

const PASSWORD_CONFIRM_THROTTLED = {
  message: 'Too many attempts. Try again later.',
} as const;

function clearWhenPasswordAccepted(
  res: Response,
  cap: PasswordAttemptCap,
  subject: string
) {
  res.on('finish', () => {
    if (res.statusCode !== PASSWORD_ACCEPTED_STATUS) {
      return;
    }
    cap.clear(subject).catch((error: unknown) => {
      console.error('auth.password_confirm', {
        outcome: 'account_wide_clear_failed',
        error: errorName(error),
      });
    });
  });
}

// Runs after the per-network throttle, so only attempts it lets through count
// against the account across every network and both deploy colors.
export function capAccountPasswordConfirmations(cap: PasswordAttemptCap) {
  return async (_req: Request, res: Response, next: NextFunction) => {
    const owner: unknown = res.locals.owner;
    if (owner == null) {
      next();
      return;
    }
    const subject = accountConfirmationSubject(Number(owner));
    const claim = await cap.claim(subject);
    if (!claim.allowed) {
      console.info('auth.password_confirm', {
        outcome: 'throttled_account_wide',
      });
      res.set('Retry-After', String(claim.retryAfterSeconds));
      res.status(429).json(PASSWORD_CONFIRM_THROTTLED);
      return;
    }
    clearWhenPasswordAccepted(res, cap, subject);
    next();
  };
}
