const STORAGE_KEY = 'account_claim_held';

export const HELD_CLAIM_MAX_AGE_MS = 10 * 60 * 1000;

export const CLAIM_SIGN_IN_PATH = `/login?redirect=${encodeURIComponent('/account/claim')}`;

export interface HeldClaim {
  token: string;
  isPassClaim: boolean;
}

interface StoredClaim extends HeldClaim {
  heldAt: number;
}

function isStoredClaim(value: unknown): value is StoredClaim {
  if (typeof value !== 'object' || value == null) {
    return false;
  }
  const { token, isPassClaim, heldAt } = value as Record<string, unknown>;
  return (
    typeof token === 'string' &&
    token.length > 0 &&
    typeof isPassClaim === 'boolean' &&
    typeof heldAt === 'number' &&
    Number.isFinite(heldAt)
  );
}

function isFresh(heldAt: number): boolean {
  const age = Date.now() - heldAt;
  return age >= 0 && age <= HELD_CLAIM_MAX_AGE_MS;
}

export function holdClaimForSignIn(claim: HeldClaim): void {
  const stored: StoredClaim = {
    token: claim.token,
    isPassClaim: claim.isPassClaim,
    heldAt: Date.now(),
  };
  try {
    globalThis.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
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
    if (!isStoredClaim(parsed)) {
      return null;
    }
    if (isFresh(parsed.heldAt)) {
      return { token: parsed.token, isPassClaim: parsed.isPassClaim };
    }
    globalThis.sessionStorage.removeItem(STORAGE_KEY);
    return null;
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
