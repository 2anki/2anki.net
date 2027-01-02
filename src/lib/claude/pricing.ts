export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number;
}

export interface ClaudeUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  output_tokens_details?: { thinking_tokens?: number | null } | null;
}

const FALLBACK_PRICING: ModelPricing = {
  inputPerMillion: 3,
  outputPerMillion: 15,
};

const MODEL_PRICES = new Map<string, ModelPricing>([
  // https://docs.mistral.ai/models/mistral-large-4-0 and
  // https://docs.mistral.ai/models/mistral-small-4-0-26-03, 2027-01-02. Large 4
  // reads its cache at 0.07 USD, the default 0.1x discount.
  ['mistral-large-4-0', { inputPerMillion: 0.7, outputPerMillion: 2.1 }],
  ['mistral-small-2603', { inputPerMillion: 0.15, outputPerMillion: 0.6 }],
  ['claude-sonnet-4-5', { inputPerMillion: 3, outputPerMillion: 15 }],
  ['claude-sonnet-5', { inputPerMillion: 2, outputPerMillion: 10 }],
  ['claude-haiku-4-5', { inputPerMillion: 1, outputPerMillion: 5 }],
  // https://developers.openai.com/api/docs/pricing, 2027-01-02. A 30-minute
  // cache write is 1.25x input on both, as on Anthropic; gpt-6.2-sol reads its
  // cache at 0.05x input, not the 0.1x the other models get.
  [
    'gpt-6.2-sol',
    { inputPerMillion: 2, outputPerMillion: 10, cacheReadPerMillion: 0.1 },
  ],
  ['gpt-6-luna', { inputPerMillion: 0.1, outputPerMillion: 0.5 }],
  // https://ai.google.dev/gemini-api/docs/pricing, paid Standard tier from
  // 2027-01-01. Output includes thinking; a cache read lists at 0.1x input.
  ['gemini-3.8-flash', { inputPerMillion: 1.5, outputPerMillion: 7.5 }],
  ['gemini-3.5-flash-lite', { inputPerMillion: 0.3, outputPerMillion: 2.5 }],
]);

const DATED_SNAPSHOT_SUFFIX = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

const CACHE_READ_DISCOUNT = 0.1;
const CACHE_WRITE_PREMIUM = 1.25;

export function resolveModelPricing(
  model: string | undefined | null
): ModelPricing {
  if (model == null) return FALLBACK_PRICING;
  const baseModel = model.replace(DATED_SNAPSHOT_SUFFIX, '');
  return MODEL_PRICES.get(baseModel) ?? FALLBACK_PRICING;
}

export function computeUsageCostUsd(
  model: string | undefined | null,
  usage: ClaudeUsage | undefined | null
): number {
  if (usage == null) return 0;
  const pricing = resolveModelPricing(model);
  const input = (usage.input_tokens ?? 0) / 1_000_000;
  const output = (usage.output_tokens ?? 0) / 1_000_000;
  const cacheWrite = (usage.cache_creation_input_tokens ?? 0) / 1_000_000;
  const cacheRead = (usage.cache_read_input_tokens ?? 0) / 1_000_000;
  const cost =
    input * pricing.inputPerMillion +
    output * pricing.outputPerMillion +
    cacheRead *
      (pricing.cacheReadPerMillion ??
        pricing.inputPerMillion * CACHE_READ_DISCOUNT) +
    cacheWrite * pricing.inputPerMillion * CACHE_WRITE_PREMIUM;
  return Math.round(cost * 10_000) / 10_000;
}
