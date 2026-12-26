import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLAIM_SIGN_IN_PATH,
  forgetHeldClaim,
  holdClaimForSignIn,
  readHeldClaim,
} from './heldClaim';

describe('heldClaim', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('signs in with the bare claim page as the return', () => {
    expect(CLAIM_SIGN_IN_PATH).toBe('/login?redirect=%2Faccount%2Fclaim');
  });

  it('reads back the claim it held until it is forgotten', () => {
    holdClaimForSignIn({ token: 'claim-token', isPassClaim: true });

    expect(readHeldClaim()).toEqual({
      token: 'claim-token',
      isPassClaim: true,
    });
    forgetHeldClaim();
    expect(readHeldClaim()).toBeNull();
  });

  it.each([
    ['not JSON', '{'],
    ['an empty token', JSON.stringify({ token: '', isPassClaim: false })],
    ['a missing kind', JSON.stringify({ token: 'claim-token' })],
    ['a plain string', JSON.stringify('claim-token')],
  ])('ignores a stored value that is %s', (_label, stored) => {
    globalThis.sessionStorage.setItem('account_claim_held', stored);

    expect(readHeldClaim()).toBeNull();
  });

  it('reads nothing when the browser refuses storage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    holdClaimForSignIn({ token: 'claim-token', isPassClaim: false });

    expect(readHeldClaim()).toBeNull();
  });
});
