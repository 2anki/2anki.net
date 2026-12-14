import { createHmac, timingSafeEqual } from 'node:crypto';

export const CONNECTOR_CLAIM_PARAM = 'claim_uid';
export const CONNECTOR_CLAIM_TTL_SECONDS = 24 * 60 * 60;

const PURPOSE = 'connector-pass-claim:v1';
const SIGNATURE_LENGTH = 22;
const TOKEN = /^([1-9]\d{0,9})\.(\d{1,12})\.([A-Za-z0-9_-]{22})$/;

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${PURPOSE}:${payload}`)
    .digest('base64url')
    .slice(0, SIGNATURE_LENGTH);
}

function epochSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

// Names the account a pass bought from a connector link belongs to. It can
// only direct a payment at that account: it signs nobody in and reads nothing.
export function createConnectorClaim(
  userId: number,
  now: Date = new Date(),
  secret: string | undefined = process.env.SECRET
): string | null {
  if (!secret || !Number.isInteger(userId) || userId <= 0) {
    return null;
  }
  const payload = `${userId}.${epochSeconds(now) + CONNECTOR_CLAIM_TTL_SECONDS}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function readConnectorClaim(
  token: unknown,
  now: Date = new Date(),
  secret: string | undefined = process.env.SECRET
): number | null {
  const match = typeof token === 'string' ? TOKEN.exec(token) : null;
  if (!secret || match == null) {
    return null;
  }
  const [, userId, expires, signature] = match;
  const expected = sign(`${userId}.${expires}`, secret);
  const authentic = timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expected)
  );
  if (!authentic || Number(expires) <= epochSeconds(now)) {
    return null;
  }
  return Number(userId);
}
