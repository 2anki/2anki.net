import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import {
  SPEND_CEILINGS,
  SpendCapReachedError,
  createSpendLedger,
  resolveSpendCaps,
  tokensForChars,
  worstCaseCallUsd,
} from './spendLedger';

describe('createSpendLedger', () => {
  const caps = { perProviderUsd: 1, totalUsd: 1.5 };

  it('counts settled spend per account and in total', () => {
    const ledger = createSpendLedger(caps);

    ledger.hold('openai', 0.5).settle(0.2);
    ledger.hold('anthropic', 0.5).settle(0.3);

    expect(ledger.spentUsd('openai')).toBe(0.2);
    expect(ledger.totalSpentUsd()).toBe(0.5);
  });

  it('refuses a call whose worst case would pass the per-provider cap', () => {
    const ledger = createSpendLedger(caps);
    ledger.hold('openai', 0.5).settle(0.7);

    expect(() => ledger.hold('openai', 0.4)).toThrow(SpendCapReachedError);
    expect(ledger.stoppedBy()).toMatchObject({
      account: 'openai',
      scope: 'provider',
      capUsd: 1,
    });
  });

  it('counts calls still in flight against the cap', () => {
    const ledger = createSpendLedger(caps);
    ledger.hold('openai', 0.6);

    expect(() => ledger.hold('openai', 0.6)).toThrow(SpendCapReachedError);
  });

  it('refuses a call that would pass the total cap across providers', () => {
    const ledger = createSpendLedger(caps);
    ledger.hold('openai', 0.9).settle(0.9);

    expect(() => ledger.hold('anthropic', 0.7)).toThrow(SpendCapReachedError);
    expect(ledger.stoppedBy()).toMatchObject({ scope: 'total', capUsd: 1.5 });
  });

  it('keeps the first refusal and refuses a later call that would still pass a cap', () => {
    const ledger = createSpendLedger(caps);
    expect(() => ledger.hold('openai', 2)).toThrow(SpendCapReachedError);

    expect(() => ledger.hold('anthropic', 1.2)).toThrow(SpendCapReachedError);
    expect(ledger.stoppedBy()).toMatchObject({
      account: 'openai',
      scope: 'provider',
    });
  });

  it('lets a later call that fits both caps after a refusal, so the judge can still score', () => {
    const ledger = createSpendLedger(caps);
    ledger.hold('openai', 0.8).settle(0.8);
    expect(() => ledger.hold('openai', 0.4)).toThrow(SpendCapReachedError);

    ledger.hold('anthropic', 0.1).settle(0.05);

    expect(ledger.spentUsd('anthropic')).toBe(0.05);
    expect(ledger.totalSpentUsd()).toBeCloseTo(0.85, 10);
  });

  it('settles a hold only once', () => {
    const ledger = createSpendLedger(caps);
    const hold = ledger.hold('openai', 0.5);

    hold.settle(0.1);
    hold.settle(0.4);

    expect(ledger.spentUsd('openai')).toBe(0.1);
  });
});

describe('resolveSpendCaps', () => {
  it('uses the ceilings when no cap is asked for', () => {
    expect(resolveSpendCaps({})).toEqual(SPEND_CEILINGS);
  });

  it('accepts a lower cap', () => {
    expect(resolveSpendCaps({ totalUsd: 1 })).toEqual({
      perProviderUsd: SPEND_CEILINGS.perProviderUsd,
      totalUsd: 1,
    });
  });

  it.each([
    { perProviderUsd: SPEND_CEILINGS.perProviderUsd + 1 },
    { totalUsd: SPEND_CEILINGS.totalUsd + 1 },
    { totalUsd: 0 },
    { perProviderUsd: Number.NaN },
  ])('refuses %o', (requested) => {
    expect(() => resolveSpendCaps(requested)).toThrow(/must be above 0/);
  });
});

describe('worstCaseCallUsd', () => {
  it('prices the input by characters at the cache-write premium and the output at its maximum', () => {
    expect(worstCaseCallUsd('claude-sonnet-5', 3_000_000, 100_000)).toBe(3.5);
  });

  it('holds at least what a call costs when its whole input is a cache write', () => {
    const inputChars = 30_000;
    const maxOutputTokens = 8_000;
    const settled = computeUsageCostUsd('claude-sonnet-5', {
      cache_creation_input_tokens: tokensForChars(inputChars),
      output_tokens: maxOutputTokens,
    });

    expect(
      worstCaseCallUsd('claude-sonnet-5', inputChars, maxOutputTokens)
    ).toBeGreaterThanOrEqual(settled);
    expect(settled).toBeGreaterThan(
      computeUsageCostUsd('claude-sonnet-5', {
        input_tokens: tokensForChars(inputChars),
        output_tokens: maxOutputTokens,
      })
    );
  });
});
