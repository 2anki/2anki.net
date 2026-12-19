import type { Knex } from 'knex';
import { createJobCompletionStore } from './createJobCompletionStore';
import JobRepository from './JobRepository';
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
  failCardUsageWrites,
  insertJob,
  jobStatus,
} from '../test/fakes/jobCompletionDatabase';

describe('createJobCompletionStore.completeAndCountCards', () => {
  let database: Knex;

  beforeEach(async () => {
    database = await createJobCompletionDatabase();
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('marks an in-flight job done, stores its card count and counts the cards', async () => {
    await insertJob(database, 'page-a', 'step3_building_deck');

    const row = await createJobCompletionStore(database).completeAndCountCards(
      'page-a',
      OWNER,
      { cardCount: 12, description: '' }
    );

    expect(row).toMatchObject({ status: 'done', card_count: 12 });
    expect(await cardsUsed(database)).toBe(12);
  });

  it('counts the cards of a job completed twice only once', async () => {
    await insertJob(database, 'page-a', 'started');
    const store = createJobCompletionStore(database);

    const first = await store.completeAndCountCards('page-a', OWNER, {
      cardCount: 12,
    });
    const second = await store.completeAndCountCards('page-a', OWNER, {
      cardCount: 12,
    });

    expect(first).toMatchObject({ status: 'done' });
    expect(second).toBeUndefined();
    expect(await cardsUsed(database)).toBe(12);
  });

  it('leaves a cancelled job cancelled and counts nothing', async () => {
    await insertJob(database, 'page-a', 'cancelled');

    const row = await createJobCompletionStore(database).completeAndCountCards(
      'page-a',
      OWNER,
      { cardCount: 12 }
    );

    expect(row).toBeUndefined();
    expect(await jobStatus(database, 'page-a')).toBe('cancelled');
    expect(await cardsUsed(database)).toBe(0);
  });

  it('counts nothing for a job deleted from My decks', async () => {
    const row = await createJobCompletionStore(database).completeAndCountCards(
      'page-gone',
      OWNER,
      { cardCount: 12 }
    );

    expect(row).toBeUndefined();
    expect(await cardsUsed(database)).toBe(0);
  });

  it.each(['failed', 'interrupted'])(
    'completes a %s job that a restart ran to the end',
    async (status) => {
      await insertJob(database, 'page-a', status);

      const row = await createJobCompletionStore(
        database
      ).completeAndCountCards('page-a', OWNER, { cardCount: 5 });

      expect(row).toMatchObject({ status: 'done' });
      expect(await cardsUsed(database)).toBe(5);
    }
  );

  it('completes and counts again after a restart claims a done job', async () => {
    await insertJob(database, 'page-a', 'started');
    const store = createJobCompletionStore(database);
    await store.completeAndCountCards('page-a', OWNER, { cardCount: 4 });

    const claimed = await new JobRepository(database).claimStaleOrTerminalJob(
      'page-a',
      OWNER,
      15 * 60 * 1000
    );
    const rerun = await store.completeAndCountCards('page-a', OWNER, {
      cardCount: 4,
    });

    expect(claimed).toMatchObject({ status: 'started' });
    expect(rerun).toMatchObject({ status: 'done' });
    expect(await cardsUsed(database)).toBe(8);
  });

  it('rolls the done write back when the card count cannot be written', async () => {
    await insertJob(database, 'page-a', 'step3_building_deck');
    await failCardUsageWrites(database);

    await expect(
      createJobCompletionStore(database).completeAndCountCards(
        'page-a',
        OWNER,
        {
          cardCount: 12,
        }
      )
    ).rejects.toThrow();

    expect(await jobStatus(database, 'page-a')).toBe('step3_building_deck');
  });
});
