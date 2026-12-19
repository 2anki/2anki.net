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
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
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
