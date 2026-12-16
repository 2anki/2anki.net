export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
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
  ['claude-sonnet-4-5', { inputPerMillion: 3, outputPerMillion: 15 }],
  ['claude-sonnet-5', { inputPerMillion: 2, outputPerMillion: 10 }],
  ['claude-haiku-4-5', { inputPerMillion: 1, outputPerMillion: 5 }],
]);

const DATED_SNAPSHOT_SUFFIX = /-\d{8}$/;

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
    cacheRead * pricing.inputPerMillion * CACHE_READ_DISCOUNT +
    cacheWrite * pricing.inputPerMillion * CACHE_WRITE_PREMIUM;
  return Math.round(cost * 10_000) / 10_000;
}
