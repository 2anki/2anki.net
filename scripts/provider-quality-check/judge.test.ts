import type Anthropic from '@anthropic-ai/sdk';

import {
  JUDGE_MAX_TOKENS,
  JUDGE_SYSTEM_PROMPT,
  JudgeReplyError,
  buildJudgeMessage,
  createAnthropicJudge,
  parseJudgeReply,
  type JudgeClient,
} from './judge';
import {
  SpendCapReachedError,
  createSpendLedger,
  worstCaseCallUsd,
} from './spendLedger';

const goodReply = JSON.stringify({
  correctness: 5,
  coverage: 4,
  atomicity: 4,
  frontClarity: 3,
  noHallucination: 5,
  cardShape: 5,
  hallucinatedCards: 0,
  notes: 'Clear cards.',
});

function fakeClient(text: string) {
  const create = vi.fn().mockResolvedValue({
    model: 'claude-sonnet-5-20261101',
    content: [{ type: 'text', text }],
    usage: { input_tokens: 1_000, output_tokens: 200 },
  } as unknown as Anthropic.Message);
  return { client: { messages: { create } } as unknown as JudgeClient, create };
}

const request = {
  sourceHtml: '<p>Water boils at 100 °C at sea level.</p>',
  cards: [{ front: 'Boiling point of water?', back: '100 °C', cloze: false }],
};

describe('parseJudgeReply', () => {
  it('reads the scores out of a reply with text around the JSON', () => {
    expect(parseJudgeReply(`Here you go:\n${goodReply}\n`)).toEqual({
      scores: {
        correctness: 5,
        coverage: 4,
        atomicity: 4,
        frontClarity: 3,
        noHallucination: 5,
        cardShape: 5,
      },
      hallucinatedCards: 0,
      notes: 'Clear cards.',
    });
  });

  it.each([
    ['no JSON', 'I cannot grade this.'],
    ['a missing criterion', JSON.stringify({ correctness: 5 })],
    ['a score out of range', goodReply.replace('"coverage":4', '"coverage":6')],
    ['a fractional score', goodReply.replace('"coverage":4', '"coverage":4.5')],
    [
      'a negative count',
      goodReply.replace('"hallucinatedCards":0', '"hallucinatedCards":-1'),
    ],
  ])('refuses %s', (_case, text) => {
    expect(() => parseJudgeReply(text)).toThrow(JudgeReplyError);
  });
});

describe('createAnthropicJudge', () => {
  it('sends only the source and the cards, and records the model that answered', async () => {
    const { client, create } = fakeClient(goodReply);
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    const judge = createAnthropicJudge(client, ledger);

    const verdict = await judge.score(request);

    expect(verdict.scores.frontClarity).toBe(3);
    const sent = create.mock.calls[0][0];
    expect(sent).toMatchObject({
      model: 'claude-sonnet-5',
      max_tokens: JUDGE_MAX_TOKENS,
    });
    const body = JSON.stringify(sent.messages);
    expect(body).toContain('Boiling point of water?');
    expect(body).not.toMatch(/anthropic|openai|gemini|mistral/i);
    expect(judge.usage()).toMatchObject({
      calls: 1,
      inputTokens: 1_000,
      outputTokens: 200,
      costUsd: 0.004,
    });
    expect(ledger.spentUsd('anthropic')).toBe(0.004);
  });

  it('makes no call once the cap is reached', async () => {
    const { client, create } = fakeClient(goodReply);
    const ledger = createSpendLedger({ perProviderUsd: 0.01, totalUsd: 0.01 });
    const judge = createAnthropicJudge(client, ledger);

    await expect(judge.score(request)).rejects.toBeInstanceOf(
      SpendCapReachedError
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('bills a failed call at its full worst-case hold', async () => {
    const create = vi.fn().mockRejectedValue(new Error('overloaded'));
    const client = { messages: { create } } as unknown as JudgeClient;
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    const judge = createAnthropicJudge(client, ledger);
    const holdUsd = worstCaseCallUsd(
      'claude-sonnet-5',
      JUDGE_SYSTEM_PROMPT.length + buildJudgeMessage(request).length,
      JUDGE_MAX_TOKENS
    );

    await expect(judge.score(request)).rejects.toThrow('overloaded');
    expect(ledger.spentUsd('anthropic')).toBe(holdUsd);
    expect(judge.usage().costUsd).toBe(holdUsd);
  });
});
