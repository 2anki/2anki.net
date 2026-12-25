import type Anthropic from '@anthropic-ai/sdk';
import { vi, type Mock } from 'vitest';

export interface FakeAnthropic {
  client: Anthropic;
  create: Mock;
}

export function fakeAnthropicReturning(content: unknown[]): FakeAnthropic {
  const create = vi.fn().mockResolvedValue({
    content,
    usage: { input_tokens: 5, output_tokens: 5 },
  });
  return {
    client: { messages: { create } } as unknown as Anthropic,
    create,
  };
}

export function fakeAnthropicReplying(text: string): FakeAnthropic {
  return fakeAnthropicReturning([{ type: 'text', text }]);
}

export interface FakeAnthropicStream {
  client: Anthropic;
  stream: Mock;
}

export function fakeAnthropicStreaming(
  content: unknown[]
): FakeAnthropicStream {
  const stream = vi.fn().mockReturnValue({
    on: vi.fn().mockReturnThis(),
    finalMessage: vi.fn().mockResolvedValue({ content }),
  });
  return {
    client: { messages: { stream } } as unknown as Anthropic,
    stream,
  };
}
