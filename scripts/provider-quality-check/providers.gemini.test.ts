import { vi } from 'vitest';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));

vi.mock('../../src/services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => email,
}));

import { GoogleGenAI } from '@google/genai';

import { AiProviderUnavailableError } from '../../src/lib/claude/providers/AiProviderUnavailableError';
import type { ChunkCardsRequest } from '../../src/lib/claude/providers/CardModelProvider';
import { __resetProviderOutOfCreditAlertsForTests } from '../../src/lib/claude/providers/providerOutOfCreditAlert';
import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import {
  OUT_OF_CREDIT_402,
  RATE_LIMITED_429,
  createGeminiEdge,
  type GeminiEdge,
} from '../../src/test/fakes/geminiEdge';
import { meterProvider } from './meteredProvider';
import { createQualityCheckGeminiProvider } from './providers';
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

const usage = { promptTokenCount: 400, candidatesTokenCount: 120 };

let edge: GeminiEdge;

const replyCostUsd = () =>
  computeUsageCostUsd(edge.requests[0].model, {
    input_tokens: usage.promptTokenCount,
    output_tokens: usage.candidatesTokenCount,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });

function meteredGemini() {
  const client = new GoogleGenAI({
    apiKey: 'test-gemini-quality-check',
    httpOptions: { fetch: edge.fetch, retryOptions: { attempts: 1 } },
  });
  const provider = createQualityCheckGeminiProvider(client, {
    sleep: () => Promise.resolve(),
  });
  const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
  return { provider, ledger, metered: meterProvider(provider, ledger) };
}

beforeEach(() => {
  edge = createGeminiEdge();
  __resetProviderOutOfCreditAlertsForTests();
  email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the quality check Gemini provider', () => {
  it('records every billed attempt when a retried call succeeds', async () => {
    edge.answers.push(RATE_LIMITED_429, { text: '[]', usage });
    const { provider, ledger, metered } = meteredGemini();

    await metered.provider.writeChunkCards(request);

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    const replyUsd = replyCostUsd();
    expect(edge.requests).toHaveLength(2);
    expect(replyUsd).toBeGreaterThan(0);
    expect(ledger.spentUsd('gemini')).toBeCloseTo(replyUsd + attemptUsd, 10);
    expect(metered.usage().costUsd).toBe(ledger.spentUsd('gemini'));
  });

  it('records one call with no retry at its reply cost', async () => {
    edge.answers.push({ text: '[]', usage });
    const { provider, ledger, metered } = meteredGemini();

    await metered.provider.writeChunkCards(request);

    expect(edge.requests).toHaveLength(1);
    expect(ledger.spentUsd('gemini')).toBeCloseTo(replyCostUsd(), 10);
    expect(ledger.spentUsd('gemini')).toBeLessThan(
      worstCaseCallUsd(provider.cardModel, chars, request.maxTokens)
    );
  });

  it('records a call that failed every attempt at no less than its full hold', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);
    const { provider, ledger, metered } = meteredGemini();

    await expect(metered.provider.writeChunkCards(request)).rejects.toThrow();

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    expect(edge.requests).toHaveLength(3);
    expect(ledger.spentUsd('gemini')).toBeGreaterThanOrEqual(3 * attemptUsd);
    expect(ledger.spentUsd('gemini')).toBe(
      providerCallHoldUsd(
        'gemini',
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
    const { provider, ledger, metered } = meteredGemini();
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
    expect(ledger.spentUsd('gemini')).toBeCloseTo(
      replyCostUsd() + 3 * attemptUsd,
      10
    );
  });

  it('sends no ops email when Gemini is out of credit', async () => {
    edge.answers.push(OUT_OF_CREDIT_402);
    const { metered } = meteredGemini();

    await expect(
      metered.provider.writeChunkCards(request)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);

    expect(edge.requests).toHaveLength(1);
    expect(email.sendOpsAlertEmail).not.toHaveBeenCalled();
  });
});
