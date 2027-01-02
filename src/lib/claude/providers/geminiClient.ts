import { GoogleGenAI } from '@google/genai';

const REQUEST_TIMEOUT_MS = 10 * 60_000;

let client: GoogleGenAI | null = null;

// One attempt: with retries on, the SDK retries every 429 and the provider
// retries transient errors itself, never after text has streamed. The
// timeout matches the Anthropic and OpenAI SDK default; the Gemini SDK has none.
export function getGeminiClient(): GoogleGenAI {
  if (client == null) {
    client = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        retryOptions: { attempts: 1 },
        timeout: REQUEST_TIMEOUT_MS,
      },
    });
  }
  return client;
}
