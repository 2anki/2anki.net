import UsersRepository from '../../data_layer/UsersRepository';
import { startOfNextMonthUtc } from '../../lib/User/startOfMonthUtc';

export const MONTHLY_CARD_LIMIT = 100;

export const ANONYMOUS_CARD_CAP = 21;

export interface CardTermsReading {
  cards_used: number;
  disposable_email?: boolean;
}

export interface CardAllowance {
  used: number;
  limit: number;
  remaining: number;
  deckCap: number | null;
}

export function cardAllowanceFor(usage: CardTermsReading): CardAllowance {
  const monthLeft = Math.max(0, MONTHLY_CARD_LIMIT - usage.cards_used);
  const deckCapBinds =
    usage.disposable_email === true && ANONYMOUS_CARD_CAP <= monthLeft;
  return {
    used: usage.cards_used,
    limit: MONTHLY_CARD_LIMIT,
    remaining: deckCapBinds ? ANONYMOUS_CARD_CAP : monthLeft,
    deckCap: deckCapBinds ? ANONYMOUS_CARD_CAP : null,
  };
}

export class AnonymousCardCapError extends Error {
  constructor(
    public readonly cardsFound: number,
    public readonly cap: number
  ) {
    super(`Anonymous conversion produced ${cardsFound} cards; cap is ${cap}`);
    this.name = 'AnonymousCardCapError';
  }
}

export class MonthlyLimitError extends Error {
  constructor(
    public readonly cards_used: number,
    public readonly limit: number,
    public readonly candidate: number,
    public readonly reset_on: string,
    public readonly deck_cap: number | null = null
  ) {
    super(
      `Monthly card limit reached (${cards_used}/${limit}); job would add ${candidate}`
    );
    this.name = 'MonthlyLimitError';
  }

  get remaining(): number {
    return this.deck_cap ?? Math.max(0, this.limit - this.cards_used);
  }
}

interface CheckArgs {
  userId: string | number;
  candidateCardCount: number;
  isPaying: boolean;
  now?: Date;
}

export class CheckMonthlyCardLimitUseCase {
  constructor(private readonly userRepository: UsersRepository) {}

  async execute({
    userId,
    candidateCardCount,
    isPaying,
    now = new Date(),
  }: CheckArgs): Promise<void> {
    if (isPaying) return;
    if (candidateCardCount <= 0) return;

    const allowance = cardAllowanceFor(
      await this.userRepository.getCardUsage(userId)
    );
    if (candidateCardCount > allowance.remaining) {
      throw new MonthlyLimitError(
        allowance.used,
        allowance.limit,
        candidateCardCount,
        startOfNextMonthUtc(now).toISOString(),
        allowance.deckCap
      );
    }
  }
}
