import { vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { createAnthropicCardModelProvider } from './anthropicCardModel';

interface StreamCall {
  params: Record<string, unknown>;
}

function fakeClient(reply: {
  text?: string;
  stop_reason?: string | null;
  model?: string;
  usage?: Record<string, number> | null;
}) {
  const calls: StreamCall[] = [];
  const textListeners: Array<() => void> = [];
  const message = {
    model: reply.model,
    content: [{ type: 'text', text: reply.text ?? '' }],
    stop_reason:
      reply.stop_reason === undefined ? 'end_turn' : reply.stop_reason,
    usage: reply.usage === undefined ? { input_tokens: 3 } : reply.usage,
  };
  const stream = vi.fn((params: Record<string, unknown>) => {
    calls.push({ params });
    const handle = {
      on: (event: string, listener: () => void) => {
        if (event === 'text') textListeners.push(listener);
        return handle;
      },
      finalMessage: async () => {
        for (const listener of textListeners) listener();
        return message;
      },
    };
    return handle;
  });
  return {
    client: { messages: { stream } } as unknown as Anthropic,
    calls,
  };
}

describe('the Anthropic card model provider', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is the anthropic provider writing cards with Sonnet 5', () => {
    const { client } = fakeClient({});
    const provider = createAnthropicCardModelProvider(client);

    expect(provider.id).toBe('anthropic');
    expect(provider.conversionModel).toBe('claude-sonnet-5');
  });

  it('sends a chunk at low effort with the cache breakpoint on the document part', async () => {
    const { client, calls } = fakeClient({ text: '[]' });
    const provider = createAnthropicCardModelProvider(client);

    await provider.writeChunkCards({
      systemPrompt: 'system',
      documentPart: 'document',
      jobPart: 'job',
      maxTokens: 32768,
      onText: () => undefined,
    });

    expect(calls[0].params).toEqual({
      model: 'claude-sonnet-5',
      max_tokens: 32768,
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: 'system' }],
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'document',
              cache_control: { type: 'ephemeral' },
            },
            { type: 'text', text: 'job' },
          ],
        },
      ],
    });
  });

  it('leaves the job part out of a chunk that has none', async () => {
    const { client, calls } = fakeClient({ text: '[]' });
    const provider = createAnthropicCardModelProvider(client);

    await provider.writeChunkCards({
      systemPrompt: 'system',
      documentPart: 'document',
      jobPart: '',
      maxTokens: 100,
      onText: () => undefined,
    });

    const [message] = calls[0].params.messages as Array<{ content: unknown }>;
    expect(message.content).toEqual([
      { type: 'text', text: 'document', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('tells the caller each time text streams in', async () => {
    const { client } = fakeClient({ text: '[]' });
    const provider = createAnthropicCardModelProvider(client);
    const onText = vi.fn();

    await provider.writeChunkCards({
      systemPrompt: 'system',
      documentPart: 'document',
      jobPart: '',
      maxTokens: 100,
      onText,
    });

    expect(onText).toHaveBeenCalledTimes(1);
  });

  it('sends a PDF page as the image, then the prompt as the cache breakpoint', async () => {
    const { client, calls } = fakeClient({ text: '[]' });
    const provider = createAnthropicCardModelProvider(client);

    await provider.readPdfPage({
      image: { data: 'cGFnZQ==', mediaType: 'image/png' },
      prompt: 'read the page',
      maxTokens: 16384,
    });

    expect(calls[0].params).toEqual({
      model: 'claude-sonnet-5',
      max_tokens: 16384,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'cGFnZQ==',
              },
            },
            {
              type: 'text',
              text: 'read the page',
              cache_control: { type: 'ephemeral' },
            },
          ],
        },
      ],
    });
  });

  it('sends a file conversion with the system prompt as the cache breakpoint', async () => {
    const { client, calls } = fakeClient({ text: '<ul></ul>' });
    const provider = createAnthropicCardModelProvider(client);

    await provider.convertFile({
      systemPrompt: 'convert',
      parts: [{ type: 'text', text: 'notes' }],
      maxTokens: 32768,
    });

    expect(calls[0].params).toEqual({
      model: 'claude-sonnet-5',
      max_tokens: 32768,
      system: [
        { type: 'text', text: 'convert', cache_control: { type: 'ephemeral' } },
      ],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'notes' }] }],
    });
  });

  it('converts files on the model CLAUDE_FILE_CONVERSION_MODEL names', async () => {
    vi.stubEnv('CLAUDE_FILE_CONVERSION_MODEL', 'claude-haiku-4-5');
    const { client, calls } = fakeClient({ text: '<ul></ul>' });
    const provider = createAnthropicCardModelProvider(client);

    await provider.convertFile({
      systemPrompt: 'convert',
      parts: [{ type: 'text', text: 'notes' }],
      maxTokens: 32768,
    });

    expect(calls[0].params.model).toBe('claude-haiku-4-5');
  });

  it.each([
    ['end_turn', 'end'],
    ['stop_sequence', 'end'],
    [null, 'end'],
    ['max_tokens', 'max_tokens'],
    ['refusal', 'refusal'],
  ] as const)(
    'reads stop reason %s as %s and keeps the original',
    async (stopReason, stop) => {
      const { client } = fakeClient({ text: '[]', stop_reason: stopReason });
      const provider = createAnthropicCardModelProvider(client);

      const reply = await provider.readPdfPage({
        image: { data: 'cGFnZQ==', mediaType: 'image/png' },
        prompt: 'read the page',
        maxTokens: 100,
      });

      expect(reply.stop).toBe(stop);
      expect(reply.providerStopReason).toBe(stopReason);
    }
  );

  it('returns the text, model and usage the API answered with', async () => {
    const usage = {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 2,
      cache_read_input_tokens: 1,
    };
    const { client } = fakeClient({
      text: '[{"deck":"D","cards":[]}]',
      model: 'claude-sonnet-5-20260801',
      usage,
    });
    const provider = createAnthropicCardModelProvider(client);

    const reply = await provider.writeChunkCards({
      systemPrompt: 'system',
      documentPart: 'document',
      jobPart: '',
      maxTokens: 100,
      onText: () => undefined,
    });

    expect(reply).toEqual({
      text: '[{"deck":"D","cards":[]}]',
      stop: 'end',
      providerStopReason: 'end_turn',
      model: 'claude-sonnet-5-20260801',
      usage,
    });
  });

  it('reports no usage when the API sent none', async () => {
    const { client } = fakeClient({ text: '[]', usage: null });
    const provider = createAnthropicCardModelProvider(client);

    const reply = await provider.convertFile({
      systemPrompt: 'convert',
      parts: [{ type: 'text', text: 'notes' }],
      maxTokens: 100,
    });

    expect(reply.usage).toBeNull();
  });
});
