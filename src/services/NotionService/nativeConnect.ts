import crypto from 'node:crypto';

export const NATIVE_CONNECT_STATE_TTL_MS = 10 * 60 * 1000;
export const NATIVE_CONNECT_HANDOFF_TTL_MS = 5 * 60 * 1000;
export const NATIVE_CONNECT_MAX_FAILED_COMPLETIONS = 3;
export const NATIVE_CONNECT_MAX_OPEN_ATTEMPTS = 5;
export const NATIVE_CONNECT_MAX_VERIFIER_LENGTH = 512;

const BASE64URL_SHA256 = /^[A-Za-z0-9_-]{43}$/;

export function isNativeConnectChallenge(value: unknown): value is string {
  return typeof value === 'string' && BASE64URL_SHA256.test(value);
}

export function isNativeConnectSecret(value: unknown): value is string {
  return typeof value === 'string' && BASE64URL_SHA256.test(value);
}

export function isNativeConnectVerifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NATIVE_CONNECT_MAX_VERIFIER_LENGTH
  );
}

export function mintNativeConnectSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashNativeConnectSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function challengeForVerifier(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

export function verifierAnswersChallenge(
  verifier: string,
  challenge: string
): boolean {
  const expected = Buffer.from(challenge);
  const received = Buffer.from(challengeForVerifier(verifier));
  return (
    expected.length === received.length &&
    crypto.timingSafeEqual(expected, received)
  );
}
