import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import type { Knex } from 'knex';
import { vi, type Mock } from 'vitest';

const mailer = vi.hoisted(() => ({
  sendConversionEmail: vi.fn().mockResolvedValue(undefined),
  sendConversionLinkEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../services/EmailService/EmailService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../services/EmailService/EmailService')
  >('../../../../services/EmailService/EmailService');
  return { ...actual, getDefaultEmailService: () => mailer };
});
const storage = vi.hoisted(() => ({
  delete: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return storage;
  }),
}));
vi.mock('../../../../usecases/jobs/CreateJobWorkSpaceUseCase');
vi.mock('../../../../usecases/jobs/CreateFlashcardsForJobUseCase');
vi.mock('../../../../usecases/jobs/BuildDeckForJobUseCase');
vi.mock('../../../../services/events/track', () => ({ track: vi.fn() }));

import performConversion from './performConversion';
import NotionAPIWrapper from '../../../../services/NotionService/NotionAPIWrapper';
import { CreateJobWorkSpaceUseCase } from '../../../../usecases/jobs/CreateJobWorkSpaceUseCase';
import { CreateFlashcardsForJobUseCase } from '../../../../usecases/jobs/CreateFlashcardsForJobUseCase';
import { BuildDeckForJobUseCase } from '../../../../usecases/jobs/BuildDeckForJobUseCase';
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
  failCardUsageWrites,
  insertJob,
  jobStatus,
} from '../../../../test/fakes/jobCompletionDatabase';
import { isPaying } from '../../../isPaying';
import { eachVisitor } from '../../../../test/visitorStates';
import { MONTHLY_CARD_LIMIT } from '../../../../usecases/users/CheckMonthlyCardLimitUseCase';

const PAGE_ID = 'notion-page-id';
const OTHER_PAGE_ID = 'other-notion-page-id';

interface BuildInput {
  decks: { cards: unknown[] }[];
}

function request(isPaying: boolean, id = PAGE_ID) {
  return {
    title: 'A Notion page',
    api: { forbiddenBlockCount: 0 } as unknown as NotionAPIWrapper,
    id,
    owner: OWNER,
    isPaying,
    type: 'page',
    jobDbId: 1,
  };
}

const builtCardCounts: number[] = [];

function deliverDeckOfCards(cardCount: number, duringBuild?: () => unknown) {
  builtCardCounts.length = 0;
  const location = path.join(os.tmpdir(), `completion-test-${randomUUID()}`);
  fs.mkdirSync(location, { recursive: true });
  (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
    return {
      execute: vi.fn().mockResolvedValue({
        ws: { location },
        exporter: {},
        settings: {},
        bl: { unsupportedBlockTypes: [], emptyBackCount: 0 },
        rules: { EMAIL_NOTIFICATION: true },
      }),
    };
  });
  (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
    return {
      execute: vi.fn().mockResolvedValue([
        {
          cards: Array.from({ length: cardCount }, (_, i) => ({
            name: `front ${i}`,
            back: `back ${i}`,
          })),
        },
      ]),
    };
  });
  (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
    return {
      execute: vi.fn().mockImplementation(async (input: BuildInput) => {
        builtCardCounts.push(
          input.decks.reduce((sum, deck) => sum + deck.cards.length, 0)
        );
        await duringBuild?.();
        return { size: 1, key: 'deck-key', apkg: Buffer.from('apkg') };
      }),
    };
  });
}

describe('performConversion — counting once at the monthly limit', () => {
  let database: Knex;

  async function setCardsUsed(count: number) {
    await database('users')
      .where({ id: Number(OWNER) })
      .update({ cards_used_this_month: count });
  }

  async function restartJob() {
    await database('jobs')
      .where({ object_id: PAGE_ID })
      .update({ status: 'started' });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    database = await createJobCompletionDatabase();
    await insertJob(database, PAGE_ID, 'started');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.destroy();
  });

  it('counts only the delivered cards once for a free user near the limit', async () => {
    await setCardsUsed(98);
    deliverDeckOfCards(5);

    await performConversion(database, request(false));

    expect(await jobStatus(database, PAGE_ID)).toBe('done');
    expect(await cardsUsed(database)).toBe(100);
    expect(mailer.sendConversionEmail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['paying', true, 0, 4, 8],
    ['free under the limit', false, 90, 4, 98],
  ])(
    'counts a %s job once per run when it is restarted after finishing',
    async (_label, isPaying, startingCount, cardCount, expectedCount) => {
      await setCardsUsed(startingCount);
      deliverDeckOfCards(cardCount);

      await performConversion(database, request(isPaying));
      await restartJob();
      await performConversion(database, request(isPaying));

      expect(await jobStatus(database, PAGE_ID)).toBe('done');
      expect(await cardsUsed(database)).toBe(expectedCount);
      expect(mailer.sendConversionEmail).toHaveBeenCalledTimes(2);
    }
  );
});

