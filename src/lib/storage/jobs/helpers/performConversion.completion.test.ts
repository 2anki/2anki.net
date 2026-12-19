import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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
vi.mock('../../StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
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
import { track } from '../../../../services/events/track';
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
  failCardUsageWrites,
  insertJob,
  jobStatus,
} from '../../../../test/fakes/jobCompletionDatabase';

const PAGE_ID = 'notion-page-id';

function request(isPaying: boolean) {
  return {
    title: 'A Notion page',
    api: { forbiddenBlockCount: 0 } as unknown as NotionAPIWrapper,
    id: PAGE_ID,
    owner: OWNER,
    isPaying,
    type: 'page',
    jobDbId: 1,
  };
}

function trackedEventNames(): string[] {
  return (track as Mock).mock.calls.map(([name]) => name as string);
}

function deliverDeckOfCards(cardCount: number, duringBuild?: () => unknown) {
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
      execute: vi.fn().mockImplementation(async () => {
        await duringBuild?.();
        return { size: 1, key: 'deck-key', apkg: Buffer.from('apkg') };
      }),
    };
  });
}

describe('performConversion — completion', () => {
  let database: Knex;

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

  it('delivers a finished deck: done, counted, emailed and recorded as a success', async () => {
    deliverDeckOfCards(3);

    await performConversion(database, request(true));

    expect(await jobStatus(database, PAGE_ID)).toBe('done');
    expect(await cardsUsed(database)).toBe(3);
    expect(mailer.sendConversionEmail).toHaveBeenCalledTimes(1);
    expect(trackedEventNames()).toEqual(['conversion_succeeded']);
  });

  it.each([
    ['paying', true],
    ['free over the limit', false],
  ])(
    'keeps a %s job cancelled mid-build cancelled, uncounted and unannounced',
    async (_label, isPaying) => {
      await database('users')
        .where({ id: Number(OWNER) })
        .update({ cards_used_this_month: isPaying ? 0 : 98 });
      deliverDeckOfCards(5, () =>
        database('jobs')
          .where({ object_id: PAGE_ID })
          .update({ status: 'cancelled' })
      );

      await performConversion(database, request(isPaying));

      expect(await jobStatus(database, PAGE_ID)).toBe('cancelled');
      expect(await cardsUsed(database)).toBe(isPaying ? 0 : 98);
      expect(mailer.sendConversionEmail).not.toHaveBeenCalled();
      expect(trackedEventNames()).toEqual([]);
    }
  );

  it('stops quietly when the job was deleted from My decks mid-build', async () => {
    deliverDeckOfCards(5, () =>
      database('jobs').where({ object_id: PAGE_ID }).delete()
    );

    await performConversion(database, request(true));

    expect(await cardsUsed(database)).toBe(0);
    expect(mailer.sendConversionEmail).not.toHaveBeenCalled();
    expect(trackedEventNames()).toEqual([]);
  });

  it('counts, emails and records a job completed twice only once', async () => {
    deliverDeckOfCards(4);

    await performConversion(database, request(true));
    await performConversion(database, request(true));

    expect(await cardsUsed(database)).toBe(4);
    expect(mailer.sendConversionEmail).toHaveBeenCalledTimes(1);
    expect(trackedEventNames()).toEqual(['conversion_succeeded']);
  });

  it('never leaves a done job recorded as a failed conversion when counting the cards fails', async () => {
    deliverDeckOfCards(4);
    await failCardUsageWrites(database);

    await performConversion(database, request(true));

    expect(await jobStatus(database, PAGE_ID)).toBe('failed');
    expect(mailer.sendConversionEmail).not.toHaveBeenCalled();
    expect(trackedEventNames()).toEqual(['conversion_failed']);
  });
});
