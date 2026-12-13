import { randomUUID } from 'node:crypto';

const RETIRED_PASSWORD_PREFIX = 'retired:';

export type LoginFailureHint = 'password_retired' | 'google';

export function retiredPassword(): string {
  return `${RETIRED_PASSWORD_PREFIX}${randomUUID()}`;
}

export function isRetiredPassword(stored: unknown): boolean {
  return (
    typeof stored === 'string' && stored.startsWith(RETIRED_PASSWORD_PREFIX)
  );
}

export function loginFailureHint(
  stored: unknown
): LoginFailureHint | undefined {
  if (isRetiredPassword(stored)) {
    return 'password_retired';
  }
  if (typeof stored === 'string' && !stored.startsWith('$2b$')) {
    return 'google';
  }
  return undefined;
}
