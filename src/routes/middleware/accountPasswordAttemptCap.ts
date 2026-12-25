import type { NextFunction, Request, Response } from 'express';

import { errorName } from '../../lib/log/errorName';
import {
  accountConfirmationSubject,
  loginAttemptSubject,
  type PasswordAttemptCap,
} from '../../services/PasswordAttemptCap';

const PASSWORD_ACCEPTED_STATUS = 200;

const PASSWORD_LOGIN_THROTTLED = {
  message:
    'Too many sign-in attempts. Try again in 15 minutes, or sign in with an email link.',
  code: 'rate_limited',
} as const;

const PASSWORD_CONFIRM_THROTTLED = {
  message: 'Too many attempts. Try again later.',
} as const;

export interface LoginPasswordAttempts {
  cap: PasswordAttemptCap;
  isPasswordAttempt(email: unknown, password: unknown): boolean;
  foldIdentifier(email: string): Promise<string>;
}

function clearWhenPasswordAccepted(
  res: Response,
  cap: PasswordAttemptCap,
  subject: string,
  logKey: string
) {
  res.on('finish', () => {
    if (res.statusCode !== PASSWORD_ACCEPTED_STATUS) {
      return;
    }
    cap.clear(subject).catch((error: unknown) => {
      console.error(logKey, {
        outcome: 'account_wide_clear_failed',
        error: errorName(error),
      });
    });
  });
}

// Counts every password attempt for one account across all networks and both
// deploy colors, before the password is checked, so a spread-out guessing run
// cannot outpace it. Email links, Google and Apple sign-in never pass here.
export function capLoginPasswordAttempts(attempts: LoginPasswordAttempts) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const email: unknown = req.body?.email;
    const password: unknown = req.body?.password;
    if (
      typeof email !== 'string' ||
      !attempts.isPasswordAttempt(email, password)
    ) {
      next();
      return;
    }
    const subject = loginAttemptSubject(await attempts.foldIdentifier(email));
    const claim = await attempts.cap.claim(subject);
    if (!claim.allowed) {
      console.info('auth.password_login', {
        outcome: 'throttled_account_wide',
      });
      res.set('Retry-After', String(claim.retryAfterSeconds));
      res.status(429).json(PASSWORD_LOGIN_THROTTLED);
      return;
    }
    clearWhenPasswordAccepted(
      res,
      attempts.cap,
      subject,
      'auth.password_login'
    );
    next();
  };
}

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
    clearWhenPasswordAccepted(res, cap, subject, 'auth.password_confirm');
    next();
  };
}
