import knex, { Knex } from 'knex';
import { McpToolsService } from './McpToolsService';
import JobRepository from '../../data_layer/JobRepository';
import type DownloadService from '../DownloadService';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

const OWNER = '7';
const DECK_COUNT = 25;
const FIRST_DAY = Date.UTC(2026, 11, 1);
const DAY_MS = 24 * 60 * 60 * 1000;

async function makeDb(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('jobs', (t) => {
    t.increments('id');
    t.string('owner').notNullable();
    t.string('object_id').notNullable();
    t.string('title');
    t.string('type');
    t.string('status');
    t.timestamp('created_at');
    t.timestamp('last_edited_time');
    t.string('job_reason_failure');
  });
  await db.schema.createTable('uploads', (t) => {
    t.increments('id');
    t.integer('owner').notNullable();
    t.string('key').notNullable();
    t.string('object_id');
  });
  return db;
}

function toolsOver(jobs: JobRepository): McpToolsService {
  const notUsed = () => Promise.reject(new Error('not used by listMyDecks'));
  return new McpToolsService(
    jobs,
    {} as DownloadService,
    {} as ApkgPreviewService,
    () => undefined,
    {} as StorageHandler,
    { persist: notUsed },
    {} as PhotoToFlashcardsUseCase,
    {} as UsersRepository,
    {
      holdForPlan: notUsed,
      hasWaitingHold: () => Promise.resolve(false),
      holdPartForPlan: notUsed,
    },
    'https://mcp.test'
  );
}

describe('list_my_decks over more decks than the limit', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
    const dayOrder = Array.from({ length: DECK_COUNT }, (_, day) => day);
    const insertedOutOfOrder = [
      ...dayOrder.filter((day) => day % 2 === 1),
      ...dayOrder.filter((day) => day % 2 === 0),
    ];
    for (const day of insertedOutOfOrder) {
      await db('jobs').insert({
        owner: OWNER,
        object_id: `deck-day-${day}`,
        title: `Deck ${day}`,
        type: 'mcp',
        status: 'done',
        created_at: new Date(FIRST_DAY + day * DAY_MS),
      });
    }
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns the newest decks, newest first', async () => {
    const { listing } = await toolsOver(new JobRepository(db)).listMyDecks(
      OWNER,
      20
    );

    const newestTwenty = Array.from(
      { length: 20 },
      (_, index) => `deck-day-${DECK_COUNT - 1 - index}`
    );
    expect(listing.decks.map((deck) => deck.jobId)).toEqual(newestTwenty);
    expect(listing.total).toBe(DECK_COUNT);
    expect(listing.note).toBe(
      'Showing 20 of 25 decks, newest first. Pass a higher limit for more.'
    );
  });
});
