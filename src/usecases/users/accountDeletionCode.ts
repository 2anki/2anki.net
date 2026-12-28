import crypto from 'node:crypto';

import hmacToken from '../../lib/misc/hmacToken';

const CODE_SPACE = 1_000_000;

export const ACCOUNT_DELETION_CODE_PATTERN = /^\d{6}$/;

export function newAccountDeletionCode(): string {
  return String(crypto.randomInt(0, CODE_SPACE)).padStart(6, '0');
}

export function accountDeletionCodeHash(userId: number, code: string): string {
  return hmacToken(`account-deletion:${userId}:${code}`);
}
