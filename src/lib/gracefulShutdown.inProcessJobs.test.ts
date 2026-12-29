import { vi, type Mocked, type MockInstance } from 'vitest';
vi.mock('./conversionPool', async () => {
  const actual =
    await vi.importActual<typeof import('./conversionPool')>(
      './conversionPool'
    );
  return {
    __esModule: true,
    shutdownConversionPool: vi.fn(),
    describeConversionPool: vi.fn(() => null),
    POOL_CLOSE_TIMEOUT_MS: actual.POOL_CLOSE_TIMEOUT_MS,
  };
});

import type http from 'http';
import knex, { Knex } from 'knex';

import JobRepository from '../data_layer/JobRepository';
import ImportApkgToNotionUseCase from '../usecases/apkg/ImportApkgToNotionUseCase';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import ApkgToNotionBlocksService from '../services/ApkgToNotionBlocksService';
import NotionAPIWrapper from '../services/NotionService/NotionAPIWrapper';
import { ParsedApkg } from '../services/ApkgPreviewService/ApkgPreviewService';
import { resetInProcessJobsForTesting } from '../usecases/jobs/inProcessJobs';
import {
  gracefulShutdown,
  resetGracefulShutdownStateForTesting,
} from './gracefulShutdown';
import {
  resetAnkifyExportScheduler,
  setAnkifyExportScheduler,
} from './ankify/scheduler/instance';
import { AnkifyExportScheduler } from '../services/ankify/AnkifyExportScheduler';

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
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_edited_time');
    t.timestamp('started_at');
    t.string('job_reason_failure');
    t.integer('card_count');
    t.text('conversion_report');
    t.unique(['object_id', 'owner']);
  });
  return db;
}

function parsedDeck(noteCount: number): ParsedApkg {
  return {
    collection: {
      noteTypes: new Map([
        [
          1,
          {
            id: 1,
            name: 'Basic',
            type: 0 as const,
            css: '',
            fields: [
              { name: 'Front', ord: 0 },
              { name: 'Back', ord: 1 },
            ],
            templates: [{ name: 'Card 1', ord: 0, qfmt: '', afmt: '' }],
          },
        ],
      ]),
      notes: new Map(
        Array.from({ length: noteCount }, (_, i) => [
          i + 1,
          { id: i + 1, mid: 1, tags: '', fields: [`F${i}`, `B${i}`] },
        ])
      ),
      decks: new Map([[1, { id: 1, name: 'Deck' }]]),
      cards: Array.from({ length: noteCount }, (_, i) => ({
        id: i + 1,
        nid: i + 1,
        did: 1,
        ord: 0,
      })),
    },
    mediaMap: new Map(),
    mediaEntries: new Map(),
    parsedAt: Date.now(),
  };
}

const fakeServer = {
  close: (cb?: () => void) => {
    cb?.();
    return fakeServer;
  },
  closeIdleConnections: () => {},
} as unknown as http.Server;

describe('gracefulShutdown with an .apkg import running in this process', () => {
  let db: Knex;
  let repo: JobRepository;
  let exitSpy: MockInstance;

  beforeEach(async () => {
    resetGracefulShutdownStateForTesting();
    resetInProcessJobsForTesting();
    db = await makeDb();
    repo = new JobRepository(db);
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(db, 'destroy').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetInProcessJobsForTesting();
    resetAnkifyExportScheduler();
    await db.destroy();
  });

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  async function startStuckImport(jobId: string) {
    const created = await repo.create(jobId, '1', 'Deck', 'apkg_import');
    const notionApi = {
      createPage: vi.fn().mockResolvedValue({ id: 'page-1' }),
      appendBlocks: vi.fn(() => new Promise(() => {})),
      getPage: vi.fn(),
      uploadFile: vi.fn(),
    } as unknown as Mocked<NotionAPIWrapper>;
    const previewService = {
      parse: vi.fn().mockResolvedValue(parsedDeck(3)),
    } as unknown as Mocked<ApkgPreviewService>;
    const useCase = new ImportApkgToNotionUseCase(
      previewService,
      new ApkgToNotionBlocksService(),
      repo,
      () => Promise.resolve()
    );
    void useCase.execute(Buffer.from('apkg'), 'parent', '1', notionApi, jobId, {
      maxNotes: 100,
      jobRowId: created?.id ?? null,
    });
    await vi.waitFor(async () => {
      expect((await rowOf(jobId)).status).toBe('processing');
    });
    return created?.id;
  }

  it('names the import by its job number, not its object id, when the shutdown write fails', async () => {
    const objectId = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    const jobNumber = await startStuckImport(objectId);
    vi.spyOn(JobRepository.prototype, 'updateJobStatus').mockRejectedValue(
      new Error(`write failed for ${objectId}`)
    );

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(jobNumber).toEqual(expect.any(Number));
    expect(console.error).toHaveBeenCalledWith(
      '[shutdown] Could not end an in-process job',
      expect.objectContaining({ job: jobNumber })
    );
  });

  it('fails the import this process was still writing, though it was edited after the new color booted', async () => {
    await startStuckImport('import-live');

    await gracefulShutdown('SIGINT', fakeServer, db);

    const row = await rowOf('import-live');
    expect(row.status).toBe('failed');
    expect(row.job_reason_failure).toBe(
      '2anki.net restarted before this import finished. Import the file again.'
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('waits for the Ankify export before it fails the import, so the import is not marked failed while it still has time to finish', async () => {
    await startStuckImport('import-live');
    const statusWhenExportEnded: string[] = [];
    setAnkifyExportScheduler({
      shutdown: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        statusWhenExportEnded.push((await rowOf('import-live')).status);
      },
    } as unknown as AnkifyExportScheduler);

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(statusWhenExportEnded).toEqual(['processing']);
    expect((await rowOf('import-live')).status).toBe('failed');
  });

  it("leaves the other color's in-flight import untouched", async () => {
    await startStuckImport('import-mine');
    await db('jobs').insert({
      owner: '2',
      object_id: 'import-other-color',
      title: 'Deck',
      type: 'apkg_import',
      status: 'processing',
      last_edited_time: new Date(),
    });

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect((await rowOf('import-other-color')).status).toBe('processing');
    expect((await rowOf('import-mine')).status).toBe('failed');
  });

  it('keeps an import that finished before the shutdown done', async () => {
    await repo.create('import-done', '1', 'Deck', 'apkg_import');
    const useCase = new ImportApkgToNotionUseCase(
      {
        parse: vi.fn().mockResolvedValue(parsedDeck(1)),
      } as unknown as Mocked<ApkgPreviewService>,
      new ApkgToNotionBlocksService(),
      repo,
      () => Promise.resolve()
    );
    await useCase.execute(
      Buffer.from('apkg'),
      'parent',
      '1',
      {
        createPage: vi.fn().mockResolvedValue({ id: 'page-1' }),
        appendBlocks: vi.fn().mockResolvedValue({}),
        getPage: vi.fn().mockResolvedValue({ url: 'https://notion.so/p' }),
      } as unknown as Mocked<NotionAPIWrapper>,
      'import-done',
      { maxNotes: 100 }
    );

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect((await rowOf('import-done')).status).toBe('done');
  });
});
