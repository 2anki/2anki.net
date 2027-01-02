import { APIConnectionError, APIError } from 'openai';

// https://developers.openai.com/api/docs/guides/error-codes lists these codes
// for a 429 that means the account has no money left or hit a spending cap,
// and says "the broader error.type can still be insufficient_quota". An
// ordinary rate limit shares the 429 with code rate_limit_exceeded, type
// rate_limit_error or code slow_down, and is worth retrying; these are not.
const OUT_OF_CREDIT_CODES = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
]);

function isOutOfCreditCode(value: unknown): boolean {
  return typeof value === 'string' && OUT_OF_CREDIT_CODES.has(value);
}

export function isOpenAIOutOfCredit(error: unknown): error is APIError {
  if (!(error instanceof APIError)) return false;
  return isOutOfCreditCode(error.type) || isOutOfCreditCode(error.code);
}

export function isOutOfCreditResponseCode(code: unknown): boolean {
  return isOutOfCreditCode(code);
}

export function isTransientOpenAIError(error: unknown): boolean {
  if (error instanceof APIConnectionError) return true;
  if (!(error instanceof APIError)) return false;
  if (isOpenAIOutOfCredit(error)) return false;
  const status = error.status;
  if (typeof status !== 'number') return false;
  return status === 408 || status === 409 || status === 429 || status >= 500;
}
