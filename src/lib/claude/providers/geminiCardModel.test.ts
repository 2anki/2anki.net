import { vi, type Mock } from 'vitest';
import { ApiError, GoogleGenAI } from '@google/genai';

import { createGeminiCardModelProvider } from './geminiCardModel';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { isClaudeApiError } from '../../errors/claudeApiError';
import type { CardModelProvider } from './CardModelProvider';
import type { ProviderOutOfCreditAlert } from './providerOutOfCreditAlert';
import {
  OUT_OF_CREDIT_402,
  RATE_LIMITED_429,
  createGeminiEdge,
  type GeminiEdge,
} from '../../../test/fakes/geminiEdge';

const IMAGE = { data: 'aW1hZ2U=', mediaType: 'image/png' as const };

let edge: GeminiEdge;
let alertOutOfCredit: Mock<ProviderOutOfCreditAlert>;
let sleep: Mock<(ms: number) => Promise<void>>;
let provider: CardModelProvider;

beforeEach(() => {
  edge = createGeminiEdge();
  alertOutOfCredit = vi
    .fn<ProviderOutOfCreditAlert>()
    .mockResolvedValue(undefined);
  sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
  const client = new GoogleGenAI({
    apiKey: 'test-gemini-provider',
    httpOptions: { fetch: edge.fetch },
  });
  provider = createGeminiCardModelProvider(client, { alertOutOfCredit, sleep });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const calls: Array<{
  name: string;
  model: string;
  thinkingLevel: string;
  streamed: boolean;
  run: (p: CardModelProvider) => Promise<unknown>;
}> = [
  {
    name: 'writeChunkCards',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'LOW',
    streamed: true,
    run: (p) =>
      p.writeChunkCards({
        systemPrompt: 'Write cards.',
        documentPart: '<p>Leaves make sugar.</p>',
        jobPart: 'Make two cards.',
        maxTokens: 32768,
        onText: () => undefined,
      }),
  },
  {
    name: 'readPdfPage',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'LOW',
    streamed: true,
    run: (p) =>
      p.readPdfPage({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
  },
  {
    name: 'convertFile',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'LOW',
    streamed: true,
    run: (p) =>
      p.convertFile({
        systemPrompt: 'Convert.',
        parts: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'aW1n' },
          },
          { type: 'text', text: 'As HTML.' },
        ],
        maxTokens: 32768,
      }),
  },
  {
    name: 'chatTurn',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'LOW',
    streamed: true,
    run: (p) =>
      p.chatTurn({
        systemPrompt: 'Help.',
        turns: [{ role: 'user', content: 'Hi' }],
        maxTokens: 4096,
      }),
  },
  {
    name: 'suggestTags',
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'MINIMAL',
    streamed: false,
    run: (p) =>
      p.suggestTags({ systemPrompt: 'Tag.', prompt: 'Cards', maxTokens: 512 }),
  },
  {
    name: 'designNoteType',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'LOW',
    streamed: false,
    run: (p) =>
      p.designNoteType({
        systemPrompt: 'Design.',
        turns: [{ role: 'user', content: 'A vocab card' }],
        maxTokens: 8192,
      }),
  },
  {
    name: 'readPhoto',
    model: 'gemini-3.8-flash',
    thinkingLevel: 'LOW',
    streamed: false,
    run: (p) =>
      p.readPhoto({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
  },
];

describe('the Gemini card model provider', () => {
  it('is the gemini provider, writing cards with gemini-3.8-flash', () => {
    expect(provider.id).toBe('gemini');
    expect(provider.cardModel).toBe('gemini-3.8-flash');
  });

  it.each(calls)(
    '$name tells Gemini not to log the request',
    async ({ run }) => {
      edge.answers.push({ text: 'ok' });

      await run(provider);

      expect(edge.requests).toHaveLength(1);
      expect(edge.requests[0].body).toMatchObject({ store: false });
    }
  );

  it.each(calls)(
    '$name asks $model at thinking level $thinkingLevel',
    async ({ run, model, thinkingLevel, streamed }) => {
      edge.answers.push({ text: 'ok' });

      await run(provider);

      expect(edge.requests[0]).toMatchObject({
        model,
        streamed,
        body: { generationConfig: { thinkingConfig: { thinkingLevel } } },
      });
    }
  );

  it('sends a chunk as the system instruction, the document and the job, streamed', async () => {
    edge.answers.push({ text: '[]' });
    const onText = vi.fn();

    await provider.writeChunkCards({
      systemPrompt: 'Write cards.',
      documentPart: '<p>Leaves make sugar.</p>',
      jobPart: 'Make two cards.',
      maxTokens: 32768,
      onText,
    });

    expect(edge.requests[0]).toMatchObject({
      streamed: true,
      body: {
        systemInstruction: { parts: [{ text: 'Write cards.' }] },
        generationConfig: { maxOutputTokens: 32768 },
        contents: [
          {
            role: 'user',
            parts: [
              { text: '<p>Leaves make sugar.</p>' },
              { text: 'Make two cards.' },
            ],
          },
        ],
      },
    });
    expect(onText).toHaveBeenCalled();
  });

  it('reports the answer, the priced model id and its tokens in the shape the credit meter reads', async () => {
    edge.answers.push({
      text: '[{"q":"a"}]',
      thought: 'Thinking about leaves.',
      modelVersion: 'gemini-3.8-flash-001',
      usage: {
        promptTokenCount: 1000,
        cachedContentTokenCount: 300,
        candidatesTokenCount: 50,
        thoughtsTokenCount: 20,
      },
    });

    const reply = await provider.suggestTags({
      systemPrompt: 'Tag.',
      prompt: 'Cards',
      maxTokens: 512,
    });

    expect(reply).toEqual({
      text: '[{"q":"a"}]',
      stop: 'end',
      providerStopReason: 'STOP',
      model: 'gemini-3.5-flash-lite',
      usage: {
        input_tokens: 700,
        output_tokens: 70,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 300,
        output_tokens_details: { thinking_tokens: 20 },
      },
    });
  });

  it('joins a streamed answer and leaves the thinking out', async () => {
    edge.answers.push({
      text: '[{"deck":"Bio","cards":[]}]',
      thought: 'Plan the deck.',
    });

    const reply = await calls[0].run(provider);

    expect(reply).toMatchObject({
      text: '[{"deck":"Bio","cards":[]}]',
      stop: 'end',
      model: 'gemini-3.8-flash',
    });
  });

  it.each([
    {
      answer: { text: '[{"q"', finishReason: 'MAX_TOKENS' },
      stop: 'max_tokens',
    },
    { answer: { text: '', finishReason: 'SAFETY' }, stop: 'refusal' },
    {
      answer: { text: '', finishReason: 'PROHIBITED_CONTENT' },
      stop: 'refusal',
    },
    { answer: { text: '', finishReason: 'RECITATION' }, stop: 'refusal' },
    { answer: { text: 'x', finishReason: 'CONTINUATION' }, stop: 'max_tokens' },
    { answer: { blockReason: 'SAFETY' }, stop: 'refusal' },
  ])(
    'maps $answer.finishReason$answer.blockReason to $stop',
    async ({ answer, stop }) => {
      edge.answers.push(answer);

      const reply = await provider.suggestTags({
        systemPrompt: 'Tag.',
        prompt: 'Cards',
        maxTokens: 512,
      });

      expect(reply).toMatchObject({
        stop,
        providerStopReason: answer.finishReason ?? answer.blockReason,
      });
    }
  );

  it('requires one of the chat tools and returns the call it made', async () => {
    edge.answers.push({
      functionCall: { name: 'make_mcq', args: { question: 'Why?' } },
    });

    const reply = await provider.chatTurn({
      systemPrompt: 'Help.',
      turns: [{ role: 'user', content: 'Quiz me' }],
      maxTokens: 4096,
      requiredTools: [
        {
          name: 'make_mcq',
          description: 'Make a question',
          inputSchema: {
            type: 'object',
            properties: { question: { type: 'string' } },
          },
        },
      ],
    });

    expect(edge.requests[0].body).toMatchObject({
      toolConfig: {
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: ['make_mcq'],
        },
      },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'make_mcq',
              description: 'Make a question',
              parametersJsonSchema: {
                type: 'object',
                properties: { question: { type: 'string' } },
              },
            },
          ],
        },
      ],
    });
    expect(reply.toolCalls).toEqual([
      { name: 'make_mcq', input: { question: 'Why?' } },
    ]);
  });

  it('streams chat text as it arrives', async () => {
    edge.answers.push({ text: 'Hello there' });
    const onText = vi.fn();

    await provider.chatTurn({
      systemPrompt: 'Help.',
      turns: [{ role: 'user', content: 'Hi' }],
      maxTokens: 4096,
      onText,
    });

    expect(onText.mock.calls.length).toBeGreaterThan(1);
    expect(onText.mock.calls.map(([text]) => text).join('')).toBe(
      'Hello there'
    );
  });

  it('sends chat attachments inline, and past answers as model text', async () => {
    edge.answers.push({ text: 'ok' });

    await provider.chatTurn({
      systemPrompt: 'Help.',
      turns: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: 'aW1n',
              },
            },
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: 'cGRm',
              },
            },
            { type: 'text', text: 'Cards from these' },
          ],
        },
        { role: 'assistant', content: 'Here they are' },
      ],
      maxTokens: 4096,
    });

    expect(edge.requests[0].body.contents).toEqual([
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'image/jpeg', data: 'aW1n' } },
          { inlineData: { mimeType: 'application/pdf', data: 'cGRm' } },
          { text: 'Cards from these' },
        ],
      },
      { role: 'model', parts: [{ text: 'Here they are' }] },
    ]);
  });
});

