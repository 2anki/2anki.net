import type Anthropic from '@anthropic-ai/sdk';

import { createAnthropicJudge, type JudgeClient } from './judge';
import { SpendCapReachedError, createSpendLedger } from './spendLedger';

const reply = JSON.stringify({
  correctness: 5,
  coverage: 4,
  atomicity: 4,
  frontClarity: 3,
  noHallucination: 5,
  cardShape: 5,
  hallucinatedCards: 0,
  notes: 'Clear cards.',
});

function fakeClient() {
  const create = vi.fn().mockResolvedValue({
    model: 'claude-sonnet-5-20261101',
    content: [{ type: 'text', text: reply }],
    usage: { input_tokens: 1_000, output_tokens: 200 },
  } as unknown as Anthropic.Message);
  return { client: { messages: { create } } as unknown as JudgeClient, create };
}

const request = {
  sourceHtml: '<p>Water boils at 100 °C at sea level.</p>',
  cards: [{ front: 'Boiling point of water?', back: '100 °C', cloze: false }],
};

describe('createAnthropicJudge after a card call was refused', () => {
  it('sends a judge call that still fits both caps', async () => {
    const { client, create } = fakeClient();
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    expect(() => ledger.hold('openai', 3)).toThrow(SpendCapReachedError);
    const judge = createAnthropicJudge(client, ledger);

    const verdict = await judge.score(request);

    expect(verdict.scores.frontClarity).toBe(3);
    expect(create).toHaveBeenCalledTimes(1);
    expect(ledger.spentUsd('anthropic')).toBe(0.004);
  });

  it('refuses a judge call that would pass a cap', async () => {
    const { client, create } = fakeClient();
    const ledger = createSpendLedger({ perProviderUsd: 0.01, totalUsd: 0.01 });
    expect(() => ledger.hold('openai', 1)).toThrow(SpendCapReachedError);
    const judge = createAnthropicJudge(client, ledger);

    await expect(judge.score(request)).rejects.toBeInstanceOf(
      SpendCapReachedError
    );
    expect(create).not.toHaveBeenCalled();
  });
});
