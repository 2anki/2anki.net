import crypto from 'crypto';

export const ACCESS_TOKEN_PREFIX = 'mcp_at_';
export const REFRESH_TOKEN_PREFIX = 'mcp_rt_';
export const AUTH_CODE_PREFIX = 'mcp_ac_';

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
export const AUTH_CODE_TTL_SECONDS = 60 * 5;
export const REFRESH_TOKEN_REUSE_GRACE_SECONDS = 60 * 5;

const RANDOM_BYTES = 32;

export function hashSecret(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function generateOpaque(prefix: string): string {
  return prefix + crypto.randomBytes(RANDOM_BYTES).toString('base64url');
}

export function generateAccessToken(): string {
  return generateOpaque(ACCESS_TOKEN_PREFIX);
}

export function generateRefreshToken(): string {
  return generateOpaque(REFRESH_TOKEN_PREFIX);
}

export function generateAuthorizationCode(): string {
  return generateOpaque(AUTH_CODE_PREFIX);
}

export function generateClientId(): string {
  return crypto.randomUUID();
}

// The token family of a code is derived from the code itself, so a replay of
// the code finds the tokens issued from it without storing the link. The hex
// is laid out as an RFC 9562 version 8 UUID for the uuid family_id column.
export function familyIdForAuthorizationCode(codeHash: string): string {
  const hex = crypto
    .createHash('sha256')
    .update(`mcp-token-family:${codeHash}`)
    .digest('hex');
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

export function fingerprint(raw: string): string {
  return hashSecret(raw).slice(0, 12);
}
