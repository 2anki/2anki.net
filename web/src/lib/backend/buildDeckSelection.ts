import { post, redirectToLogin } from './api';
import { CONFLICT, NOT_FOUND, TOO_MANY_REQUESTS, UNAUTHORIZED } from './http';

export type DeckSelectionFormat = 'zip' | 'merged';

export interface SelectionDeck {
  key: string;
  name: string;
}

export type MissingDeckReason = 'missing' | 'unreadable';

export interface MissingSelectionDeck extends SelectionDeck {
  reason: MissingDeckReason;
}

export type DeckSelectionResult =
  | {
      kind: 'ready';
      token: string;
      included: SelectionDeck[];
      missing: MissingSelectionDeck[];
    }
  | { kind: 'nothing_to_download'; missing: MissingSelectionDeck[] }
  | { kind: 'too_large'; limitBytes: number; bytes: number }
  | { kind: 'not_found' }
  | { kind: 'already_building' }
  | { kind: 'busy' }
  | { kind: 'error' };

const PAYLOAD_TOO_LARGE = 413;
const UNPROCESSABLE = 422;
const SERVICE_UNAVAILABLE = 503;
const MISSING_REASONS: ReadonlySet<string> = new Set(['missing', 'unreadable']);

type Body = Record<string, unknown>;

function isRecord(value: unknown): value is Body {
  return typeof value === 'object' && value !== null;
}

function decksIn(value: unknown): SelectionDeck[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    isRecord(entry) &&
    typeof entry.key === 'string' &&
    typeof entry.name === 'string'
      ? [{ key: entry.key, name: entry.name }]
      : []
  );
}

function missingIn(value: unknown): MissingSelectionDeck[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.reason !== 'string') return [];
    if (!MISSING_REASONS.has(entry.reason)) return [];
    const [deck] = decksIn([entry]);
    if (deck == null) return [];
    return [{ ...deck, reason: entry.reason as MissingDeckReason }];
  });
}

async function bodyOf(response: Response): Promise<Body> {
  const parsed: unknown = await response.json().catch(() => null);
  return isRecord(parsed) ? parsed : {};
}

function resultFor(status: number, body: Body): DeckSelectionResult {
  switch (status) {
    case NOT_FOUND:
      return { kind: 'not_found' };
    case CONFLICT:
      return { kind: 'already_building' };
    case SERVICE_UNAVAILABLE:
    case TOO_MANY_REQUESTS:
      return { kind: 'busy' };
    case PAYLOAD_TOO_LARGE:
      if (typeof body.limitBytes !== 'number') return { kind: 'error' };
      return {
        kind: 'too_large',
        limitBytes: body.limitBytes,
        bytes: typeof body.bytes === 'number' ? body.bytes : 0,
      };
    case UNPROCESSABLE:
      return { kind: 'nothing_to_download', missing: missingIn(body.missing) };
    default:
      return { kind: 'error' };
  }
}

export async function buildDeckSelection(
  keys: string[],
  format: DeckSelectionFormat
): Promise<DeckSelectionResult> {
  let response: Response;
  try {
    response = await post('/api/download/selection', { keys, format });
  } catch {
    return { kind: 'error' };
  }
  const body = await bodyOf(response);
  if (response.status === UNAUTHORIZED) {
    redirectToLogin();
    return { kind: 'error' };
  }
  if (response.ok) {
    if (typeof body.token !== 'string') return { kind: 'error' };
    return {
      kind: 'ready',
      token: body.token,
      included: decksIn(body.included),
      missing: missingIn(body.missing),
    };
  }
  return resultFor(response.status, body);
}

export function selectionDownloadUrl(token: string): string {
  return `/api/download/selection/${encodeURIComponent(token)}`;
}
