import type { ChunkCardsRequest } from '../../src/lib/claude/providers/CardModelProvider';
import { meterProvider } from './meteredProvider';
import {
  PROVIDER_INNER_ATTEMPTS,
  SpendCapReachedError,
  createSpendLedger,
  providerCallHoldUsd,
  worstCaseCallUsd,
} from './spendLedger';
import { createStubCardModelProvider } from './stubProviders';

const request: ChunkCardsRequest = {
  systemPrompt: 'Write cards.',
  documentPart: '<p>The heart has four chambers and pumps blood.</p>',
  jobPart: 'Return JSON.',
  maxTokens: 1_000,
  onText: () => undefined,
};

const holdFor = (providerId: string, model: string) =>
  providerCallHoldUsd(
    providerId,
    model,
    request.systemPrompt.length +
      request.documentPart.length +
      request.jobPart.length,
    request.maxTokens
  );

describe('meterProvider', () => {
  it('counts the usage and cost, and hands the pipeline no usage to record', async () => {
    const inner = createStubCardModelProvider('openai');
    const innerReply = await inner.writeChunkCards(request);
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    const metered = meterProvider(inner, ledger);

    const reply = await metered.provider.writeChunkCards(request);

    expect(innerReply.usage?.input_tokens).toBeGreaterThan(0);
    expect(reply.usage).toBeNull();
    expect(reply.text).toBe(innerReply.text);
    expect(metered.usage()).toMatchObject({
      calls: 1,
      inputTokens: innerReply.usage?.input_tokens,
      outputTokens: innerReply.usage?.output_tokens,
    });
    expect(metered.usage().costUsd).toBeGreaterThan(0);
    expect(ledger.spentUsd('openai')).toBe(metered.usage().costUsd);
  });

  it('makes no call once the cap would be passed', async () => {
    const inner = createStubCardModelProvider('openai');
    const spy = vi.spyOn(inner, 'writeChunkCards');
    const metered = meterProvider(
      inner,
      createSpendLedger({ perProviderUsd: 0.001, totalUsd: 0.001 })
    );

    await expect(
      metered.provider.writeChunkCards(request)
    ).rejects.toBeInstanceOf(SpendCapReachedError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('bills a failed call at its full worst-case hold', async () => {
    const inner = createStubCardModelProvider('openai');
    vi.spyOn(inner, 'writeChunkCards').mockRejectedValue(new Error('timeout'));
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    const metered = meterProvider(inner, ledger);

    await expect(metered.provider.writeChunkCards(request)).rejects.toThrow(
      'timeout'
    );
    expect(ledger.spentUsd('openai')).toBe(holdFor('openai', inner.cardModel));
    expect(metered.usage().costUsd).toBe(holdFor('openai', inner.cardModel));
  });

  it('refuses the next call after a failure when the cap fits only one hold', async () => {
    const inner = createStubCardModelProvider('openai');
    const spy = vi
      .spyOn(inner, 'writeChunkCards')
      .mockRejectedValue(new Error('stream dropped'));
    const capUsd = holdFor('openai', inner.cardModel) * 1.5;
    const ledger = createSpendLedger({
      perProviderUsd: capUsd,
      totalUsd: capUsd,
    });
    const metered = meterProvider(inner, ledger);

    await expect(metered.provider.writeChunkCards(request)).rejects.toThrow(
      'stream dropped'
    );
    await expect(
      metered.provider.writeChunkCards(request)
    ).rejects.toBeInstanceOf(SpendCapReachedError);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('holds every inner attempt the provider can bill in one call', () => {
    const chars =
      request.systemPrompt.length +
      request.documentPart.length +
      request.jobPart.length;
    const oneAttempt = worstCaseCallUsd('stub-openai', chars, 1_000);

    expect(PROVIDER_INNER_ATTEMPTS.get('openai')).toBe(3);
    expect(holdFor('openai', 'stub-openai')).toBeCloseTo(3 * oneAttempt, 10);
    expect(holdFor('anthropic', 'stub-openai')).toBe(oneAttempt);
  });

  it('refuses an openai call whose inner attempts together would pass the cap', async () => {
    const inner = createStubCardModelProvider('openai');
    const spy = vi.spyOn(inner, 'writeChunkCards');
    const capUsd = holdFor('anthropic', inner.cardModel) * 2;
    const metered = meterProvider(
      inner,
      createSpendLedger({ perProviderUsd: capUsd, totalUsd: capUsd })
    );

    await expect(
      metered.provider.writeChunkCards(request)
    ).rejects.toBeInstanceOf(SpendCapReachedError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('sends chunks one after another, so a cap that fits one worst case takes two chunks', async () => {
    const inner = createStubCardModelProvider('openai');
    let inFlight = 0;
    let mostInFlight = 0;
    vi.spyOn(inner, 'writeChunkCards').mockImplementation(async () => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return {
        text: '[]',
        stop: 'end',
        providerStopReason: 'end_turn',
        model: 'stub-openai',
        usage: { input_tokens: 10, output_tokens: 10 },
      };
    });
    const capUsd = holdFor('openai', inner.cardModel) * 1.5;
    const ledger = createSpendLedger({
      perProviderUsd: capUsd,
      totalUsd: capUsd,
    });
    const metered = meterProvider(inner, ledger);

    const replies = await Promise.all([
      metered.provider.writeChunkCards(request),
      metered.provider.writeChunkCards(request),
    ]);

    expect(replies.map((reply) => reply.text)).toEqual(['[]', '[]']);
    expect(mostInFlight).toBe(1);
    expect(ledger.stoppedBy()).toBeNull();
    expect(metered.usage().calls).toBe(2);
  });

  it('sends no card call once a cap has refused one, even a call that would fit', async () => {
    const inner = createStubCardModelProvider('openai');
    const spy = vi.spyOn(inner, 'writeChunkCards');
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    expect(() => ledger.hold('anthropic', 3)).toThrow(SpendCapReachedError);
    const metered = meterProvider(inner, ledger);

    await expect(
      metered.provider.writeChunkCards(request)
    ).rejects.toBeInstanceOf(SpendCapReachedError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses every other provider method', async () => {
    const metered = meterProvider(
      createStubCardModelProvider('openai'),
      createSpendLedger({ perProviderUsd: 2, totalUsd: 5 })
    );

    await expect(metered.provider.readPhoto({} as never)).rejects.toThrow(
      /does not call readPhoto/
    );
  });
});
