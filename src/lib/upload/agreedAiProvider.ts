// The AI company whose name the page showed when the person agreed to send the
// file. Older pages, the native app and the connector send nothing. The server
// fills it in, and it stays with the card options so a queued job and a restart
// know it.
export const AGREED_AI_PROVIDER_FIELD = 'ai-provider';

export function takeAgreedAiProvider(body: unknown): unknown {
  if (body == null || typeof body !== 'object') return undefined;
  const fields = body as Record<string, unknown>;
  const agreed = fields[AGREED_AI_PROVIDER_FIELD];
  delete fields[AGREED_AI_PROVIDER_FIELD];
  return agreed;
}

export function withUploadAiOff<T extends Record<string, unknown>>(
  options: T
): T {
  return {
    ...options,
    'claude-ai-flashcards': 'false',
    'image-quiz-html-to-anki': 'false',
  };
}
