import type Anthropic from '@anthropic-ai/sdk';

import { createAnthropicJudge, type JudgeClient } from './judge';
import { createSpendLedger } from './spendLedger';

const reply = JSON.stringify({
  correctness: 5,
  coverage: 5,
  atomicity: 5,
  frontClarity: 5,
  noHallucination: 5,
  cardShape: 5,
  hallucinatedCards: 0,
  notes: 'Fine.',
});

describe('createAnthropicJudge retries', () => {
  it('turns off SDK retries so one hold covers one billed attempt', async () => {
    const create = vi.fn().mockResolvedValue({
      model: 'claude-sonnet-5-20261101',
      content: [{ type: 'text', text: reply }],
      usage: { input_tokens: 1_000, output_tokens: 200 },
    } as unknown as Anthropic.Message);
    const client = { messages: { create } } as unknown as JudgeClient;
    const judge = createAnthropicJudge(
      client,
      createSpendLedger({ perProviderUsd: 2, totalUsd: 5 })
    );

    await judge.score({
      sourceHtml: '<p>The Moon orbits the Earth.</p>',
      cards: [
        { front: 'What orbits the Earth?', back: 'The Moon', cloze: false },
      ],
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][1]).toEqual({ maxRetries: 0 });
  });
});
