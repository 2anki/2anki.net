import crypto from 'node:crypto';
import { FailureCounter } from '../rateLimit/FailureCounter';
import { ipRateLimitBucket } from '../rateLimit/ipHelpers';

const WINDOW_MS = 15 * 60 * 1000;
export const ACCOUNT_FAILURE_LIMIT = 10;
export const NETWORK_FAILURE_LIMIT = 200;

export type PasswordLoginVerdict =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'throttled_account' | 'throttled_network';
      retryAfterSeconds: number;
    };

export interface PasswordLoginAttempt {
  accountKey: string;
  networkKey: string;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function attemptFor(accountSubject: string, clientIp: string) {
  const network = ipRateLimitBucket(clientIp);
  return {
    accountKey: sha256(`${accountSubject}\n${network}`),
    networkKey: sha256(network),
  };
}

export function knownAccountLoginAttempt(
  userId: number,
  clientIp: string
): PasswordLoginAttempt {
  return attemptFor(`user:${userId}`, clientIp);
}

export function unknownAccountLoginAttempt(
  foldedIdentifier: string,
  clientIp: string
): PasswordLoginAttempt {
  return attemptFor(`identifier:${foldedIdentifier}`, clientIp);
}

export class PasswordLoginThrottle {
  private readonly accounts: FailureCounter;
  private readonly networks: FailureCounter;

  constructor(now?: () => number) {
    this.accounts = new FailureCounter({
      windowMs: WINDOW_MS,
      maxFailures: ACCOUNT_FAILURE_LIMIT,
      now,
    });
    this.networks = new FailureCounter({
      windowMs: WINDOW_MS,
      maxFailures: NETWORK_FAILURE_LIMIT,
      now,
    });
  }

  verdict(attempt: PasswordLoginAttempt): PasswordLoginVerdict {
    const accountWaitMs = this.accounts.msUntilAllowed(attempt.accountKey);
    if (accountWaitMs > 0) {
      return {
        allowed: false,
        reason: 'throttled_account',
        retryAfterSeconds: Math.ceil(accountWaitMs / 1000),
      };
    }
    const networkWaitMs = this.networks.msUntilAllowed(attempt.networkKey);
    if (networkWaitMs > 0) {
      return {
        allowed: false,
        reason: 'throttled_network',
        retryAfterSeconds: Math.ceil(networkWaitMs / 1000),
      };
    }
    return { allowed: true };
  }

  recordFailure(attempt: PasswordLoginAttempt): void {
    this.accounts.recordFailure(attempt.accountKey);
    this.networks.recordFailure(attempt.networkKey);
  }

  recordSuccess(attempt: PasswordLoginAttempt): void {
    this.accounts.clear(attempt.accountKey);
    this.networks.forgiveOne(attempt.networkKey);
  }
}
