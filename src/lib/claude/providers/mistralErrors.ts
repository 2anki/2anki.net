import { markClaudeApiError } from '../../errors/claudeApiError';

export class MistralApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: string | null,
    readonly code: string | null,
    detail: string
  ) {
    super(`Mistral API ${status} ${type ?? code ?? 'error'}: ${detail}`);
    this.name = 'MistralApiError';
    markClaudeApiError(this);
  }
}

export class MistralConnectionError extends Error {
  constructor(cause: unknown) {
    super(
      `Mistral connection failed: ${cause instanceof Error ? cause.name : 'unknown'}`
    );
    this.name = 'MistralConnectionError';
    markClaudeApiError(this);
  }
}

export class MistralResponseFailedError extends Error {
  constructor(reason: string) {
    super(`Mistral response failed: ${reason}`);
    this.name = 'MistralResponseFailedError';
    markClaudeApiError(this);
  }
}

export class MistralResponseUnfinishedError extends Error {
  constructor() {
    super('Mistral response ended before it finished');
    this.name = 'MistralResponseUnfinishedError';
    markClaudeApiError(this);
  }
}

// https://docs.mistral.ai/resources/error-glossary: a billing condition on the
// organization answers 402 ("retrying does not help"), with a billing_* type
// and a 23xx code: 2300 monthly cap, 2302 failed payment, 2303 budget
// exhausted, 2306 no plan, 2308 out of credits, 2309-2313 spending limits,
// 2314 Free-mode chat. The glossary lists 2306 under both 402 and 403 and 2307
// "Billing spend check denied" under 403, so the codes count whatever the
// status. An ordinary rate limit is a 429 with code 1300, type rate_limited.
const BILLING_CODES = new Set([
  '2300',
  '2302',
  '2303',
  '2306',
  '2307',
  '2308',
  '2309',
  '2310',
  '2311',
  '2312',
  '2313',
  '2314',
]);

export function isMistralOutOfCredit(error: MistralApiError): boolean {
  return (
    error.status === 402 ||
    (error.code != null && BILLING_CODES.has(error.code)) ||
    (error.type?.startsWith('billing_') ?? false)
  );
}

export function isTransientMistralError(error: unknown): boolean {
  if (error instanceof MistralConnectionError) return true;
  if (!(error instanceof MistralApiError)) return false;
  if (isMistralOutOfCredit(error)) return false;
  return error.status === 408 || error.status === 429 || error.status >= 500;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
}

function detailOf(body: Record<string, unknown>): string {
  if (typeof body.message === 'string') return body.message;
  if (typeof body.detail === 'string') return body.detail;
  return body.detail == null ? 'no detail' : 'invalid request';
}

function parsedBody(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed != null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function mistralApiErrorOf(
  response: Response
): Promise<MistralApiError> {
  const raw = await response.text().catch(() => '');
  const body = parsedBody(raw);
  return new MistralApiError(
    response.status,
    stringOrNull(body.type),
    stringOrNull(body.code),
    detailOf(body)
  );
}