const streamedCalls = calls.filter(({ streamed }) => streamed);

async function rejectionOf(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    (reply) => ({ resolvedWith: reply }),
    (error: unknown) => error
  );
}

describe('the Gemini provider when a stream stops early', () => {
  it.each(streamedCalls)(
    '$name rejects a stream that closes after some text but before a finish reason',
    async ({ run }) => {
      edge.answers.push(
        {
          text: '[{"deck":"Bio","cards":[{"q":"a"',
          endsAfterFirstChunk: 'closed',
        },
        { text: 'should not be asked' }
      );

      const error = await rejectionOf(run(provider));

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).name).toBe('GeminiResponseUnfinishedError');
      expect(isClaudeApiError(error)).toBe(true);
      expect(provider.isTransientError(error)).toBe(false);
      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  );

  it.each(streamedCalls)(
    '$name does not retry a connection lost after text was streamed',
    async ({ run }) => {
      edge.answers.push(
        { text: 'partial', endsAfterFirstChunk: 'connection_lost' },
        { text: 'should not be asked' }
      );

      const error = await rejectionOf(run(provider));

      expect((error as Error).name).toBe('GeminiConnectionError');
      expect(isClaudeApiError(error)).toBe(true);
      expect(provider.isTransientError(error)).toBe(true);
      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  );
});

