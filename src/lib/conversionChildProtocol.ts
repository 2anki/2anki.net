import type { ConversionWorkerRequest } from './conversionRequestTypes';
import { isClaudeApiError, markClaudeApiError } from './errors/claudeApiError';
import type {
  UploadGenerationResult,
  UploadGenerationTask,
} from '../usecases/uploads/uploadGenerationTypes';

// A conversion runs in a forked child process. Messages cross the IPC channel
// with v8 advanced serialization, so Buffers survive but class prototypes do
// not — every payload here is plain data, and results are read for their fields
// (card counts, paths), never their methods, exactly as the thread pool did.

export interface ChildMemorySample {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

export interface SerializedTaskError {
  message: string;
  name?: string;
  code?: string;
  sourceFormat?: 'markdown';
  claudeApiError?: boolean;
}

// The scheduler is payload-agnostic: it routes by taskId and resolves with
// whatever the child returns. Only the child runtime reads the discriminant.
export type ConversionChildTaskPayload =
  | { type: 'conversion'; request: ConversionWorkerRequest }
  | { type: 'upload'; task: UploadGenerationTask }
  | {
      type: 'docx-html';
      data: Buffer;
      maxHtmlChars: number;
    };

export interface NotionHoldMessage {
  kind: 'notion-hold';
  key: string;
  deadline: number;
}

export type ParentToChildMessage =
  | { kind: 'task'; taskId: number; payload: unknown }
  | { kind: 'retire' }
  | NotionHoldMessage;

export type ChildToParentMessage =
  | { kind: 'ready' }
  | { kind: 'progress'; taskId: number; step: string }
  | { kind: 'result'; taskId: number; rssBytes: number; value: unknown }
  | {
      kind: 'error';
      taskId: number;
      rssBytes: number;
      error: SerializedTaskError;
    }
  | { kind: 'heartbeat'; memory: ChildMemorySample }
  | NotionHoldMessage;

export const MAX_SERIALIZED_ERROR_MESSAGE_CHARS = 1_000;

function cappedMessage(message: string): string {
  return message.slice(0, MAX_SERIALIZED_ERROR_MESSAGE_CHARS);
}

export function serializeTaskError(err: unknown): SerializedTaskError {
  if (err instanceof Error) {
    const withCode = err as Error & {
      code?: unknown;
      sourceFormat?: unknown;
    };
    return {
      message: cappedMessage(err.message),
      name: err.name,
      code: typeof withCode.code === 'string' ? withCode.code : undefined,
      sourceFormat:
        withCode.sourceFormat === 'markdown' ? 'markdown' : undefined,
      claudeApiError: isClaudeApiError(err) || undefined,
    };
  }
  return { message: cappedMessage(String(err)) };
}

export function rebuildTaskError(error: SerializedTaskError): Error {
  const rebuilt = new Error(error.message) as Error & {
    code?: string;
    sourceFormat?: 'markdown';
  };
  if (error.name != null) rebuilt.name = error.name;
  if (error.code != null) rebuilt.code = error.code;
  if (error.sourceFormat != null) rebuilt.sourceFormat = error.sourceFormat;
  if (error.claudeApiError === true) markClaudeApiError(rebuilt);
  return rebuilt;
}

export type { UploadGenerationResult };
