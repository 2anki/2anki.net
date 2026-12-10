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
}

// A throwaway-email account gets what a signed-out visitor gets: the signed-out
// cap on each deck, with nothing counted across the month (#5568).
export function monthlyCardLimitFor(account: {
  disposable_email?: boolean;
}): number {
  return account.disposable_email === true
    ? ANONYMOUS_CARD_CAP
    : MONTHLY_CARD_LIMIT;
}

export function cardAllowanceFor(usage: CardTermsReading): CardAllowance {
  const limit = monthlyCardLimitFor(usage);
  const used = usage.disposable_email === true ? 0 : usage.cards_used;
  return { used, limit, remaining: Math.max(0, limit - used) };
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
    public readonly reset_on: string
  ) {
    super(
      `Monthly card limit reached (${cards_used}/${limit}); job would add ${candidate}`
    );
    this.name = 'MonthlyLimitError';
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
        startOfNextMonthUtc(now).toISOString()
      );
    }
  }
}
