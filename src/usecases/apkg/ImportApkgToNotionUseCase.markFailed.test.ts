import { vi, type Mocked } from 'vitest';
import type { Request, Response } from 'express';
import knex, { Knex } from 'knex';

import JobRepository from '../../data_layer/JobRepository';
import ImportApkgToNotionUseCase from './ImportApkgToNotionUseCase';
import ApkgController from '../../controllers/ApkgController';
import ApkgPreviewService, {
  ParsedApkg,
} from '../../services/ApkgPreviewService/ApkgPreviewService';
import ApkgToNotionBlocksService from '../../services/ApkgToNotionBlocksService';
import DownloadService from '../../services/DownloadService';
import NotionAPIWrapper from '../../services/NotionService/NotionAPIWrapper';
import {
  failInProcessJobs,
  resetInProcessJobsForTesting,
  RESTARTED_DURING_IMPORT_REASON,
} from '../jobs/inProcessJobs';

const GENERIC_IMPORT_FAILURE =
  'Import failed. Please try again or contact support.';
const INTERNAL_ERROR_TEXT = 'socket hang up at 10.0.0.7:443 in pg-pool';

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

function parsedDeck(): ParsedApkg {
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
      notes: new Map([[1, { id: 1, mid: 1, tags: '', fields: ['F', 'B'] }]]),
      decks: new Map([[1, { id: 1, name: 'Deck' }]]),
      cards: [{ id: 1, nid: 1, did: 1, ord: 0 }],
    },
    mediaMap: new Map(),
    mediaEntries: new Map(),
    parsedAt: Date.now(),
  };
}

function databaseGoneError(): Error {
  return Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
    code: 'ECONNREFUSED',
  });
}

describe('ImportApkgToNotionUseCase when an import step rejects', () => {
  let db: Knex;
  let repo: JobRepository;

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    db = await makeDb();
    repo = new JobRepository(db);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.destroy();
  });

  function failTheFirstFailedWriteWithAConnectionBlip() {
    const realUpdate = repo.updateJobStatus.bind(repo);
    let blipped = false;
    vi.spyOn(repo, 'updateJobStatus').mockImplementation(
      (id, owner, status, ...rest) => {
        if (status === 'failed' && !blipped) {
          blipped = true;
          return Promise.reject(databaseGoneError());
        }
        return realUpdate(id, owner, status, ...rest);
      }
    );
  }

  async function runImportThatRejects(jobId: string) {
    await repo.create(jobId, '1', 'Deck', 'apkg_import');
    const notionApi = {
      createPage: vi.fn().mockRejectedValue(new Error(INTERNAL_ERROR_TEXT)),
      appendBlocks: vi.fn(),
      getPage: vi.fn(),
      uploadFile: vi.fn(),
    } as unknown as Mocked<NotionAPIWrapper>;
    const previewService = {
      parse: vi.fn().mockResolvedValue(parsedDeck()),
    } as unknown as Mocked<ApkgPreviewService>;
    const useCase = new ImportApkgToNotionUseCase(
      previewService,
      new ApkgToNotionBlocksService(),
      repo,
      () => Promise.resolve()
    );
    await useCase.execute(
      Buffer.from('apkg'),
      'parent',
      '1',
      notionApi,
      jobId,
      { maxNotes: 100 }
    );
  }

  async function pollStatus(jobId: string) {
    const controller = new ApkgController(
      {} as DownloadService,
      {} as ApkgPreviewService,
      undefined,
      undefined,
      repo
    );
    const json = vi.fn();
    const res = {
      status: vi.fn().mockReturnThis(),
      json,
      locals: { owner: '1' },
    } as unknown as Response;
    await controller.getImportStatus(
      { params: { jobId } } as unknown as Request,
      res
    );
    return json.mock.calls[0][0];
  }

  it('ends the job failed with the generic reason after the database blinks', async () => {
    failTheFirstFailedWriteWithAConnectionBlip();

    await runImportThatRejects('import-blip');

    const row = await db('jobs').where({ object_id: 'import-blip' }).first();
    expect(row.status).toBe('failed');
    expect(row.job_reason_failure).toBe(GENERIC_IMPORT_FAILURE);
  });

  it('reports failed to a later status poll, with no internal error text', async () => {
    failTheFirstFailedWriteWithAConnectionBlip();

    await runImportThatRejects('import-poll');
    const body = await pollStatus('import-poll');

    expect(body).toMatchObject({
      status: 'failed',
      error: GENERIC_IMPORT_FAILURE,
    });
    expect(JSON.stringify(body)).not.toContain(INTERNAL_ERROR_TEXT);
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
  });

  it('keeps the job failed when shutdown lands during the retry wait', async () => {
    failTheFirstFailedWriteWithAConnectionBlip();
    let reachedRetryWait!: () => void;
    const retryWaitReached = new Promise<void>((resolve) => {
      reachedRetryWait = resolve;
    });
    let releaseRetryWait!: () => void;
    const retryWaitReleased = new Promise<void>((resolve) => {
      releaseRetryWait = resolve;
    });
    const delayThatHoldsTheRetry = (ms: number) => {
      if (ms < 5000) return Promise.resolve();
      reachedRetryWait();
      return retryWaitReleased;
    };
    await repo.create('import-shutdown', '1', 'Deck', 'apkg_import');
    const useCase = new ImportApkgToNotionUseCase(
      {
        parse: vi.fn().mockResolvedValue(parsedDeck()),
      } as unknown as Mocked<ApkgPreviewService>,
      new ApkgToNotionBlocksService(),
      repo,
      delayThatHoldsTheRetry
    );
    const notionApi = {
      createPage: vi.fn().mockRejectedValue(new Error(INTERNAL_ERROR_TEXT)),
      appendBlocks: vi.fn(),
      getPage: vi.fn(),
      uploadFile: vi.fn(),
    } as unknown as Mocked<NotionAPIWrapper>;

    const importRun = useCase.execute(
      Buffer.from('apkg'),
      'parent',
      '1',
      notionApi,
      'import-shutdown',
      { maxNotes: 100 }
    );
    await retryWaitReached;
    await failInProcessJobs(repo);
    const atShutdown = await db('jobs')
      .where({ object_id: 'import-shutdown' })
      .first();
    releaseRetryWait();
    await importRun;
    const afterRetry = await db('jobs')
      .where({ object_id: 'import-shutdown' })
      .first();

    expect(atShutdown).toMatchObject({
      status: 'failed',
      job_reason_failure: RESTARTED_DURING_IMPORT_REASON,
    });
    expect(afterRetry).toMatchObject({
      status: 'failed',
      job_reason_failure: GENERIC_IMPORT_FAILURE,
    });
  });
});
