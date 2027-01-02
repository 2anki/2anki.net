import { AnthropicError, APIError } from '@anthropic-ai/sdk/core/error';
import { APIError as OpenAIAPIError, OpenAIError } from 'openai';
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

interface AnswerStateMarker {
  refusedBeforeAnyAnswer?: boolean;
}

// Both SDKs give an APIError an HTTP status only when the response itself was
// an error, before any stream event. An error event mid-stream, a dropped
// socket and an abort carry no status, so each may have been billed. A
// provider that retried marks what it throws, since an earlier attempt may
// have been billed even when the last one was refused.
export function wasRefusedBeforeAnyAnswer(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const marked = (err as Error & AnswerStateMarker).refusedBeforeAnyAnswer;
  if (marked != null) return marked;
  return (
    (err instanceof APIError || err instanceof OpenAIAPIError) &&
    typeof err.status === 'number'
  );
}

export function markRefusedBeforeAnyAnswer(err: Error): void {
  (err as Error & AnswerStateMarker).refusedBeforeAnyAnswer = true;
}

export function markMayHaveBeenAnswered(err: Error): void {
  (err as Error & AnswerStateMarker).refusedBeforeAnyAnswer = false;
}

export function markClaudeApiError(err: Error): void {
  (err as Error & ClaudeApiErrorMarker).claudeApiError = true;
}

export function carryClaudeApiMarker<T extends Error>(from: unknown, to: T): T {
  if (isClaudeApiError(from)) markClaudeApiError(to);
  return to;
}
