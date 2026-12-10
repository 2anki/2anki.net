import { vi } from 'vitest';
import knex, { Knex } from 'knex';

import {
  ANONYMOUS_CARD_CAP,
  cardAllowanceFor,
  CheckMonthlyCardLimitUseCase,
  MONTHLY_CARD_LIMIT,
  MonthlyLimitError,
} from './CheckMonthlyCardLimitUseCase';
import UsersRepository from '../../data_layer/UsersRepository';

function buildRepo(cards_used: number): UsersRepository {
  return {
    getCardUsage: vi
      .fn()
      .mockResolvedValue({ cards_used, month_started_at: new Date() }),
  } as unknown as UsersRepository;
}

describe('CheckMonthlyCardLimitUseCase', () => {
  it('passes when free user has capacity remaining', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(buildRepo(50));
    await expect(
      useCase.execute({
        userId: '1',
        candidateCardCount: 30,
        isPaying: false,
      })
    ).resolves.toBeUndefined();
  });

  it('throws when free user would exceed the limit', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(buildRepo(80));
    await expect(
      useCase.execute({
        userId: '1',
        candidateCardCount: 30,
        isPaying: false,
      })
    ).rejects.toBeInstanceOf(MonthlyLimitError);
  });

  it('enforces the limit regardless of the date — the June gate is gone', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(buildRepo(80));
    await expect(
      useCase.execute({
        userId: '1',
        candidateCardCount: 30,
        isPaying: false,
        now: new Date(Date.UTC(2020, 0, 1)),
      })
    ).rejects.toBeInstanceOf(MonthlyLimitError);
  });

  it('skips the check entirely for paying users', async () => {
    const repo = buildRepo(500);
    const useCase = new CheckMonthlyCardLimitUseCase(repo);
    await expect(
      useCase.execute({
        userId: '1',
        candidateCardCount: 200,
        isPaying: true,
      })
    ).resolves.toBeUndefined();
    expect(repo.getCardUsage).not.toHaveBeenCalled();
  });

  it('exposes used, limit, candidate, and reset_on on the thrown error', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(buildRepo(95));
    try {
      await useCase.execute({
        userId: '1',
        candidateCardCount: 10,
        isPaying: false,
      });
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(MonthlyLimitError);
      const err = error as MonthlyLimitError;
      expect(err.cards_used).toBe(95);
      expect(err.limit).toBe(MONTHLY_CARD_LIMIT);
      expect(err.candidate).toBe(10);
      expect(err.reset_on).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
  });
});

describe('cardAllowanceFor', () => {
  it('gives an ordinary account what is left of the monthly limit', () => {
    expect(
      cardAllowanceFor({ cards_used: 30, disposable_email: false })
    ).toEqual({
      used: 30,
      limit: MONTHLY_CARD_LIMIT,
      remaining: MONTHLY_CARD_LIMIT - 30,
      deckCap: null,
    });
  });

  it('caps a throwaway account at the signed-out cap per deck while the month has room', () => {
    expect(
      cardAllowanceFor({ cards_used: 30, disposable_email: true })
    ).toEqual({
      used: 30,
      limit: MONTHLY_CARD_LIMIT,
      remaining: ANONYMOUS_CARD_CAP,
      deckCap: ANONYMOUS_CARD_CAP,
    });
  });

  it.each([
    [MONTHLY_CARD_LIMIT - 10, 10],
    [MONTHLY_CARD_LIMIT, 0],
    [MONTHLY_CARD_LIMIT + 40, 0],
  ])(
    'gives a throwaway account with %i cards used this month only the %i the month has left',
    (cardsUsed, remaining) => {
      expect(
        cardAllowanceFor({ cards_used: cardsUsed, disposable_email: true })
      ).toEqual({
        used: cardsUsed,
        limit: MONTHLY_CARD_LIMIT,
        remaining,
        deckCap: null,
      });
    }
  );

  it('names the per-deck cap when the month has exactly that many left', () => {
    expect(
      cardAllowanceFor({
        cards_used: MONTHLY_CARD_LIMIT - ANONYMOUS_CARD_CAP,
        disposable_email: true,
      })
    ).toMatchObject({
      remaining: ANONYMOUS_CARD_CAP,
      deckCap: ANONYMOUS_CARD_CAP,
    });
  });

  it('treats a reading without the flag as an ordinary account', () => {
    expect(cardAllowanceFor({ cards_used: 120 })).toEqual({
      used: 120,
      limit: MONTHLY_CARD_LIMIT,
      remaining: 0,
      deckCap: null,
    });
  });
});

