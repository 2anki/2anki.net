import type { ChunkCardsRequest } from '../../src/lib/claude/providers/CardModelProvider';
import { meterProvider } from './meteredProvider';
import { SpendCapReachedError, createSpendLedger } from './spendLedger';
import { createStubCardModelProvider } from './stubProviders';

const request: ChunkCardsRequest = {
  systemPrompt: 'Write cards.',
  documentPart: '<p>The heart has four chambers and pumps blood.</p>',
  jobPart: 'Return JSON.',
  maxTokens: 1_000,
  onText: () => undefined,
};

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

  it('bills the input of a failed call', async () => {
    const inner = createStubCardModelProvider('openai');
    vi.spyOn(inner, 'writeChunkCards').mockRejectedValue(new Error('timeout'));
    const ledger = createSpendLedger({ perProviderUsd: 2, totalUsd: 5 });
    const metered = meterProvider(inner, ledger);

    await expect(metered.provider.writeChunkCards(request)).rejects.toThrow(
      'timeout'
    );
    expect(ledger.spentUsd('openai')).toBeGreaterThan(0);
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
