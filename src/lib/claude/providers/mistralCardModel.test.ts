import { vi, type Mock } from 'vitest';

import { createMistralCardModelProvider } from './mistralCardModel';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { isClaudeApiError } from '../../errors/claudeApiError';
import type { CardModelProvider } from './CardModelProvider';
import type { ProviderOutOfCreditAlert } from './providerOutOfCreditAlert';
import {
  OUT_OF_CREDIT_402,
  RATE_LIMITED_429,
  createMistralEdge,
  type MistralEdge,
} from '../../../test/fakes/mistralEdge';

const IMAGE = { data: 'aW1hZ2U=', mediaType: 'image/png' as const };
const API_KEY = 'mistral-test-key-provider';

let edge: MistralEdge;
let alertOutOfCredit: Mock<ProviderOutOfCreditAlert>;
let sleep: Mock<(ms: number) => Promise<void>>;
let provider: CardModelProvider;

beforeEach(() => {
  edge = createMistralEdge();
  alertOutOfCredit = vi
    .fn<ProviderOutOfCreditAlert>()
    .mockResolvedValue(undefined);
  sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
  provider = createMistralCardModelProvider(API_KEY, {
    alertOutOfCredit,
    sleep,
    fetch: edge.fetch,
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const calls: Array<{
  name: string;
  model: string;
  effort: string;
  run: (p: CardModelProvider) => Promise<unknown>;
}> = [
  {
    name: 'writeChunkCards',
    model: 'mistral-large-4-0',
    effort: 'low',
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
    model: 'mistral-large-4-0',
    effort: 'low',
    run: (p) =>
      p.readPdfPage({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
  },
  {
    name: 'convertFile',
    model: 'mistral-large-4-0',
    effort: 'low',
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
    model: 'mistral-large-4-0',
    effort: 'low',
    run: (p) =>
      p.chatTurn({
        systemPrompt: 'Help.',
        turns: [{ role: 'user', content: 'Hi' }],
        maxTokens: 4096,
      }),
  },
  {
    name: 'suggestTags',
    model: 'mistral-small-2603',
    effort: 'none',
    run: (p) =>
      p.suggestTags({ systemPrompt: 'Tag.', prompt: 'Cards', maxTokens: 512 }),
  },
  {
    name: 'designNoteType',
    model: 'mistral-large-4-0',
    effort: 'low',
    run: (p) =>
      p.designNoteType({
        systemPrompt: 'Design.',
        turns: [{ role: 'user', content: 'A vocab card' }],
        maxTokens: 8192,
      }),
  },
  {
    name: 'readPhoto',
    model: 'mistral-large-4-0',
    effort: 'low',
    run: (p) =>
      p.readPhoto({ image: IMAGE, prompt: 'Read it.', maxTokens: 8192 }),
  },
];

const streamedCalls = calls.filter(({ name }) =>
  ['writeChunkCards', 'readPdfPage', 'convertFile', 'chatTurn'].includes(name)
);

async function rejectionOf(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    (reply) => ({ resolvedWith: reply }),
    (error: unknown) => error
  );
}

describe('the Mistral card model provider', () => {
  it('is the mistral provider, writing cards with mistral-large-4-0', () => {
    expect(provider.id).toBe('mistral');
    expect(provider.cardModel).toBe('mistral-large-4-0');
  });

  it.each(calls)(
    '$name posts to the Mistral chat completions endpoint with the key as a bearer token',
    async ({ run }) => {
      edge.answers.push({ text: 'ok' });

      await run(provider);

      expect(edge.urls).toEqual(['https://api.mistral.ai/v1/chat/completions']);
      expect(edge.authorizations).toEqual([`Bearer ${API_KEY}`]);
    }
  );

  it.each(calls)(
    '$name asks $model at reasoning effort $effort',
    async ({ run, model, effort }) => {
      edge.answers.push({ text: 'ok' });

      await run(provider);

      expect(edge.requests[0]).toMatchObject({
        model,
        reasoning_effort: effort,
      });
    }
  );

  it.each(streamedCalls)('$name streams its answer', async ({ run }) => {
    edge.answers.push({ text: 'ok' });

    await run(provider);

    expect(edge.requests[0]).toMatchObject({ stream: true });
  });

  it('sends a chunk as the system prompt, then the document and the job', async () => {
    edge.answers.push({ text: '[]' });
    const onText = vi.fn();

    await provider.writeChunkCards({
      systemPrompt: 'Write cards.',
      documentPart: '<p>Leaves make sugar.</p>',
      jobPart: 'Make two cards.',
      maxTokens: 32768,
      onText,
    });

    expect(edge.requests[0]).toEqual({
      model: 'mistral-large-4-0',
      reasoning_effort: 'low',
      max_tokens: 32768,
      stream: true,
      messages: [
        { role: 'system', content: 'Write cards.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '<p>Leaves make sugar.</p>' },
            { type: 'text', text: 'Make two cards.' },
          ],
        },
      ],
    });
    expect(onText).toHaveBeenCalled();
  });

  it('sends a PDF page as a base64 image before the prompt', async () => {
    edge.answers.push({ text: '[]' });

    await provider.readPdfPage({
      image: IMAGE,
      prompt: 'Read it.',
      maxTokens: 8192,
    });

    expect(edge.requests[0].messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: 'data:image/png;base64,aW1hZ2U=' },
          { type: 'text', text: 'Read it.' },
        ],
      },
    ]);
  });

  it('asks for tags without streaming and without thinking', async () => {
    edge.answers.push({ text: 'biology' });

    await provider.suggestTags({
      systemPrompt: 'Tag.',
      prompt: 'Cards',
      maxTokens: 512,
    });

    expect(edge.requests[0]).toEqual({
      model: 'mistral-small-2603',
      reasoning_effort: 'none',
      max_tokens: 512,
      messages: [
        { role: 'system', content: 'Tag.' },
        { role: 'user', content: 'Cards' },
      ],
    });
  });

  it('reports the answer, the model it asked for and its tokens in the shape the credit meter reads', async () => {
    edge.answers.push({
      text: '[{"q":"a"}]',
      model: 'mistral-large-4-0-25-12',
      usage: { prompt_tokens: 1000, cached_tokens: 300, completion_tokens: 50 },
    });

    const reply = await calls[0].run(provider);

    expect(reply).toEqual({
      text: '[{"q":"a"}]',
      stop: 'end',
      providerStopReason: 'stop',
      model: 'mistral-large-4-0',
      usage: {
        input_tokens: 700,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 300,
      },
    });
  });

  it.each(calls)(
    '$name keeps the thinking out of the answer',
    async ({ run }) => {
      edge.answers.push({
        thinking: 'The user wants cards about leaves.',
        text: '[{"q":"a"}]',
      });

      const reply = await run(provider);

      expect(reply).toMatchObject({ text: '[{"q":"a"}]' });
    }
  );

  it('streams only answer text to chat, never the thinking', async () => {
    edge.answers.push({ thinking: 'Plan the reply.', text: 'Hello there' });
    const onText = vi.fn();

    await provider.chatTurn({
      systemPrompt: 'Help.',
      turns: [{ role: 'user', content: 'Hi' }],
      maxTokens: 4096,
      onText,
    });

    expect(onText.mock.calls).toEqual([['Hello there']]);
  });

  it.each([
    { finishReason: 'length' as const, stop: 'max_tokens' },
    { finishReason: 'model_length' as const, stop: 'max_tokens' },
    { finishReason: 'stop' as const, stop: 'end' },
  ])('maps a $finishReason answer to $stop', async ({ finishReason, stop }) => {
    edge.answers.push({ text: '[{"q"', finishReason });

    const reply = await provider.suggestTags({
      systemPrompt: 'Tag.',
      prompt: 'Cards',
      maxTokens: 512,
    });

    expect(reply).toMatchObject({ stop, providerStopReason: finishReason });
  });

  it.each(calls)(
    '$name fails an answer Mistral ended with an error, as a provider fault',
    async ({ run }) => {
      edge.answers.push({ text: 'half', finishReason: 'error' });

      const error = await rejectionOf(run(provider));

      expect((error as Error).name).toBe('MistralResponseFailedError');
      expect(isClaudeApiError(error)).toBe(true);
    }
  );

  it('forces one of the chat tools and returns the call it made', async () => {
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
      tool_choice: 'any',
      tools: [
        {
          type: 'function',
          function: {
            name: 'make_mcq',
            description: 'Make a question',
            parameters: {
              type: 'object',
              properties: { question: { type: 'string' } },
            },
          },
        },
      ],
    });
    expect(reply.toolCalls).toEqual([
      { name: 'make_mcq', input: { question: 'Why?' } },
    ]);
  });

  it('sends chat attachments as an image and a PDF document, and past answers as text', async () => {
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
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Here they are' }],
        },
      ],
      maxTokens: 4096,
    });

    expect(edge.requests[0].messages).toEqual([
      { role: 'system', content: 'Help.' },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: 'data:image/jpeg;base64,aW1n' },
          {
            type: 'document_url',
            document_url: 'data:application/pdf;base64,cGRm',
          },
          { type: 'text', text: 'Cards from these' },
        ],
      },
      { role: 'assistant', content: 'Here they are' },
    ]);
  });
});

