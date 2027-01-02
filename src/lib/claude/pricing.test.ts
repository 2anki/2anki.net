import { computeUsageCostUsd, resolveModelPricing } from './pricing';

describe('resolveModelPricing', () => {
  it('matches dated model ids by prefix', () => {
    expect(resolveModelPricing('claude-haiku-4-5-20251001')).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 5,
    });
  });

  it.each([
    { model: 'mistral-large-4-0', inputPerMillion: 0.7, outputPerMillion: 2.1 },
    {
      model: 'mistral-small-2603',
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
    },
  ])(
    'prices $model at Mistral list rates',
    ({ model, inputPerMillion, outputPerMillion }) => {
      expect(resolveModelPricing(model)).toEqual({
        inputPerMillion,
        outputPerMillion,
      });
    }
  );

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

  it.each(['gpt-6.2-sol', 'gpt-6.2-sol-2026-11-05'])(
    'prices %s at OpenAI list rates with its 0.05x cache read',
    (model) => {
      expect(resolveModelPricing(model)).toEqual({
        inputPerMillion: 2,
        outputPerMillion: 10,
        cacheReadPerMillion: 0.1,
      });
    }
  );

  it.each(['gpt-6-luna', 'gpt-6-luna-2026-09-30'])(
    'prices %s at OpenAI list rates',
    (model) => {
      expect(resolveModelPricing(model)).toEqual({
        inputPerMillion: 0.1,
        outputPerMillion: 0.5,
      });
    }
  );

  it.each([
    { model: 'gemini-3.8-flash', inputPerMillion: 1.5, outputPerMillion: 7.5 },
    {
      model: 'gemini-3.5-flash-lite',
      inputPerMillion: 0.3,
      outputPerMillion: 2.5,
    },
  ])(
    'prices $model at Gemini paid-tier rates',
    ({ model, inputPerMillion, outputPerMillion }) => {
      expect(resolveModelPricing(model)).toEqual({
        inputPerMillion,
        outputPerMillion,
      });
    }
  );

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

  it('prices a mistral-large-4-0 cache read at its 0.07 USD list rate', () => {
    const cost = computeUsageCostUsd('mistral-large-4-0', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(2.87);
  });

  it('prices the haiku tagging path at haiku rates', () => {
    const cost = computeUsageCostUsd('claude-haiku-4-5-20251001', {
      input_tokens: 2_000_000,
      output_tokens: 1_000_000,
    });
    expect(cost).toBe(2 + 5);
  });

  it('prices a gpt-6.2-sol call with its own cache read and write rates', () => {
    const cost = computeUsageCostUsd('gpt-6.2-sol', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(2 + 10 + 2.5 + 0.1);
  });

  it('prices a gpt-6-luna call at its list rates', () => {
    const cost = computeUsageCostUsd('gpt-6-luna', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(0.1 + 0.5 + 0.125 + 0.01);
  });

  it('prices a gemini-3.8-flash call with its cache read at the listed $0.15', () => {
    const cost = computeUsageCostUsd('gemini-3.8-flash', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(1.5 + 7.5 + 0.15);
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
