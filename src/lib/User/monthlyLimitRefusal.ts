export const DECK_CARD_CAP_HEADER = 'X-Deck-Card-Cap';

export interface MonthlyLimitUsage {
  readonly cards_used: number;
  readonly limit: number;
  readonly reset_on: string;
  readonly deck_cap?: number | null;
}

export interface MonthlyLimitRefusalBody {
  readonly code: 'monthly_limit';
  readonly cards_used: number;
  readonly limit: number;
  readonly reset_on: string;
  readonly deck_cap?: number;
}

export function monthlyLimitRefusalBody(
  usage: MonthlyLimitUsage
): MonthlyLimitRefusalBody {
  return {
    code: 'monthly_limit',
    cards_used: usage.cards_used,
    limit: usage.limit,
    reset_on: usage.reset_on,
    ...(usage.deck_cap == null ? {} : { deck_cap: usage.deck_cap }),
  };
}

export function monthlyLimitWallPath(usage: MonthlyLimitUsage): string {
  const query = new URLSearchParams({
    kind: 'card_count',
    used: String(usage.cards_used),
    limit: String(usage.limit),
    reset_on: usage.reset_on,
  });
  if (usage.deck_cap != null) {
    query.set('deck_cap', String(usage.deck_cap));
  }
  return `/limit?${query.toString()}`;
}
