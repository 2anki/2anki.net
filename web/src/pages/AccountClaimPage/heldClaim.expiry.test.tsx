import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HELD_CLAIM_MAX_AGE_MS,
  holdClaimForSignIn,
  readHeldClaim,
} from './heldClaim';

describe('heldClaim expiry', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a claim held for up to ten minutes', () => {
    holdClaimForSignIn({ token: 'claim-token', isPassClaim: false });
    vi.setSystemTime(Date.now() + HELD_CLAIM_MAX_AGE_MS);

    expect(readHeldClaim()).toEqual({
      token: 'claim-token',
      isPassClaim: false,
    });
  });

  it('drops a claim held longer than ten minutes, so a later sign-in in the tab cannot redeem it', () => {
    holdClaimForSignIn({ token: 'claim-token', isPassClaim: true });
    vi.setSystemTime(Date.now() + HELD_CLAIM_MAX_AGE_MS + 1);

    expect(readHeldClaim()).toBeNull();
    expect(globalThis.sessionStorage.getItem('account_claim_held')).toBeNull();
  });

  it('ignores a claim stored with no time', () => {
    globalThis.sessionStorage.setItem(
      'account_claim_held',
      JSON.stringify({ token: 'claim-token', isPassClaim: false })
    );

    expect(readHeldClaim()).toBeNull();
  });

  it('ignores a claim stamped in the future', () => {
    globalThis.sessionStorage.setItem(
      'account_claim_held',
      JSON.stringify({
        token: 'claim-token',
        isPassClaim: false,
        heldAt: Date.now() + 60_000,
      })
    );

    expect(readHeldClaim()).toBeNull();
  });
});
