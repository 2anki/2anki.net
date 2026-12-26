import type { IPasswordAttemptsRepository } from '../data_layer/PasswordAttemptsRepository';
import hmacToken from '../lib/misc/hmacToken';

export const ACCOUNT_WIDE_ATTEMPT_LIMIT = 20;
export const ACCOUNT_WIDE_WINDOW_MS = 15 * 60 * 1000;

export type PasswordAttemptClaim =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

export function loginAttemptSubject(foldedIdentifier: string): string {
  return hmacToken(`password-login:${foldedIdentifier}`);
}

export function accountConfirmationSubject(userId: number): string {
  return hmacToken(`password-confirm:${userId}`);
}

export class PasswordAttemptCap {
  constructor(
    private readonly attempts: IPasswordAttemptsRepository,
    private readonly now: () => number = () => Date.now()
  ) {}

  async claim(subject: string): Promise<PasswordAttemptClaim> {
    const now = this.now();
    const since = new Date(now - ACCOUNT_WIDE_WINDOW_MS);
    if (
      (await this.attempts.countSince(subject, since)) >=
      ACCOUNT_WIDE_ATTEMPT_LIMIT
    ) {
      return this.refuse(subject, since, now);
    }
    await this.attempts.pruneOlderThan(since);
    const attemptId = await this.attempts.insert(subject, new Date(now));
    if (
      (await this.attempts.countUpTo(subject, since, attemptId)) <=
      ACCOUNT_WIDE_ATTEMPT_LIMIT
    ) {
      return { allowed: true };
    }
    await this.attempts.deleteById(attemptId);
    return this.refuse(subject, since, now);
  }

  async clear(subject: string): Promise<void> {
    await this.attempts.deleteBySubject(subject);
  }

  private async refuse(
    subject: string,
    since: Date,
    now: number
  ): Promise<PasswordAttemptClaim> {
    const oldest = await this.attempts.oldestSince(subject, since);
    const waitMs =
      oldest == null
        ? ACCOUNT_WIDE_WINDOW_MS
        : oldest.getTime() + ACCOUNT_WIDE_WINDOW_MS - now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
    };
  }
}
