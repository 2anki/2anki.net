import { vi } from 'vitest';

import {
  createOpenAIEdge,
  type FakeOpenAIAnswer,
  type FakeOpenAIError,
  type OpenAIEdge,
} from './openaiEdge';

export const REJECTED_400: FakeOpenAIError = {
  status: 400,
  error: {
    message: 'The fake edge answers no cards.',
    type: 'invalid_request_error',
    code: null,
  },
};

export interface ProviderRequests {
  openai: OpenAIEdge;
  elsewhere: string[];
}

const networkFetch = globalThis.fetch;

let current: ProviderRequests = { openai: createOpenAIEdge(), elsewhere: [] };

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('http://127.0.0.1:')) return networkFetch(input, init);
  if (url.startsWith('https://api.openai.com/')) {
    return current.openai.fetch(input, init);
  }
  current.elsewhere.push(url);
  return new Response('{}', { status: 500 });
}

export function captureProviderRequests(
  ...answers: FakeOpenAIAnswer[]
): ProviderRequests {
  const openai = createOpenAIEdge();
  openai.answers.push(...answers);
  current = { openai, elsewhere: [] };
  vi.stubGlobal('fetch', routedFetch);
  return current;
}
