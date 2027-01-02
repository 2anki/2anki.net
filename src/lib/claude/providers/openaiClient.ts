import OpenAI from 'openai';

let client: OpenAI | null = null;

// maxRetries 0: the SDK retries every 429, and an out-of-credit 429 must not
// be retried. The provider retries transient errors itself, as the SDK would.
export function getOpenAIClient(): OpenAI {
  if (client == null) {
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0 });
  }
  return client;
}