describe('CheckMonthlyCardLimitUseCase for a throwaway-email account', () => {
  function flaggedRepo(cards_used: number): UsersRepository {
    return {
      getCardUsage: vi.fn().mockResolvedValue({
        cards_used,
        month_started_at: new Date(),
        disposable_email: true,
      }),
    } as unknown as UsersRepository;
  }

  it('refuses a deck over the per-deck cap and names that cap', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(flaggedRepo(30));

    await expect(
      useCase.execute({
        userId: '1',
        candidateCardCount: ANONYMOUS_CARD_CAP + 1,
        isPaying: false,
      })
    ).rejects.toMatchObject({
      name: 'MonthlyLimitError',
      cards_used: 30,
      limit: MONTHLY_CARD_LIMIT,
      deck_cap: ANONYMOUS_CARD_CAP,
      remaining: ANONYMOUS_CARD_CAP,
    });
  });

  it('lets a deck within the per-deck cap through while the month has room', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(flaggedRepo(60));

    await expect(
      useCase.execute({
        userId: '1',
        candidateCardCount: ANONYMOUS_CARD_CAP,
        isPaying: false,
      })
    ).resolves.toBeUndefined();
  });

  it('refuses once the month is used, like every free account, and names the monthly limit', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(
      flaggedRepo(MONTHLY_CARD_LIMIT)
    );

    await expect(
      useCase.execute({ userId: '1', candidateCardCount: 1, isPaying: false })
    ).rejects.toMatchObject({
      cards_used: MONTHLY_CARD_LIMIT,
      limit: MONTHLY_CARD_LIMIT,
      deck_cap: null,
      remaining: 0,
    });
  });

  it('refuses a small deck that is over what the month has left', async () => {
    const useCase = new CheckMonthlyCardLimitUseCase(flaggedRepo(90));

    await expect(
      useCase.execute({ userId: '1', candidateCardCount: 15, isPaying: false })
    ).rejects.toMatchObject({ deck_cap: null, remaining: 10 });
  });

  it('never allows a throwaway account more over a month than an ordinary one', async () => {
    const usage = { cards_used: 0 };
    const repo = {
      getCardUsage: vi.fn(async () => ({
        cards_used: usage.cards_used,
        month_started_at: new Date(),
        disposable_email: true,
      })),
    } as unknown as UsersRepository;
    const useCase = new CheckMonthlyCardLimitUseCase(repo);
    for (;;) {
      const { remaining } = cardAllowanceFor({
        cards_used: usage.cards_used,
        disposable_email: true,
      });
      if (remaining === 0) break;
      await useCase.execute({
        userId: '1',
        candidateCardCount: remaining,
        isPaying: false,
      });
      usage.cards_used += remaining;
    }
    expect(usage.cards_used).toBe(MONTHLY_CARD_LIMIT);
    await expect(
      useCase.execute({ userId: '1', candidateCardCount: 1, isPaying: false })
    ).rejects.toBeInstanceOf(MonthlyLimitError);
  });

  it('skips the check for a flagged account that pays', async () => {
    const repo = flaggedRepo(MONTHLY_CARD_LIMIT);
    const useCase = new CheckMonthlyCardLimitUseCase(repo);

    await expect(
      useCase.execute({ userId: '1', candidateCardCount: 500, isPaying: true })
    ).resolves.toBeUndefined();
    expect(repo.getCardUsage).not.toHaveBeenCalled();
  });
});

describe('CheckMonthlyCardLimitUseCase with a real repository (sqlite)', () => {
  let db: Knex;
  let repo: UsersRepository;
  let useCase: CheckMonthlyCardLimitUseCase;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('email');
      t.integer('cards_used_this_month').notNullable().defaultTo(0);
      t.timestamp('cards_month_started_at');
      t.boolean('disposable_email').notNullable().defaultTo(false);
    });
    repo = new UsersRepository(db);
    useCase = new CheckMonthlyCardLimitUseCase(repo);
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function insertUserWithStaleMonth(cardsUsed: number): Promise<number> {
    const now = new Date();
    const previousMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)
    );
    const [id] = await db('users').insert({
      email: 'rollover@example.com',
      cards_used_this_month: cardsUsed,
      cards_month_started_at: previousMonth,
    });
    return id;
  }

  it('allows a free user with a huge stale counter once the month rolls over', async () => {
    const userId = await insertUserWithStaleMonth(554);

    await expect(
      useCase.execute({ userId, candidateCardCount: 90, isPaying: false })
    ).resolves.toBeUndefined();
  });

  it('reads the throwaway flag from the account row', async () => {
    const [userId] = await db('users').insert({
      email: 'flagged@example.com',
      cards_used_this_month: 0,
      cards_month_started_at: new Date(),
      disposable_email: true,
    });

    await expect(
      useCase.execute({
        userId,
        candidateCardCount: ANONYMOUS_CARD_CAP + 1,
        isPaying: false,
      })
    ).rejects.toBeInstanceOf(MonthlyLimitError);
  });

  it('blocks the same user after incrementing past the limit in the new month', async () => {
    const userId = await insertUserWithStaleMonth(554);

    await useCase.execute({ userId, candidateCardCount: 90, isPaying: false });
    await repo.incrementCardUsage(userId, 90);

    await expect(
      useCase.execute({ userId, candidateCardCount: 20, isPaying: false })
    ).rejects.toBeInstanceOf(MonthlyLimitError);
  });
});
