import type { Knex } from 'knex';

import UsersRepository from '../../data_layer/UsersRepository';
import { CardHoldLedger } from '../../lib/User/CardHoldLedger';
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
} from '../../test/fakes/jobCompletionDatabase';
import {
  CheckMonthlyCardLimitUseCase,
  MONTHLY_CARD_LIMIT,
  MonthlyCardReservation,
  MonthlyLimitError,
} from './CheckMonthlyCardLimitUseCase';

describe('MonthlyCardReservation', () => {
  let database: Knex;
  let users: UsersRepository;
  let holds: CardHoldLedger;
  let clock: number;

  function reservation() {
    return new MonthlyCardReservation(users, holds);
  }

  async function setCardsUsed(count: number) {
    await database('users')
      .where({ id: Number(OWNER) })
      .update({ cards_used_this_month: count });
  }

  async function convert(cards: number, isPaying: boolean) {
    const claim = reservation();
    try {
      await claim.reserve({
        userId: OWNER,
        candidateCardCount: cards,
        isPaying,
      });
      await claim.count(OWNER, cards);
      return 'delivered';
    } catch (error) {
      if (error instanceof MonthlyLimitError) return 'refused';
      throw error;
    } finally {
      claim.release();
    }
  }

  beforeEach(async () => {
    database = await createJobCompletionDatabase();
    users = new UsersRepository(database);
    clock = Date.UTC(2026, 11, 19);
    holds = new CardHoldLedger(60_000, () => clock);
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('lets one of two parallel free 60-card conversions through and refuses the other', async () => {
    const outcomes = await Promise.all([
      convert(60, false),
      convert(60, false),
    ]);

    expect([...outcomes].sort()).toEqual(['delivered', 'refused']);
    expect(await cardsUsed(database)).toBe(60);
  });

  it('never refuses or holds for a paying account, however many run in parallel', async () => {
    await setCardsUsed(MONTHLY_CARD_LIMIT);

    const outcomes = await Promise.all([convert(60, true), convert(60, true)]);

    expect(outcomes).toEqual(['delivered', 'delivered']);
    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT + 120);
    expect(holds.heldFor(OWNER)).toBe(0);
  });

  it('refuses a free count that another process made no longer fit, counting nothing', async () => {
    const claim = reservation();
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 60,
      isPaying: false,
    });
    await setCardsUsed(50);

    const refusal = await claim.count(OWNER, 60).catch((error) => error);

    expect(refusal).toBeInstanceOf(MonthlyLimitError);
    expect(refusal).toMatchObject({ cards_used: 50, remaining: 50 });
    expect(await cardsUsed(database)).toBe(50);
    expect(holds.heldFor(OWNER)).toBe(0);
  });

  it('counts a paying deck in full even when another process filled the month first', async () => {
    const claim = reservation();
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 60,
      isPaying: true,
    });
    await setCardsUsed(MONTHLY_CARD_LIMIT);

    await claim.count(OWNER, 60);

    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT + 60);
  });

  it('shows a reserved claim to every other check until it is counted', async () => {
    const claim = reservation();
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 70,
      isPaying: false,
    });

    const allowance = await new CheckMonthlyCardLimitUseCase(
      users,
      holds
    ).allowance(OWNER);

    expect(allowance.remaining).toBe(30);
    await claim.count(OWNER, 70);
    expect(holds.heldFor(OWNER)).toBe(0);
    expect(await cardsUsed(database)).toBe(70);
  });

  it('gives the cards back when the conversion fails before counting', async () => {
    const claim = reservation();
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 80,
      isPaying: false,
    });

    claim.release();

    expect(holds.heldFor(OWNER)).toBe(0);
    expect(await cardsUsed(database)).toBe(0);
  });

  it('lets a claim lapse after its time so a lost request cannot keep the month', async () => {
    await reservation().reserve({
      userId: OWNER,
      candidateCardCount: 80,
      isPaying: false,
    });

    clock += 60_000;

    expect(holds.heldFor(OWNER)).toBe(0);
  });

  it('replaces its own earlier claim instead of counting against itself', async () => {
    const claim = reservation();
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 80,
      isPaying: false,
    });
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 90,
      isPaying: false,
    });

    expect(holds.heldFor(OWNER)).toBe(90);
  });

  it('reports the cards still left when a parallel claim took the rest', async () => {
    await reservation().reserve({
      userId: OWNER,
      candidateCardCount: 70,
      isPaying: false,
    });

    const refusal = await reservation()
      .reserve({ userId: OWNER, candidateCardCount: 60, isPaying: false })
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(MonthlyLimitError);
    expect((refusal as MonthlyLimitError).remaining).toBe(30);
  });

  it('claims what is left for a deck that does not fit, so its capped part keeps that share', async () => {
    await reservation().reserve({
      userId: OWNER,
      candidateCardCount: 70,
      isPaying: false,
    });
    await reservation()
      .reserve({ userId: OWNER, candidateCardCount: 60, isPaying: false })
      .catch(() => undefined);

    const third = await reservation()
      .reserve({ userId: OWNER, candidateCardCount: 1, isPaying: false })
      .catch((error: unknown) => error);

    expect(holds.heldFor(OWNER)).toBe(MONTHLY_CARD_LIMIT);
    expect((third as MonthlyLimitError).remaining).toBe(0);
  });

  it('frees the claim when counting fails and counts nothing', async () => {
    const claim = reservation();
    await claim.reserve({
      userId: OWNER,
      candidateCardCount: 50,
      isPaying: false,
    });
    await database.raw(
      "create trigger refuse_card_usage before update of cards_used_this_month on users begin select raise(abort, 'card usage write refused'); end"
    );

    await expect(claim.count(OWNER, 50)).rejects.toThrow();

    expect(holds.heldFor(OWNER)).toBe(0);
    expect(await cardsUsed(database)).toBe(0);
  });
  describe('giving counted cards back when the deck is not delivered', () => {
    it.each([
      ['free', false],
      ['paying', true],
    ])(
      'takes back only the cards a %s claim counted, leaving what others counted',
      async (_label, isPaying) => {
        await setCardsUsed(30);
        const claim = reservation();
        await claim.reserve({
          userId: OWNER,
          candidateCardCount: 10,
          isPaying,
        });
        await claim.count(OWNER, 10);
        await users.incrementCardUsage(OWNER, 5);

        await claim.giveBack();

        expect(await cardsUsed(database)).toBe(35);
      }
    );

    it('gives the cards back once however often it is asked', async () => {
      const claim = reservation();
      await claim.reserve({
        userId: OWNER,
        candidateCardCount: 10,
        isPaying: false,
      });
      await claim.count(OWNER, 10);
      await setCardsUsed(25);

      await claim.giveBack();
      await claim.giveBack();

      expect(await cardsUsed(database)).toBe(15);
    });

    it('gives nothing back when it counted nothing', async () => {
      await setCardsUsed(40);
      const claim = reservation();
      await claim.reserve({
        userId: OWNER,
        candidateCardCount: 10,
        isPaying: false,
      });

      await claim.giveBack();

      expect(await cardsUsed(database)).toBe(40);
    });

    it('never takes the month below zero', async () => {
      const claim = reservation();
      await claim.reserve({
        userId: OWNER,
        candidateCardCount: 10,
        isPaying: false,
      });
      await claim.count(OWNER, 10);
      await setCardsUsed(3);

      await claim.giveBack();

      expect(await cardsUsed(database)).toBe(0);
    });
  });
});
