import {
  APIErrorCode,
  APIResponseError,
  RequestTimeoutError,
  UnknownHTTPResponseError,
} from '@notionhq/client';
import axios from 'axios';

import { isRateLimited } from './isRateLimited';
import type { NotionRateLimitCooldown } from './notionTokenCooldown';

export interface WithRetryOptions {
  maxAttempts?: number;
  rateLimitMaxAttempts?: number;
  retryAfterMaxMs?: number;
  baseDelayMs?: number;
  label?: string;
  logPrefix?: string;
  sleepFn?: (ms: number) => Promise<void>;
  beforeWait?: () => Promise<unknown>;
  cooldown?: NotionRateLimitCooldown;
  cooldownMaxWaitMs?: number;
}

const RETRY_AFTER_MAX_MS = 30_000;

export const DEFAULT_COOLDOWN_MAX_WAIT_MS = 5_000;

const RETRYABLE_NOTION_CODES = new Set<string>([
  APIErrorCode.RateLimited,
  APIErrorCode.InternalServerError,
  APIErrorCode.ServiceUnavailable,
  'gateway_timeout',
  APIErrorCode.ServiceOverload,
]);

const RETRYABLE_NETWORK_CODES = new Set<string>([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
]);

// Transient HTTP statuses the Notion client surfaces as UnknownHTTPResponseError
// (no known APIErrorCode) — gateway/upstream blips worth one more attempt.
// 520-524 are Cloudflare's own edge errors in front of Notion (522: Notion's
// origin timed out).
const RETRYABLE_HTTP_STATUSES = new Set<number>([
  429, 500, 502, 503, 504, 520, 521, 522, 523, 524,
]);

function isRetryableAxiosError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }
  if (error.response == null) {
    return true;
  }
  return RETRYABLE_HTTP_STATUSES.has(error.response.status);
}

function isRetryable(error: unknown, depth = 0): boolean {
  if (error instanceof APIResponseError) {
    return RETRYABLE_NOTION_CODES.has(error.code);
  }
  if (RequestTimeoutError.isRequestTimeoutError(error)) {
    return true;
  }
  if (UnknownHTTPResponseError.isUnknownHTTPResponseError(error)) {
    return RETRYABLE_HTTP_STATUSES.has(error.status);
  }
  if (isRetryableAxiosError(error)) {
    return true;
  }
  const code = (error as { code?: string })?.code;
  if (typeof code === 'string' && RETRYABLE_NETWORK_CODES.has(code)) {
    return true;
  }
  // Node's native fetch reports undici failures as a generic
  // TypeError('fetch failed') with the real code on `cause` — a connect
  // timeout sat unretried here for exactly that reason (#4175).
  const cause = (error as { cause?: unknown })?.cause;
  if (cause != null && depth < 2) {
    return isRetryable(cause, depth + 1);
  }
  return false;
}

function describeFailure(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (typeof error.response?.status === 'number') {
      return `status ${error.response.status}`;
    }
    const code = typeof error.code === 'string' ? error.code : '';
    if (/^[A-Z0-9_]+$/.test(code)) {
      return `code ${code}`;
    }
    return 'network error';
  }
  if (error instanceof APIResponseError) {
    return `${error.constructor.name} ${error.code}`;
  }
  if (error instanceof Error) {
    return error.constructor.name;
  }
  return 'unknown';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readRetryAfterHeader(headers: unknown): string | undefined {
  if (headers instanceof Headers) {
    return headers.get('retry-after') ?? undefined;
  }
  return (headers as Record<string, string> | undefined)?.['retry-after'];
}

function readRetryAfter(error: unknown): string | undefined {
  if (!(error instanceof APIResponseError || isRateLimited(error))) {
    return undefined;
  }
  return readRetryAfterHeader(error.headers);
}

function describeAttemptFailure(error: unknown): string {
  const retryAfter = readRetryAfter(error);
  const retryAfterSuffix = retryAfter ? `, retry-after ${retryAfter}` : '';
  return `${describeFailure(error)}${retryAfterSuffix}`;
}

function parseRetryAfterMs(error: unknown, maxMs: number): number | null {
  const raw = readRetryAfter(error);
  if (!raw) {
    return null;
  }
  const seconds = Number.parseInt(raw, 10);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  return Math.min(seconds * 1000, maxMs);
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: WithRetryOptions = {}
): Promise<T> {
  const defaultMaxAttempts = options.maxAttempts ?? 3;
  const rateLimitMaxAttempts =
    options.rateLimitMaxAttempts ?? defaultMaxAttempts;
  const retryAfterMaxMs = options.retryAfterMaxMs ?? RETRY_AFTER_MAX_MS;
  const baseDelayMs = options.baseDelayMs ?? 500;
  const doSleep = options.sleepFn ?? sleep;
  const labelSuffix = options.label ? `:${options.label}` : '';
  const prefix = options.logPrefix ? `${options.logPrefix} ` : '';
  const tag = `${prefix}[withRetry${labelSuffix}]`;
  let maxAttempts = defaultMaxAttempts;
  let cooldownBudgetMs =
    options.cooldownMaxWaitMs ?? DEFAULT_COOLDOWN_MAX_WAIT_MS;

  for (let attempt = 1; ; attempt++) {
    const { cooldown } = options;
    if (
      cooldown != null &&
      cooldownBudgetMs > 0 &&
      cooldown.remainingMs() > 0
    ) {
      await options.beforeWait?.();
      cooldownBudgetMs -= await cooldown.waitUntilClear(cooldownBudgetMs);
    }
    try {
      const result = await operation();
      if (attempt > 1) {
        console.info(`${tag} recovered on attempt ${attempt}/${maxAttempts}`);
      }
      return result;
    } catch (error) {
      maxAttempts = isRateLimited(error)
        ? rateLimitMaxAttempts
        : defaultMaxAttempts;
      if (!isRetryable(error)) {
        throw error;
      }
      const retryAfterMs = parseRetryAfterMs(error, retryAfterMaxMs);
      if (retryAfterMs != null && isRateLimited(error)) {
        options.cooldown?.holdFor(retryAfterMs, tag);
      }
      if (attempt >= maxAttempts) {
        console.warn(
          `${tag} exhausted ${attempt}/${maxAttempts} (${describeAttemptFailure(error)})`
        );
        throw error;
      }
      const jitter = 0.5 + Math.random();
      const delay =
        retryAfterMs ?? Math.floor(baseDelayMs * 2 ** (attempt - 1) * jitter);
      console.warn(
        `${tag} attempt ${attempt}/${maxAttempts} failed (${describeAttemptFailure(error)}); retrying in ${delay}ms`
      );
      await options.beforeWait?.();
      await doSleep(delay);
    }
  }
}
