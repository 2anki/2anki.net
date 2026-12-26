const STORAGE_KEY = 'account_claim_held';

export const CLAIM_SIGN_IN_PATH = `/login?redirect=${encodeURIComponent('/account/claim')}`;

export interface HeldClaim {
  token: string;
  isPassClaim: boolean;
}

function isHeldClaim(value: unknown): value is HeldClaim {
  if (typeof value !== 'object' || value == null) {
    return false;
  }
  const { token, isPassClaim } = value as Record<string, unknown>;
  return (
    typeof token === 'string' &&
    token.length > 0 &&
    typeof isPassClaim === 'boolean'
  );
}

export function holdClaimForSignIn(claim: HeldClaim): void {
  try {
    globalThis.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(claim));
  } catch {
    return;
  }
}

export function readHeldClaim(): HeldClaim | null {
  try {
    const stored = globalThis.sessionStorage.getItem(STORAGE_KEY);
    if (stored == null) {
      return null;
    }
    const parsed: unknown = JSON.parse(stored);
    return isHeldClaim(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function forgetHeldClaim(): void {
  try {
    globalThis.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
}
