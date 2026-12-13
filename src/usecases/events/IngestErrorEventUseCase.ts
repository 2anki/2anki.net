import crypto from 'node:crypto';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';
import { redactPageUrl, redactUrlsInText } from '../../lib/log/redactUrl';

export interface ErrorEventPayload {
  message: string;
  stack?: string | null;
  url?: string | null;
  userAgent?: string | null;
  release?: string | null;
  userId?: number | null;
  context?: Record<string, unknown> | null;
}

export interface IngestErrorEventInput {
  source: 'web' | 'server';
  payload: ErrorEventPayload;
  ipHash: string;
}

const DEDUP_WINDOW_MS = 5 * 60_000;
export const MAX_STORED_TEXT_LENGTH = 10 * 1024;
const CONTEXT_MAX_DEPTH = 5;
const CONTEXT_MAX_ENTRIES = 50;

function redactText(text: string): string {
  return redactUrlsInText(text.slice(0, MAX_STORED_TEXT_LENGTH));
}

function redactContextValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value == null || typeof value !== 'object') return value;
  if (depth >= CONTEXT_MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    return value
      .slice(0, CONTEXT_MAX_ENTRIES)
      .map((entry) => redactContextValue(entry, depth + 1));
  }
  return redactContext(value as Record<string, unknown>, depth + 1);
}

function redactContext(
  context: Record<string, unknown>,
  depth: number
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(context)
      .slice(0, CONTEXT_MAX_ENTRIES)
      .map(([key, value]) => [key, redactContextValue(value, depth)])
  );
}

export class IngestErrorEventUseCase {
  constructor(private readonly repository: IErrorEventRepository) {}

  async execute(
    input: IngestErrorEventInput
  ): Promise<'accepted' | 'duplicate'> {
    const message = redactText(input.payload.message);
    const messageHash = crypto
      .createHash('sha256')
      .update(message)
      .digest('hex');

    const isDuplicate = await this.repository.existsWithinWindow(
      messageHash,
      input.ipHash,
      DEDUP_WINDOW_MS
    );

    if (isDuplicate) {
      return 'duplicate';
    }

    const row: ErrorEventInsert = {
      source: input.source,
      message_hash: messageHash,
      message,
      stack:
        input.payload.stack == null ? null : redactText(input.payload.stack),
      url: input.payload.url == null ? null : redactPageUrl(input.payload.url),
      user_agent: input.payload.userAgent ?? null,
      release: input.payload.release ?? null,
      user_id: input.payload.userId ?? null,
      ip_hash: input.ipHash,
      context:
        input.payload.context == null
          ? null
          : redactContext(input.payload.context, 0),
    };

    await this.repository.insert(row);
    return 'accepted';
  }
}