describe('the Mistral provider when a stream stops early', () => {
  it.each(streamedCalls)(
    '$name rejects a stream that closes after some text but before the answer finished',
    async ({ run }) => {
      edge.answers.push(
        {
          text: '[{"deck":"Bio","cards":[{"q":"a"',
          endsAfterFirstDelta: 'closed',
        },
        { text: 'should not be asked' }
      );

      const error = await rejectionOf(run(provider));

      expect((error as Error).name).toBe('MistralResponseUnfinishedError');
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
        { text: 'partial', endsAfterFirstDelta: 'connection_lost' },
        { text: 'should not be asked' }
      );

      const error = await rejectionOf(run(provider));

      expect((error as Error).name).toBe('MistralConnectionError');
      expect(isClaudeApiError(error)).toBe(true);
      expect(provider.isTransientError(error)).toBe(true);
      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  );

  it('retries a connection lost while Mistral was only thinking', async () => {
    edge.answers.push(
      { thinking: 'Plan.', text: '', endsAfterFirstDelta: 'connection_lost' },
      { text: '[]' }
    );

    const reply = await calls[0].run(provider);

    expect(reply).toMatchObject({ text: '[]' });
    expect(edge.requests).toHaveLength(2);
  });
});

describe('the Mistral provider when Mistral refuses a call', () => {
  it.each(calls)(
    '$name out of credit says the provider is unavailable, once, without a retry',
    async ({ run }) => {
      edge.answers.push(OUT_OF_CREDIT_402, { text: 'should not be asked' });

      await expect(run(provider)).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(edge.requests).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(alertOutOfCredit).toHaveBeenCalledWith('mistral');
      expect(console.warn).toHaveBeenCalledWith('[ai-provider] out of credit', {
        provider: 'mistral',
        code: '2308',
      });
    }
  );

  it.each([
    { status: 402, type: 'billing_payment_failure', code: '2302' },
    { status: 402, type: 'billing_api_budget_exhausted', code: '2303' },
    {
      status: 402,
      type: 'billing_customer_monthly_spending_limit_reached',
      code: '2300',
    },
    { status: 402, type: 'billing_spending_limit_reached', code: '2309' },
    { status: 403, type: 'billing_spend_check_denied', code: '2307' },
  ])(
    'treats a $status with code $code as out of credit',
    async ({ status, type, code }) => {
      edge.answers.push({
        status,
        body: { object: 'error', message: 'Limit reached.', type, code },
      });

      await expect(calls[4].run(provider)).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );
      expect(edge.requests).toHaveLength(1);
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

  it('gives up on a rate limit after three attempts with the rate limit error', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);

    const error = await rejectionOf(calls[4].run(provider));

    expect(error).toMatchObject({ name: 'MistralApiError', status: 429 });
    expect(isClaudeApiError(error)).toBe(true);
    expect(edge.requests).toHaveLength(3);
  });

  it.each([
    { status: 400, body: { object: 'error', message: 'Bad.', type: 'x' } },
    { status: 401, body: { detail: 'Invalid API Key' } },
    { status: 422, body: { detail: [{ msg: 'field required' }] } },
  ])('does not retry a $status', async (answer) => {
    edge.answers.push(answer, { text: 'should not be asked' });

    const error = await rejectionOf(calls[4].run(provider));

    expect(error).toMatchObject({
      name: 'MistralApiError',
      status: answer.status,
    });
    expect(isClaudeApiError(error)).toBe(true);
    expect(edge.requests).toHaveLength(1);
  });

  it('retries a 503 and a connection that never opened', async () => {
    const fetchOnce = vi
      .fn<MistralEdge['fetch']>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementation(edge.fetch);
    const flaky = createMistralCardModelProvider(API_KEY, {
      alertOutOfCredit,
      sleep,
      fetch: fetchOnce,
    });
    edge.answers.push(
      {
        status: 503,
        body: { object: 'error', message: 'Not enough capacity' },
      },
      { text: 'tags' }
    );

    const reply = await flaky.suggestTags({
      systemPrompt: 'Tag.',
      prompt: 'Cards',
      maxTokens: 512,
    });

    expect(reply).toMatchObject({ text: 'tags' });
    expect(fetchOnce).toHaveBeenCalledTimes(3);
  });

  it('never puts the key in an error it raises', async () => {
    edge.answers.push({ status: 401, body: { detail: 'Invalid API Key' } });

    const error = await rejectionOf(calls[4].run(provider));

    expect(String((error as Error).message)).not.toContain(API_KEY);
    expect(JSON.stringify(error)).not.toContain(API_KEY);
  });

  it('counts a rate limit as transient and out of credit as not', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);
    const rateLimit = await rejectionOf(calls[4].run(provider));

    expect(provider.isTransientError(rateLimit)).toBe(true);
    expect(provider.isTransientError(new AiProviderUnavailableError())).toBe(
      false
    );
  });
});
