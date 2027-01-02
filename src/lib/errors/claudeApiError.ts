import { AnthropicError, APIError } from '@anthropic-ai/sdk/core/error';
import { OpenAIError } from 'openai';
import { ApiError as GeminiApiError } from '@google/genai';

// The Claude and OpenAI SDKs build their message from the raw response body,
// which names the organization, the request id and the rate-limit tier; the
// Gemini SDK puts Google's whole error body, project included, in it. A worker process
// sends errors back as plain data, so the class is lost on the way and the
// marker carries it instead.
export interface ClaudeApiErrorMarker {
  claudeApiError?: boolean;
}

export function isClaudeApiError(err: unknown): boolean {
  if (
    err instanceof AnthropicError ||
    err instanceof OpenAIError ||
    err instanceof GeminiApiError
  ) {
    return true;
  }
  return (
    err instanceof Error &&
    (err as Error & ClaudeApiErrorMarker).claudeApiError === true
  );
}

// The SDK gives an APIError an HTTP status only when the response itself was
// an error, before any stream event. An error event mid-stream has no status,
// and a dropped socket or abort is another class, so both may have been billed.
export function wasRefusedBeforeAnyAnswer(err: unknown): boolean {
  return err instanceof APIError && typeof err.status === 'number';
}

export function markClaudeApiError(err: Error): void {
  (err as Error & ClaudeApiErrorMarker).claudeApiError = true;
}

export function carryClaudeApiMarker<T extends Error>(from: unknown, to: T): T {
  if (isClaudeApiError(from)) markClaudeApiError(to);
  return to;
}
