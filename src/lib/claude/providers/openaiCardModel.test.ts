import { vi, type Mock } from 'vitest';
import OpenAI from 'openai';

import { OPENAI_CARD_INSTRUCTIONS } from './openaiCardInstructions';
import { createOpenAICardModelProvider } from './openaiCardModel';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { isClaudeApiError } from '../../errors/claudeApiError';
import type { CardModelProvider } from './CardModelProvider';
import type { ProviderOutOfCreditAlert } from './providerOutOfCreditAlert';
import {
  OUT_OF_CREDIT_429,
  RATE_LIMITED_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';

const IMAGE = { data: 'aW1hZ2U=', mediaType: 'image/png' as const };

let edge: OpenAIEdge;
let alertOutOfCredit: Mock<ProviderOutOfCreditAlert>;
let sleep: Mock<(ms: number) => Promise<void>>;
let provider: CardModelProvider;

beforeEach(() => {
  edge = createOpenAIEdge();
  alertOutOfCredit = vi
    .fn<ProviderOutOfCreditAlert>()
    .mockResolvedValue(undefined);
  sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
  const client = new OpenAI({
    apiKey: 'sk-test-openai-provider',
    maxRetries: 0,
    fetch: edge.fetch,
  });
  provider = createOpenAICardModelProvider(client, { alertOutOfCredit, sleep });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const calls: Array<{
  name: string;
  model: string;
  run: (p: CardModelProvider) => Promise<unknown>;
}> = [
  {
    name: 'writeChunkCards',
    model: 'gpt-6.2-sol',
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
    model: 'gpt-6.2-sol',
    run: (p) =>
      p.readPdfPage({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
  },
  {
    name: 'convertFile',
    model: 'gpt-6.2-sol',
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
    model: 'gpt-6.2-sol',
    run: (p) =>
      p.chatTurn({
        systemPrompt: 'Help.',
        turns: [{ role: 'user', content: 'Hi' }],
        maxTokens: 4096,
      }),
  },
  {
    name: 'suggestTags',
    model: 'gpt-6-luna',
    run: (p) =>
      p.suggestTags({ systemPrompt: 'Tag.', prompt: 'Cards', maxTokens: 512 }),
  },
  {
    name: 'designNoteType',
    model: 'gpt-6.2-sol',
    run: (p) =>
      p.designNoteType({
        systemPrompt: 'Design.',
        turns: [{ role: 'user', content: 'A vocab card' }],
        maxTokens: 8192,
      }),
  },
  {
    name: 'readPhoto',
    model: 'gpt-6.2-sol',
    run: (p) =>
      p.readPhoto({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
  },
];

describe('the OpenAI card model provider', () => {
  it('is the openai provider, writing cards with gpt-6.2-sol', () => {
    expect(provider.id).toBe('openai');
    expect(provider.cardModel).toBe('gpt-6.2-sol');
  });

  it.each(calls)(
    '$name tells OpenAI not to store the request',
    async ({ run }) => {
      edge.answers.push({ text: 'ok' });

      await run(provider);

      expect(edge.requests).toHaveLength(1);
      expect(edge.requests[0]).toMatchObject({ store: false });
    }
  );

  it.each(calls)('$name asks $model at low effort', async ({ run, model }) => {
    edge.answers.push({ text: 'ok' });

    await run(provider);

    expect(edge.requests[0]).toMatchObject({
      model,
      reasoning: { effort: 'low' },
    });
  });

  it('sends a chunk as the system prompt, the document and the job, streamed', async () => {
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
      instructions: `Write cards.\n\n${OPENAI_CARD_INSTRUCTIONS}`,
      max_output_tokens: 32768,
      stream: true,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: '<p>Leaves make sugar.</p>' },
            { type: 'input_text', text: 'Make two cards.' },
          ],
        },
      ],
    });
    expect(onText).toHaveBeenCalled();
  });

  it('reports the answer, its model and its tokens in the shape the credit meter reads', async () => {
    edge.answers.push({
      text: '[{"q":"a"}]',
      model: 'gpt-6.2-sol-2026-11-05',
      usage: {
        input_tokens: 1000,
        cached_tokens: 300,
        cache_write_tokens: 200,
        output_tokens: 50,
        reasoning_tokens: 20,
      },
    });

    const reply = await calls[0].run(provider);

    expect(reply).toEqual({
      text: '[{"q":"a"}]',
      stop: 'end',
      providerStopReason: 'completed',
      model: 'gpt-6.2-sol-2026-11-05',
      usage: {
        input_tokens: 500,
        output_tokens: 50,
        cache_creation_input_tokens: 200,
        cache_read_input_tokens: 300,
        output_tokens_details: { thinking_tokens: 20 },
      },
    });
  });

  it.each([
    {
      answer: { text: '[{"q"', incomplete: 'max_output_tokens' as const },
      stop: 'max_tokens',
      providerStopReason: 'max_output_tokens',
    },
    {
      answer: { text: '', incomplete: 'content_filter' as const },
      stop: 'refusal',
      providerStopReason: 'content_filter',
    },
    {
      answer: { refusal: 'I cannot help with that.' },
      stop: 'refusal',
      providerStopReason: 'refusal',
    },
  ])(
    'maps a $providerStopReason answer to $stop',
    async ({ answer, stop, providerStopReason }) => {
      edge.answers.push(answer);

      const reply = await provider.suggestTags({
        systemPrompt: 'Tag.',
        prompt: 'Cards',
        maxTokens: 512,
      });

      expect(reply).toMatchObject({ stop, providerStopReason });
    }
  );

  it('requires one of the chat tools and returns the call it made', async () => {
    edge.answers.push({
      toolCall: { name: 'make_mcq', arguments: '{"question":"Why?"}' },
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

    expect(edge.requests[0]).toMatchObject({
      tool_choice: 'required',
      tools: [
        {
          type: 'function',
          name: 'make_mcq',
          description: 'Make a question',
          parameters: {
            type: 'object',
            properties: { question: { type: 'string' } },
          },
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

    expect(onText).toHaveBeenCalledWith('Hello there');
  });

  it('sends chat attachments as an image and a PDF file, and past answers as text', async () => {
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

    expect(edge.requests[0].input).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'input_image',
            detail: 'auto',
            image_url: 'data:image/jpeg;base64,aW1n',
          },
          {
            type: 'input_file',
            filename: 'document.pdf',
            file_data: 'data:application/pdf;base64,cGRm',
          },
          { type: 'input_text', text: 'Cards from these' },
        ],
      },
      { role: 'assistant', content: 'Here they are' },
    ]);
  });
});

const streamedCalls = calls.filter(({ name }) =>
  ['writeChunkCards', 'readPdfPage', 'convertFile', 'chatTurn'].includes(name)
);

async function rejectionOf(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    (reply) => ({ resolvedWith: reply }),
    (error: unknown) => error
  );
}

describe('the OpenAI provider when a stream stops early', () => {
  it.each(streamedCalls)(
    '$name rejects a stream that closes after some text but before the response finished',
    async ({ run }) => {
      edge.answers.push(
        {
          text: '[{"deck":"Bio","cards":[{"q":"a"',
          endsAfterFirstDelta: 'closed',
        },
        { text: 'should not be asked' }
      );

      const error = await rejectionOf(run(provider));

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).name).toBe('OpenAIResponseUnfinishedError');
      expect(isClaudeApiError(error)).toBe(true);
      expect(provider.isTransientError(error)).toBe(false);
      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  );

  it('streams the chat text it got, then rejects instead of finishing the turn', async () => {
    edge.answers.push({ text: 'Half an ans', endsAfterFirstDelta: 'closed' });
    const onText = vi.fn();

    const error = await rejectionOf(
      provider.chatTurn({
        systemPrompt: 'Help.',
        turns: [{ role: 'user', content: 'Hi' }],
        maxTokens: 4096,
        onText,
      })
    );

    expect(onText).toHaveBeenCalledWith('Half an ans');
    expect((error as Error).name).toBe('OpenAIResponseUnfinishedError');
  });

  it.each(streamedCalls)(
    '$name does not retry a connection lost after text was streamed',
    async ({ run }) => {
      edge.answers.push(
        { text: 'partial', endsAfterFirstDelta: 'connection_lost' },
        { text: 'should not be asked' }
      );

      const error = await rejectionOf(run(provider));

      expect(error).toBeInstanceOf(OpenAI.APIConnectionError);
      expect(provider.isTransientError(error)).toBe(true);
      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  );
});

describe('the OpenAI provider when OpenAI refuses a call', () => {
  it.each(calls)(
    '$name out of credit says the provider is unavailable, once, without a retry',
    async ({ run }) => {
      edge.answers.push(OUT_OF_CREDIT_429, { text: 'should not be asked' });

      await expect(run(provider)).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(alertOutOfCredit).toHaveBeenCalledWith('openai');
      expect(console.warn).toHaveBeenCalledWith('[ai-provider] out of credit', {
        provider: 'openai',
        code: 'insufficient_quota',
      });
    }
  );

  it.each([
    'credit_balance_exhausted',
    'organization_spend_limit_exceeded',
    'project_spend_limit_exceeded',
    'api_key_spend_limit_exceeded',
    'organization_usage_limit_exceeded',
  ])('treats a 429 with code %s as out of credit', async (code) => {
    edge.answers.push({
      status: 429,
      error: { message: 'Limit reached.', type: 'insufficient_quota', code },
    });

    await expect(calls[4].run(provider)).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );
    expect(edge.requests).toHaveLength(1);
  });

  it('retries an ordinary rate limit and returns the second answer', async () => {
    edge.answers.push(RATE_LIMITED_429, { text: 'tags' });

    const reply = await calls[4].run(provider);

    expect(reply).toMatchObject({ text: 'tags' });
    expect(edge.requests).toHaveLength(2);
    expect(alertOutOfCredit).not.toHaveBeenCalled();
  });

  it('gives up on a rate limit after three attempts with the rate limit error', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);

    await expect(calls[4].run(provider)).rejects.toBeInstanceOf(
      OpenAI.RateLimitError
    );
    expect(edge.requests).toHaveLength(3);
  });

  it('does not retry a bad request', async () => {
    edge.answers.push({
      status: 400,
      error: { message: 'Bad.', type: 'invalid_request_error', code: null },
    });

    await expect(calls[4].run(provider)).rejects.toBeInstanceOf(
      OpenAI.BadRequestError
    );
    expect(edge.requests).toHaveLength(1);
  });

  it('counts a rate limit as transient and out of credit as not', () => {
    const headers = new Headers();
    const rateLimit = OpenAI.APIError.generate(
      429,
      { error: RATE_LIMITED_429.error },
      undefined,
      headers
    );
    const outOfCredit = OpenAI.APIError.generate(
      429,
      { error: OUT_OF_CREDIT_429.error },
      undefined,
      headers
    );

    expect(provider.isTransientError(rateLimit)).toBe(true);
    expect(provider.isTransientError(outOfCredit)).toBe(false);
    expect(provider.isTransientError(new AiProviderUnavailableError())).toBe(
      false
    );
  });
});
