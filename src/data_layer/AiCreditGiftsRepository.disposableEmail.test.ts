import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import {
  AiCreditGiftsRepository,
  InMemoryAiCreditGiftsRepository,
  type AiGiftStartInput,
} from './AiCreditGiftsRepository';

const STARTED = new Date('2026-12-10T12:00:00.000Z');
const EXPIRES = new Date('2026-12-31T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';

function startFor(userId: number): AiGiftStartInput {
  return {
    userId,
    credits: 100,
    startedAt: STARTED,
    expiresAt: EXPIRES,
    ipHash: null,
  };
}

describe('InMemoryAiCreditGiftsRepository and a throwaway-email account', () => {
  it('refuses the first grant and makes none', async () => {
    const gifts = new InMemoryAiCreditGiftsRepository();
    gifts.disposableEmailUserIds.add(7);

    await expect(gifts.startGrant(startFor(7))).resolves.toEqual({
      ok: false,
      reason: 'gift_disposable_email',
    });
    expect(gifts.gifts).toHaveLength(0);
  });

  it('hands back a grant the account already holds', async () => {
    const gifts = new InMemoryAiCreditGiftsRepository();
    await gifts.startGrant(startFor(7));
    gifts.disposableEmailUserIds.add(7);

    await expect(gifts.startGrant(startFor(7))).resolves.toMatchObject({
      ok: true,
      created: false,
    });
  });

  it('answers whether the account is flagged', async () => {
    const gifts = new InMemoryAiCreditGiftsRepository();
    gifts.disposableEmailUserIds.add(7);

    await expect(gifts.accountHasDisposableEmail(7)).resolves.toBe(true);
    await expect(gifts.accountHasDisposableEmail(8)).resolves.toBe(false);
  });
});

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'AiCreditGiftsRepository.startGrant for a throwaway-email account (integration)',
  () => {
    const db = Knex(KnexConfig);
    const repo = new AiCreditGiftsRepository(db);
    const createdUserIds: number[] = [];
    let sequence = 0;

    async function createUser(disposable: boolean): Promise<number> {
      const [row] = await db('users')
        .insert({
          name: 'gift-disposable-test',
          email: `gift-disposable-${process.pid}-${Date.now()}-${sequence++}@example.com`,
          password: SAMPLE_HASH,
          disposable_email: disposable,
        })
        .returning('id');
      createdUserIds.push(row.id);
      return row.id;
    }

    afterEach(async () => {
      await db('ai_credit_gifts').whereIn('user_id', createdUserIds).del();
      await db('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
    });

    afterAll(() => db.destroy());

    it('refuses the grant inside the transaction and writes no row', async () => {
      const userId = await createUser(true);

      await expect(repo.startGrant(startFor(userId))).resolves.toEqual({
        ok: false,
        reason: 'gift_disposable_email',
      });
      await expect(
        db('ai_credit_gifts').where('user_id', userId)
      ).resolves.toEqual([]);
    });

    it('grants an ordinary account', async () => {
      const userId = await createUser(false);

      await expect(repo.startGrant(startFor(userId))).resolves.toMatchObject({
        ok: true,
        created: true,
      });
    });
  }
);
