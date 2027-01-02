import { ApiError } from '@google/genai';

import { markClaudeApiError } from '../../errors/claudeApiError';

// https://ai.google.dev/gemini-api/docs/api-errors: a depleted prepay balance
// is HTTP 402 and is not to be retried. An ordinary rate limit or a daily
// quota is 429 RESOURCE_EXHAUSTED, which the troubleshooting page says to
// retry with backoff, as for 408 and 5xx; 400, 402 and 403 are not retried.
const OUT_OF_CREDIT_STATUS = 402;

const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export class GeminiConnectionError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super('Gemini request failed before an answer arrived');
    this.name = 'GeminiConnectionError';
    this.cause = cause;
    markClaudeApiError(this);
  }
}

export function isGeminiOutOfCredit(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === OUT_OF_CREDIT_STATUS;
}

export function isTransientGeminiError(error: unknown): boolean {
  if (error instanceof GeminiConnectionError) return true;
  if (!(error instanceof ApiError)) return false;
  return TRANSIENT_STATUSES.has(error.status);
}

export function asGeminiError(error: unknown): unknown {
  if (error instanceof ApiError) return error;
  return new GeminiConnectionError(error);
}
