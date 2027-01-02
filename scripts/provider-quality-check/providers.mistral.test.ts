import { vi } from 'vitest';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));

vi.mock('../../src/services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => email,
}));

import type { ChunkCardsRequest } from '../../src/lib/claude/providers/CardModelProvider';
import { AiProviderUnavailableError } from '../../src/lib/claude/providers/AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from '../../src/lib/claude/providers/providerOutOfCreditAlert';
import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import {
  OUT_OF_CREDIT_402,
  RATE_LIMITED_429,
  createMistralEdge,
  type MistralEdge,
} from '../../src/test/fakes/mistralEdge';
import { meterProvider } from './meteredProvider';
import { createQualityCheckMistralProvider } from './providers';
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

const usage = { prompt_tokens: 400, completion_tokens: 120 };

let edge: MistralEdge;

const replyCostUsd = () =>
  computeUsageCostUsd(String(edge.requests[0].model), {
    input_tokens: usage.prompt_tokens,
    output_tokens: usage.completion_tokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });

function meteredMistral() {
  const provider = createQualityCheckMistralProvider('mistral-test-key', {
    fetch: edge.fetch,
    sleep: () => Promise.resolve(),
  });
  const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
  return { provider, ledger, metered: meterProvider(provider, ledger) };
}

beforeEach(() => {
  edge = createMistralEdge();
  email.sendOpsAlertEmail.mockReset();
  __resetProviderOutOfCreditAlertsForTests();
});

describe('the quality check Mistral provider', () => {
  it('records every billed attempt when a retried call succeeds', async () => {
    edge.answers.push(RATE_LIMITED_429, { text: '[]', usage });
    const { provider, ledger, metered } = meteredMistral();

    await metered.provider.writeChunkCards(request);

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    const replyUsd = replyCostUsd();
    expect(edge.requests).toHaveLength(2);
    expect(replyUsd).toBeGreaterThan(0);
    expect(ledger.spentUsd('mistral')).toBeCloseTo(replyUsd + attemptUsd, 10);
    expect(metered.usage().costUsd).toBe(ledger.spentUsd('mistral'));
  });

  it('records one call with no retry at its reply cost', async () => {
    edge.answers.push({ text: '[]', usage });
    const { provider, ledger, metered } = meteredMistral();

    await metered.provider.writeChunkCards(request);

    expect(edge.requests).toHaveLength(1);
    expect(ledger.spentUsd('mistral')).toBeLessThan(
      worstCaseCallUsd(provider.cardModel, chars, request.maxTokens)
    );
  });

  it('records a call that failed every attempt at no less than its full hold', async () => {
    edge.answers.push(RATE_LIMITED_429, RATE_LIMITED_429, RATE_LIMITED_429);
    const { provider, ledger, metered } = meteredMistral();

    await expect(metered.provider.writeChunkCards(request)).rejects.toThrow();

    const attemptUsd = worstCaseCallUsd(
      provider.cardModel,
      chars,
      request.maxTokens
    );
    expect(edge.requests).toHaveLength(3);
    expect(ledger.spentUsd('mistral')).toBeGreaterThanOrEqual(3 * attemptUsd);
    expect(ledger.spentUsd('mistral')).toBe(
      providerCallHoldUsd(
        'mistral',
        provider.cardModel,
        chars,
        request.maxTokens
      )
    );
  });

  it('sends no ops email when the account is out of credit', async () => {
    edge.answers.push(OUT_OF_CREDIT_402);
    const { metered } = meteredMistral();

    await expect(
      metered.provider.writeChunkCards(request)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);

    expect(edge.requests).toHaveLength(1);
    expect(email.sendOpsAlertEmail).not.toHaveBeenCalled();
  });
});
