import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';

import type { ChunkCardsRequest } from '../../src/lib/claude/providers/CardModelProvider';
import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import {
  RATE_LIMITED_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../src/test/fakes/openaiEdge';
import { meterProvider } from './meteredProvider';
import {
  createQualityCheckAnthropicProvider,
  createQualityCheckOpenAIProvider,
} from './providers';
import {
  createSpendLedger,
  providerCallHoldUsd,
  worstCaseCallUsd,
} from './spendLedger';

const request: ChunkCardsRequest = {
  systemPrompt: 'Write cards.',
  documentPart: '<p>The heart has four chambers and pumps blood.</p>',
  jobPart: 'Return JSON.',
  maxTokens: 1_000,
  onText: () => undefined,
};

const chars =
  request.systemPrompt.length +
  request.documentPart.length +
  request.jobPart.length;

const usage = { input_tokens: 400, output_tokens: 120 };

let edge: OpenAIEdge;

const replyCostUsd = () =>
  computeUsageCostUsd(String(edge.requests[0].model), {
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });

function meteredOpenAI() {
  const client = new OpenAI({
    apiKey: 'sk-test-quality-check',
    maxRetries: 0,
    fetch: edge.fetch,
  });
  const provider = createQualityCheckOpenAIProvider(client, {
    sleep: () => Promise.resolve(),
  });
  const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
  return { provider, ledger, metered: meterProvider(provider, ledger) };
}

beforeEach(() => {
  edge = createOpenAIEdge();
});

describe('the quality check OpenAI provider', () => {
  it('records every billed attempt when a retried call succeeds', async () => {
    edge.answers.push(RATE_LIMITED_429, { text: '[]', usage });
    const { provider, ledger, metered } = meteredOpenAI();

    await metered.provider.writeChunkCards(request);

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    const replyUsd = replyCostUsd();
    expect(edge.requests).toHaveLength(2);
    expect(replyUsd).toBeGreaterThan(0);
    expect(ledger.spentUsd('openai')).toBeCloseTo(replyUsd + attemptUsd, 10);
    expect(metered.usage().costUsd).toBe(ledger.spentUsd('openai'));
  });

  it('records one call with no retry at its reply cost', async () => {
    edge.answers.push({ text: '[]', usage });
    const { provider, ledger, metered } = meteredOpenAI();

    await metered.provider.writeChunkCards(request);

    expect(edge.requests).toHaveLength(1);
    expect(ledger.spentUsd('openai')).toBeLessThan(
      worstCaseCallUsd(provider.cardModel, chars, request.maxTokens)
    );
  });

  it('records a call that failed every attempt at no less than its full hold', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);
    const { provider, ledger, metered } = meteredOpenAI();

    await expect(metered.provider.writeChunkCards(request)).rejects.toThrow();

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    expect(edge.requests).toHaveLength(3);
    expect(ledger.spentUsd('openai')).toBeGreaterThanOrEqual(3 * attemptUsd);
    expect(ledger.spentUsd('openai')).toBe(
      providerCallHoldUsd(
        'openai',
        provider.cardModel,
        chars,
        request.maxTokens
      )
    );
  });

  it('records more sends than the hold covered', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429, {
      text: '[]',
      usage,
    });
    const { provider, ledger, metered } = meteredOpenAI();
    const inner = provider.writeChunkCards.bind(provider);
    provider.writeChunkCards = async (chunk) => {
      await inner(chunk).catch(() => undefined);
      return inner(chunk);
    };

    await metered.provider.writeChunkCards(request);

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    expect(edge.requests).toHaveLength(4);
    expect(ledger.spentUsd('openai')).toBeCloseTo(
      replyCostUsd() + 3 * attemptUsd,
      10
    );
  });
});

describe('the quality check Anthropic provider', () => {
  it('sends one request when the API fails, with SDK retries off', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'api_error', message: 'Internal server error' },
          }),
          { status: 500, headers: { 'content-type': 'application/json' } }
        )
      )
    );
    const client = new Anthropic({ apiKey: 'sk-ant-test-quality', fetch });
    const provider = createQualityCheckAnthropicProvider(client);

    await expect(provider.writeChunkCards(request)).rejects.toBeInstanceOf(
      Anthropic.InternalServerError
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(client.maxRetries).toBe(2);
  });
});
