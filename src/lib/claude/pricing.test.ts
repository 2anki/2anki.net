import { computeUsageCostUsd, resolveModelPricing } from './pricing';

describe('resolveModelPricing', () => {
  it('matches dated model ids by prefix', () => {
    expect(resolveModelPricing('claude-haiku-4-5-20251001')).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 5,
    });
  });

  it.each(['claude-sonnet-5', 'claude-sonnet-5-20260301'])(
    'prices %s at 2 USD input and 10 USD output per million',
    (model) => {
      expect(resolveModelPricing(model)).toEqual({
        inputPerMillion: 2,
        outputPerMillion: 10,
      });
    }
  );

  it.each(['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929'])(
    'keeps %s at 3 USD input and 15 USD output per million',
    (model) => {
      expect(resolveModelPricing(model)).toEqual({
        inputPerMillion: 3,
        outputPerMillion: 15,
      });
    }
  );

  it('prices a later sonnet 5 release at the fallback, not the sonnet 5 rate', () => {
    expect(resolveModelPricing('claude-sonnet-5-5')).toEqual({
      inputPerMillion: 3,
      outputPerMillion: 15,
    });
  });

  it('falls back to sonnet rates for unknown models', () => {
    expect(resolveModelPricing('claude-opus-9')).toEqual({
      inputPerMillion: 3,
      outputPerMillion: 15,
    });
    expect(resolveModelPricing(undefined)).toEqual({
      inputPerMillion: 3,
      outputPerMillion: 15,
    });
  });
});

describe('computeUsageCostUsd', () => {
  it('prices input, output, and cache tokens at sonnet 5 rates', () => {
    const cost = computeUsageCostUsd('claude-sonnet-5', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(2 + 10 + 2 * 1.25 + 2 * 0.1);
  });

  it('prices input, output, and cache tokens at sonnet 4.5 rates', () => {
    const cost = computeUsageCostUsd('claude-sonnet-4-5', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(3 + 15 + 3 * 1.25 + 3 * 0.1);
  });

  it('prices the haiku tagging path at haiku rates', () => {
    const cost = computeUsageCostUsd('claude-haiku-4-5-20251001', {
      input_tokens: 2_000_000,
      output_tokens: 1_000_000,
    });
    expect(cost).toBe(2 + 5);
  });

  it('returns 0 when usage is missing', () => {
    expect(computeUsageCostUsd('claude-sonnet-5', null)).toBe(0);
    expect(computeUsageCostUsd('claude-sonnet-5', {})).toBe(0);
  });

  it('rounds to four decimal places', () => {
    const cost = computeUsageCostUsd('claude-sonnet-4-5', {
      input_tokens: 1234,
      output_tokens: 567,
    });
    expect(cost).toBe(0.0122);
  });
});
