import crypto from 'node:crypto';

import {
  challengeForVerifier,
  hashNativeConnectSecret,
  isNativeConnectChallenge,
  isNativeConnectSecret,
  isNativeConnectVerifier,
  mintNativeConnectSecret,
  verifierAnswersChallenge,
} from './nativeConnect';
import {
  isNativeOAuthState,
  nativeOAuthState,
  nativeOAuthStateSecret,
} from './nativeOAuthState';

describe('native connect challenge', () => {
  it('is the unpadded base64url SHA-256 of the verifier text', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

    expect(challengeForVerifier(verifier)).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    );
  });

  it('matches what an app computes from the UTF-8 bytes of its verifier', () => {
    const verifier = crypto.randomUUID();
    const appChallenge = crypto
      .createHash('sha256')
      .update(Buffer.from(verifier, 'utf8'))
      .digest('base64')
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');

    expect(verifierAnswersChallenge(verifier, appChallenge)).toBe(true);
  });

  it('rejects a verifier that hashes to another challenge', () => {
    const challenge = challengeForVerifier('the-right-verifier');

    expect(verifierAnswersChallenge('another-verifier', challenge)).toBe(false);
  });

  it.each([
    ['43 base64url characters', 'A'.repeat(41) + '-_', true],
    ['42 characters', 'A'.repeat(42), false],
    ['44 characters', 'A'.repeat(44), false],
    ['padding', `${'A'.repeat(42)}=`, false],
    ['standard base64 characters', `${'A'.repeat(42)}+`, false],
    ['a trailing newline', `${'A'.repeat(43)}\n`, false],
    ['an array', ['A'.repeat(43)], false],
    ['nothing', undefined, false],
  ])('reads %s as a challenge: %s → %s', (_case, value, expected) => {
    expect(isNativeConnectChallenge(value)).toBe(expected);
  });

  it.each([
    ['a short string', 'v', true],
    ['512 characters', 'v'.repeat(512), true],
    ['513 characters', 'v'.repeat(513), false],
    ['an empty string', '', false],
    ['a number', 7, false],
  ])('reads %s as a verifier', (_case, value, expected) => {
    expect(isNativeConnectVerifier(value)).toBe(expected);
  });
});

describe('native connect secrets', () => {
  it('mints 256 random bits as 43 base64url characters, never the same twice', () => {
    const first = mintNativeConnectSecret();
    const second = mintNativeConnectSecret();

    expect(isNativeConnectSecret(first)).toBe(true);
    expect(Buffer.from(first, 'base64url')).toHaveLength(32);
    expect(second).not.toBe(first);
  });

  it('stores a secret as its SHA-256 in hex', () => {
    expect(hashNativeConnectSecret('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('carries the secret in the state after the native: prefix', () => {
    const state = nativeOAuthState('s3cret');

    expect(state).toBe('native:s3cret');
    expect(isNativeOAuthState(state)).toBe(true);
    expect(nativeOAuthStateSecret(state)).toBe('s3cret');
  });

  it('finds no secret in a bare native state', () => {
    expect(nativeOAuthStateSecret('native')).toBeUndefined();
  });
});
