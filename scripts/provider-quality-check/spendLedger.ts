import { computeUsageCostUsd } from '../../src/lib/claude/pricing';

export interface SpendCaps {
  perProviderUsd: number;
  totalUsd: number;
}

export const SPEND_CEILINGS: SpendCaps = { perProviderUsd: 2, totalUsd: 5 };

export const MAX_GENERATIONS = 32;

const CHARS_PER_TOKEN = 3;

export class SpendCapReachedError extends Error {
  constructor(
    readonly account: string,
    readonly capUsd: number,
    readonly scope: 'provider' | 'total'
  ) {
    super(
      `Stopped before a call that could take ${scope === 'total' ? 'the run' : account} past its $${capUsd.toFixed(2)} cap`
    );
    this.name = 'SpendCapReachedError';
  }
}

export function tokensForChars(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

export function worstCaseCallUsd(
  model: string,
  inputChars: number,
  maxOutputTokens: number
): number {
  return computeUsageCostUsd(model, {
    cache_creation_input_tokens: tokensForChars(inputChars),
    output_tokens: maxOutputTokens,
  });
}

// openaiCardModel.ts, geminiCardModel.ts and mistralCardModel.ts retry a call
// up to their MAX_ATTEMPTS (3) inside one writeChunkCards while no text has
// arrived, and each attempt is billed. Importing them here would load the email
// service before cli.ts sets DATABASE_URL, so the attempts tests keep the
// counts equal.
export const PROVIDER_INNER_ATTEMPTS = new Map<string, number>([
  ['openai', 3],
  ['gemini', 3],
  ['mistral', 3],
]);

export function providerCallHoldUsd(
  providerId: string,
  model: string,
  inputChars: number,
  maxOutputTokens: number
): number {
  const attempts = PROVIDER_INNER_ATTEMPTS.get(providerId) ?? 1;
  return attempts * worstCaseCallUsd(model, inputChars, maxOutputTokens);
}

export interface SpendHold {
  settle(actualUsd: number): void;
}

export interface SpendLedger {
  readonly caps: SpendCaps;
  hold(account: string, worstCaseUsd: number): SpendHold;
  spentUsd(account: string): number;
  totalSpentUsd(): number;
  stoppedBy(): SpendCapReachedError | null;
}

export function resolveSpendCaps(requested: Partial<SpendCaps>): SpendCaps {
  const caps = { ...SPEND_CEILINGS, ...requested };
  for (const key of ['perProviderUsd', 'totalUsd'] as const) {
    if (!(caps[key] > 0) || caps[key] > SPEND_CEILINGS[key]) {
      throw new Error(
        `${key} must be above 0 and at most $${SPEND_CEILINGS[key].toFixed(2)}`
      );
    }
  }
  return caps;
}

export function createSpendLedger(caps: SpendCaps): SpendLedger {
  const spent = new Map<string, number>();
  const held = new Map<string, number>();
  let stop: SpendCapReachedError | null = null;
  const sum = (values: Iterable<number>) =>
    [...values].reduce((total, value) => total + value, 0);
  const add = (map: Map<string, number>, account: string, usd: number) =>
    map.set(account, (map.get(account) ?? 0) + usd);

  const refuse = (refusal: SpendCapReachedError): never => {
    stop ??= refusal;
    throw refusal;
  };

  return {
    caps,
    hold(account, worstCaseUsd) {
      const accountAfter =
        (spent.get(account) ?? 0) + (held.get(account) ?? 0) + worstCaseUsd;
      if (accountAfter > caps.perProviderUsd) {
        refuse(
          new SpendCapReachedError(account, caps.perProviderUsd, 'provider')
        );
      }
      const totalAfter =
        sum(spent.values()) + sum(held.values()) + worstCaseUsd;
      if (totalAfter > caps.totalUsd) {
        refuse(new SpendCapReachedError(account, caps.totalUsd, 'total'));
      }
      add(held, account, worstCaseUsd);
      let settled = false;
      return {
        settle(actualUsd) {
          if (settled) return;
          settled = true;
          add(held, account, -worstCaseUsd);
          add(spent, account, actualUsd);
        },
      };
    },
    spentUsd: (account) => spent.get(account) ?? 0,
    totalSpentUsd: () => sum(spent.values()),
    stoppedBy: () => stop,
  };
}
