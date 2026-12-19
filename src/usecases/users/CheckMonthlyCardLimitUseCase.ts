import UsersRepository from '../../data_layer/UsersRepository';
import { startOfNextMonthUtc } from '../../lib/User/startOfMonthUtc';
import {
  processCardHolds,
  type CardHold,
  type CardHoldLedger,
} from '../../lib/User/CardHoldLedger';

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
  ownHold?: CardHold | null;
}

export class CheckMonthlyCardLimitUseCase {
  constructor(
    private readonly userRepository: UsersRepository,
    private readonly holds: CardHoldLedger = processCardHolds
  ) {}

  async allowance(
    userId: string | number,
    ownHold: CardHold | null = null
  ): Promise<CardAllowance> {
    const usage = await this.userRepository.getCardUsage(userId);
    return cardAllowanceFor({
      ...usage,
      cards_used: usage.cards_used + this.holds.heldFor(userId, ownHold),
    });
  }

  async execute({
    userId,
    candidateCardCount,
    isPaying,
    now = new Date(),
    ownHold = null,
  }: CheckArgs): Promise<void> {
    if (isPaying) return;
    if (candidateCardCount <= 0) return;

    const allowance = await this.allowance(userId, ownHold);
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

type ReserveArgs = Omit<CheckArgs, 'ownHold'>;

// One conversion's claim on the month, from the check to the count. Parallel
// free conversions in this process each see the others' claims, so together
// they cannot pass the limit. A deck that does not fit claims what is left, so
// its capped delivery keeps that share. A paying account never holds anything.
export class MonthlyCardReservation {
  private hold: CardHold | null = null;
  private countWithinLimit = false;

  constructor(
    private readonly userRepository: UsersRepository,
    private readonly holds: CardHoldLedger = processCardHolds
  ) {}

  async reserve(args: ReserveArgs): Promise<void> {
    this.countWithinLimit = !args.isPaying;
    if (args.isPaying || args.candidateCardCount <= 0) {
      return;
    }
    await this.holds.oneAtATime(args.userId, async () => {
      try {
        await new CheckMonthlyCardLimitUseCase(
          this.userRepository,
          this.holds
        ).execute({ ...args, ownHold: this.hold });
      } catch (error) {
        if (error instanceof MonthlyLimitError) {
          this.replaceHold(args.userId, error.remaining);
        }
        throw error;
      }
      this.replaceHold(args.userId, args.candidateCardCount);
    });
  }

  private replaceHold(userId: string | number, cards: number): void {
    this.holds.release(this.hold);
    this.hold = cards > 0 ? this.holds.hold(userId, cards) : null;
  }

  // The database checks the limit again as it counts, because the claims above
  // live in one process and another process may have counted in between.
  async count(userId: string | number, cardCount: number): Promise<void> {
    if (!this.countWithinLimit) {
      try {
        await this.userRepository.incrementCardUsage(userId, cardCount);
      } finally {
        this.release();
      }
      return;
    }
    await this.holds.oneAtATime(userId, async () => {
      let fits: boolean;
      try {
        fits = await this.userRepository.addCardUsageWithinLimit(
          userId,
          cardCount,
          MONTHLY_CARD_LIMIT
        );
      } finally {
        this.release();
      }
      if (!fits) {
        const usage = await this.userRepository.getCardUsage(userId);
        throw new MonthlyLimitError(
          usage.cards_used,
          MONTHLY_CARD_LIMIT,
          cardCount,
          startOfNextMonthUtc(new Date()).toISOString()
        );
      }
    });
  }

  release(): void {
    this.holds.release(this.hold);
    this.hold = null;
  }
}