describe('performConversion — parallel conversions and the monthly limit', () => {
  let database: Knex;

  async function setCardsUsed(count: number) {
    await database('users')
      .where({ id: Number(OWNER) })
      .update({ cards_used_this_month: count });
  }

  async function failureReason(objectId: string): Promise<unknown> {
    const row = await database('jobs')
      .where({ object_id: objectId })
      .first('job_reason_failure');
    return JSON.parse(row.job_reason_failure);
  }

  function countOnceDuringBuild(usedAfter: number) {
    let counted = false;
    return async () => {
      if (counted) return;
      counted = true;
      await setCardsUsed(usedAfter);
    };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    database = await createJobCompletionDatabase();
    await database.schema.createTable('uploads', (t) => {
      t.increments('id');
      t.integer('owner');
      t.string('key');
    });
    await insertJob(database, PAGE_ID, 'started');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.destroy();
  });

  it('cuts a free deck to the cards left when another conversion counted during the build', async () => {
    deliverDeckOfCards(60, countOnceDuringBuild(60));

    await performConversion(database, request(false));

    expect(await jobStatus(database, PAGE_ID)).toBe('done');
    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT);
    expect(builtCardCounts).toEqual([60, 40]);
    expect(await failureReason(PAGE_ID)).toMatchObject({
      code: 'monthly_limit_partial',
      cards_delivered: 40,
      cards_held_back: 20,
    });
    expect(mailer.sendConversionEmail).toHaveBeenCalledTimes(1);
  });

  it('refuses a free deck and removes the built copy when another conversion used the rest during the build', async () => {
    deliverDeckOfCards(60, async () => {
      await setCardsUsed(MONTHLY_CARD_LIMIT);
      await database('uploads').insert({
        owner: Number(OWNER),
        key: 'deck-key',
      });
    });

    await performConversion(database, request(false));

    expect(await jobStatus(database, PAGE_ID)).toBe('failed');
    expect(await failureReason(PAGE_ID)).toMatchObject({
      code: 'monthly_limit',
      limit: MONTHLY_CARD_LIMIT,
    });
    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT);
    expect(storage.delete).toHaveBeenCalledWith('deck-key');
    expect(await database('uploads').count('* as n').first()).toEqual({ n: 0 });
    expect(builtCardCounts).toEqual([60]);
    expect(mailer.sendConversionEmail).not.toHaveBeenCalled();
  });

  async function storeBuiltDeck() {
    await database('uploads').insert({ owner: Number(OWNER), key: 'deck-key' });
  }

  async function storedDecks(): Promise<unknown> {
    return database('uploads').count('* as n').first();
  }

  it('removes the built deck that was not counted before building the smaller one', async () => {
    let builds = 0;
    deliverDeckOfCards(60, async () => {
      builds += 1;
      await storeBuiltDeck();
      if (builds === 1) await setCardsUsed(60);
    });

    await performConversion(database, request(false));

    expect(builtCardCounts).toEqual([60, 40]);
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(await storedDecks()).toEqual({ n: 1 });
    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT);
  });

  it('never passes the limit for a free deck however many times another conversion counts first', async () => {
    const usedAfterEachBuild = [50, 70, 85, 95, 99];
    let builds = 0;
    deliverDeckOfCards(60, async () => {
      const usedAfter = usedAfterEachBuild[builds];
      builds += 1;
      if (usedAfter != null) await setCardsUsed(usedAfter);
    });

    await performConversion(database, request(false));

    expect(builtCardCounts).toEqual([60, 50, 30, 15, 5, 1]);
    expect(await jobStatus(database, PAGE_ID)).toBe('done');
    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT);
  });

  it('stops rebuilding a free deck after six builds and refuses it at the monthly limit', async () => {
    const usedAfterEachBuild = [81, 85, 89, 93, 96, 98, 99];
    let builds = 0;
    deliverDeckOfCards(20, async () => {
      const usedAfter = usedAfterEachBuild[builds];
      builds += 1;
      if (usedAfter != null) await setCardsUsed(usedAfter);
    });

    await performConversion(database, request(false));

    expect(builtCardCounts).toHaveLength(6);
    expect(await jobStatus(database, PAGE_ID)).toBe('failed');
    expect(await failureReason(PAGE_ID)).toMatchObject({
      code: 'monthly_limit',
      limit: MONTHLY_CARD_LIMIT,
    });
    expect(mailer.sendConversionEmail).not.toHaveBeenCalled();
  });

  it('removes the built deck when counting it fails', async () => {
    deliverDeckOfCards(10, storeBuiltDeck);
    await database.raw(
      "create trigger refuse_card_usage before update of cards_used_this_month on users begin select raise(abort, 'card usage write refused'); end"
    );

    await performConversion(database, request(false));

    expect(await jobStatus(database, PAGE_ID)).toBe('failed');
    expect(storage.delete).toHaveBeenCalledWith('deck-key');
    expect(await storedDecks()).toEqual({ n: 0 });
    expect(await cardsUsed(database)).toBe(0);
  });

  it.each([
    ['free', false],
    ['paying', true],
  ])(
    'removes the uncounted deck of a %s conversion cancelled during the build',
    async (_label, paying) => {
      deliverDeckOfCards(10, async () => {
        await storeBuiltDeck();
        await database('jobs')
          .where({ object_id: PAGE_ID })
          .update({ status: 'cancelled' });
      });

      await performConversion(database, request(paying));

      expect(await jobStatus(database, PAGE_ID)).toBe('cancelled');
      expect(storage.delete).toHaveBeenCalledWith('deck-key');
      expect(await storedDecks()).toEqual({ n: 0 });
      expect(await cardsUsed(database)).toBe(0);
    }
  );

  it('counts the whole deck of a paying user however much another conversion counted', async () => {
    deliverDeckOfCards(60, countOnceDuringBuild(MONTHLY_CARD_LIMIT));

    await performConversion(database, request(true));

    expect(await jobStatus(database, PAGE_ID)).toBe('done');
    expect(await cardsUsed(database)).toBe(MONTHLY_CARD_LIMIT + 60);
    expect(builtCardCounts).toEqual([60]);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  const eachSignedIn = eachVisitor({
    'signed-out': 'unreachable: a Notion conversion needs a signed-in owner',
  });

  eachSignedIn(
    'runs two parallel 60-card Notion conversions for %s within what the account may receive',
    async (_name, state) => {
      const paying = isPaying(state.locals);
      await setCardsUsed(state.cardsUsedThisMonth);
      await database('users')
        .where({ id: Number(OWNER) })
        .update({ disposable_email: state.user?.disposable_email === true });
      await insertJob(database, OTHER_PAGE_ID, 'started');
      deliverDeckOfCards(60);

      await Promise.all([
        performConversion(database, request(paying, PAGE_ID)),
        performConversion(database, request(paying, OTHER_PAGE_ID)),
      ]);

      const used = await cardsUsed(database);
      if (paying) {
        expect(used).toBe(state.cardsUsedThisMonth + 120);
        expect(await jobStatus(database, PAGE_ID)).toBe('done');
        expect(await jobStatus(database, OTHER_PAGE_ID)).toBe('done');
        expect(builtCardCounts).toEqual([60, 60]);
      } else {
        expect(used).toBeLessThanOrEqual(MONTHLY_CARD_LIMIT);
        expect(used).toBe(
          Math.min(
            MONTHLY_CARD_LIMIT,
            state.cardsUsedThisMonth +
              (state.user?.disposable_email === true ? 42 : 120)
          )
        );
      }
    }
  );
});

