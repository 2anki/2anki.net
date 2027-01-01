import { vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { createAnthropicCardModelProvider } from './anthropicCardModel';
import type { ModelTool } from './CardModelProvider';

interface FakeAnswer {
  content: unknown[];
  stop_reason?: string | null;
  model?: string;
  usage?: Record<string, unknown>;
}

function fakeClient(answer: FakeAnswer) {
  const message = {
    model: answer.model ?? 'claude-sonnet-5',
    content: answer.content,
    stop_reason:
      answer.stop_reason === undefined ? 'end_turn' : answer.stop_reason,
    usage: answer.usage ?? { input_tokens: 3, output_tokens: 2 },
  };
  const textListeners: Array<(delta: string) => void> = [];
  const on = vi.fn((event: string, listener: (delta: string) => void) => {
    if (event === 'text') textListeners.push(listener);
    return handle;
  });
  const handle = {
    on,
    finalMessage: async () => {
      for (const listener of textListeners) listener('streamed');
      return message;
    },
  };
  const stream = vi.fn(() => handle);
  const create = vi.fn(async () => message);
  return {
    client: { messages: { stream, create } } as unknown as Anthropic,
    stream,
    create,
    on,
  };
}

const QUIZ_TOOL: ModelTool = {
  name: 'emit_quiz',
  description: 'Emit a quiz',
  inputSchema: {
    type: 'object',
    properties: { cards: { type: 'array' } },
    required: ['cards'],
  },
};

describe('the Anthropic provider for chat, tagging, note types and photos', () => {
  it('streams a chat turn on Sonnet 5 with the system prompt as the cache breakpoint', async () => {
    const { client, stream } = fakeClient({
      content: [{ type: 'text', text: 'Hi' }],
    });
    const provider = createAnthropicCardModelProvider(client);

    await provider.chatTurn({
      systemPrompt: 'be brief',
      turns: [
        { role: 'user', content: 'earlier' },
        { role: 'assistant', content: 'reply' },
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'aQ==' },
            },
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: 'cA==',
              },
            },
            { type: 'text', text: 'now' },
          ],
        },
      ],
      maxTokens: 8192,
    });

    expect(stream).toHaveBeenCalledWith({
      model: 'claude-sonnet-5',
      max_tokens: 8192,
      system: [
        {
          type: 'text',
          text: 'be brief',
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [
        { role: 'user', content: 'earlier' },
        { role: 'assistant', content: 'reply' },
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'aQ==' },
            },
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: 'cA==',
              },
            },
            { type: 'text', text: 'now' },
          ],
        },
      ],
    });
  });

  it('makes a chat turn with required tools call one of them', async () => {
    const { client, stream } = fakeClient({ content: [] });
    const provider = createAnthropicCardModelProvider(client);

    await provider.chatTurn({
      systemPrompt: 'quiz',
      turns: [{ role: 'user', content: 'quiz me' }],
      maxTokens: 16384,
      requiredTools: [QUIZ_TOOL],
    });

    expect(stream).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: [
          {
            name: 'emit_quiz',
            description: 'Emit a quiz',
            input_schema: QUIZ_TOOL.inputSchema,
          },
        ],
        tool_choice: { type: 'any' },
      })
    );
  });

  it('passes each streamed piece of chat text to the caller', async () => {
    const { client } = fakeClient({ content: [{ type: 'text', text: 'Hi' }] });
    const provider = createAnthropicCardModelProvider(client);
    const onText = vi.fn();

    await provider.chatTurn({
      systemPrompt: 'be brief',
      turns: [{ role: 'user', content: 'hello' }],
      maxTokens: 8192,
      onText,
    });

    expect(onText).toHaveBeenCalledWith('streamed');
  });

  it('returns the chat text and the tool calls the model made', async () => {
    const usage = { input_tokens: 9, output_tokens: 4 };
    const { client } = fakeClient({
      content: [
        { type: 'text', text: 'Here ' },
        { type: 'tool_use', id: 't1', name: 'emit_quiz', input: { cards: [] } },
        { type: 'text', text: 'you go' },
      ],
      stop_reason: 'tool_use',
      model: 'claude-sonnet-5-20260801',
      usage,
    });
    const provider = createAnthropicCardModelProvider(client);

    const reply = await provider.chatTurn({
      systemPrompt: 'quiz',
      turns: [{ role: 'user', content: 'quiz me' }],
      maxTokens: 16384,
      requiredTools: [QUIZ_TOOL],
    });

    expect(reply).toEqual({
      text: 'Here you go',
      stop: 'end',
      providerStopReason: 'tool_use',
      model: 'claude-sonnet-5-20260801',
      usage,
      toolCalls: [{ name: 'emit_quiz', input: { cards: [] } }],
    });
  });

  it('asks Haiku 4.5 for tags with the system prompt as the cache breakpoint', async () => {
    const { client, create } = fakeClient({
      content: [{ type: 'text', text: '[["biology"]]' }],
    });
    const provider = createAnthropicCardModelProvider(client);

    const reply = await provider.suggestTags({
      systemPrompt: 'tag cards',
      prompt: 'Tag these 1 cards',
      maxTokens: 1024,
    });

    expect(create).toHaveBeenCalledWith({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      system: [
        {
          type: 'text',
          text: 'tag cards',
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [{ role: 'user', content: 'Tag these 1 cards' }],
    });
    expect(reply.text).toBe('[["biology"]]');
  });

  it('designs a note type on Sonnet 5 from the whole conversation', async () => {
    const { client, create } = fakeClient({
      content: [{ type: 'text', text: '{}' }],
    });
    const provider = createAnthropicCardModelProvider(client);

    await provider.designNoteType({
      systemPrompt: 'design',
      turns: [
        { role: 'user', content: 'a card' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'bigger' },
      ],
      maxTokens: 8192,
    });

    expect(create).toHaveBeenCalledWith({
      model: 'claude-sonnet-5',
      max_tokens: 8192,
      system: [
        { type: 'text', text: 'design', cache_control: { type: 'ephemeral' } },
      ],
      messages: [
        { role: 'user', content: 'a card' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'bigger' },
      ],
    });
  });

  it('reads a photo on Sonnet 5 as the image, then the prompt', async () => {
    const { client, create } = fakeClient({
      content: [{ type: 'text', text: '[]' }],
      stop_reason: 'max_tokens',
    });
    const provider = createAnthropicCardModelProvider(client);

    const reply = await provider.readPhoto({
      image: { data: 'cGhvdG8=', mediaType: 'image/jpeg' },
      prompt: 'make cards',
      maxTokens: 8192,
    });

    expect(create).toHaveBeenCalledWith({
      model: 'claude-sonnet-5',
      max_tokens: 8192,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: 'cGhvdG8=',
              },
            },
            { type: 'text', text: 'make cards' },
          ],
        },
      ],
    });
    expect(reply.stop).toBe('max_tokens');
  });
});