describe('the Gemini provider when Gemini refuses a call', () => {
  it.each(calls)(
    '$name out of credit says the provider is unavailable, once, without a retry',
    async ({ run }) => {
      edge.answers.push(OUT_OF_CREDIT_402, { text: 'should not be asked' });

      await expect(run(provider)).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(alertOutOfCredit).toHaveBeenCalledWith('gemini');
      expect(console.warn).toHaveBeenCalledWith('[ai-provider] out of credit', {
        provider: 'gemini',
        code: 402,
      });
    }
  );

  it('retries an ordinary rate limit and returns the second answer', async () => {
    edge.answers.push(RATE_LIMITED_429, { text: 'tags' });

    const reply = await calls[4].run(provider);

    expect(reply).toMatchObject({ text: 'tags' });
    expect(edge.requests).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(alertOutOfCredit).not.toHaveBeenCalled();
  });

  it.each(streamedCalls)(
    '$name retries a rate limit before any text was streamed',
    async ({ run }) => {
      edge.answers.push(RATE_LIMITED_429, { text: 'ok' });

      await run(provider);

      expect(edge.requests).toHaveLength(2);
    }
  );

  it('gives up on a rate limit after three attempts with the rate limit error', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);

    const error = await rejectionOf(calls[4].run(provider));

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect(isClaudeApiError(error)).toBe(true);
    expect(edge.requests).toHaveLength(3);
  });

  it('does not retry a bad request', async () => {
    edge.answers.push({
      status: 400,
      error: { code: 400, message: 'Bad.', status: 'INVALID_ARGUMENT' },
    });

    await expect(calls[4].run(provider)).rejects.toBeInstanceOf(ApiError);
    expect(edge.requests).toHaveLength(1);
  });

  it.each([
    { status: 408, transient: true },
    { status: 429, transient: true },
    { status: 500, transient: true },
    { status: 503, transient: true },
    { status: 504, transient: true },
    { status: 400, transient: false },
    { status: 402, transient: false },
    { status: 403, transient: false },
    { status: 404, transient: false },
  ])('counts a $status as transient: $transient', ({ status, transient }) => {
    const error = new ApiError({ message: '{}', status });

    expect(provider.isTransientError(error)).toBe(transient);
    expect(isClaudeApiError(error)).toBe(true);
  });

  it('does not count the provider-unavailable answer as transient', () => {
    expect(provider.isTransientError(new AiProviderUnavailableError())).toBe(
      false
    );
  });
});