describe('performConversion — re-converting a page keeps the earlier deck until the new one is counted', () => {
  let database: Knex;
  const EARLIER_KEY = 'earlier-deck-key';

  async function setCardsUsed(count: number) {
    await database('users')
      .where({ id: Number(OWNER) })
      .update({ cards_used_this_month: count });
  }

  async function storeBuiltDeck() {
    await database('uploads').insert({
      owner: Number(OWNER),
      object_id: PAGE_ID,
      key: 'deck-key',
    });
  }

  async function storedKeys(): Promise<string[]> {
    const rows = await database('uploads').orderBy('id').select('key');
    return rows.map((row: { key: string }) => row.key);
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    database = await createJobCompletionDatabase();
    await database.schema.createTable('uploads', (t) => {
      t.increments('id');
      t.integer('owner');
      t.string('object_id');
      t.string('key');
    });
    await database('uploads').insert({
      owner: Number(OWNER),
      object_id: PAGE_ID,
      key: EARLIER_KEY,
    });
    await insertJob(database, PAGE_ID, 'started');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.destroy();
  });

  it.each([
    ['free', false],
    ['paying', true],
  ])(
    'replaces the earlier deck of a %s user once the new one is counted',
    async (_label, paying) => {
      deliverDeckOfCards(10, storeBuiltDeck);

      await performConversion(database, request(paying));

      expect(await jobStatus(database, PAGE_ID)).toBe('done');
      expect(await storedKeys()).toEqual(['deck-key']);
      expect(storage.delete).toHaveBeenCalledWith(EARLIER_KEY);
      expect(storage.delete).not.toHaveBeenCalledWith('deck-key');
    }
  );

  it('logs a failed removal of the earlier deck without its storage key', async () => {
    deliverDeckOfCards(10, storeBuiltDeck);
    storage.delete.mockImplementation(async (key: string) => {
      if (key === EARLIER_KEY) {
        throw Object.assign(new Error(`Access Denied for ${EARLIER_KEY}`), {
          name: 'AccessDenied',
          Key: EARLIER_KEY,
        });
      }
      return true;
    });

    await performConversion(database, request(false));
    storage.delete.mockResolvedValue(true);

    const errorCalls = vi.mocked(console.error).mock.calls;
    expect(errorCalls).toContainEqual([
      '[conversion] job=1 request=none failed to remove an earlier deck',
      { name: 'AccessDenied' },
    ]);
    expect(inspect(errorCalls, { depth: 10 })).not.toContain(EARLIER_KEY);
  });

  it('keeps the earlier deck when another conversion used the rest of the month during the build', async () => {
    deliverDeckOfCards(60, async () => {
      await storeBuiltDeck();
      await setCardsUsed(MONTHLY_CARD_LIMIT);
    });

    await performConversion(database, request(false));

    expect(await jobStatus(database, PAGE_ID)).toBe('failed');
    expect(await storedKeys()).toEqual([EARLIER_KEY]);
    expect(storage.delete).not.toHaveBeenCalledWith(EARLIER_KEY);
  });

  it('keeps the earlier deck when counting the new one fails', async () => {
    deliverDeckOfCards(10, storeBuiltDeck);
    await failCardUsageWrites(database);

    await performConversion(database, request(false));

    expect(await jobStatus(database, PAGE_ID)).toBe('failed');
    expect(await storedKeys()).toEqual([EARLIER_KEY]);
    expect(storage.delete).not.toHaveBeenCalledWith(EARLIER_KEY);
  });

  it.each([
    ['free', false],
    ['paying', true],
  ])(
    'keeps the earlier deck of a %s user who cancels the re-conversion',
    async (_label, paying) => {
      deliverDeckOfCards(10, async () => {
        await storeBuiltDeck();
        await database('jobs')
          .where({ object_id: PAGE_ID })
          .update({ status: 'cancelled' });
      });

      await performConversion(database, request(paying));

      expect(await jobStatus(database, PAGE_ID)).toBe('cancelled');
      expect(await storedKeys()).toEqual([EARLIER_KEY]);
      expect(storage.delete).not.toHaveBeenCalledWith(EARLIER_KEY);
    }
  );
});
