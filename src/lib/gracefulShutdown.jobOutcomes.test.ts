import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import type http from 'http';
import knex, { Knex } from 'knex';

const pool = vi.hoisted(() => ({
  stragglers: [] as ((reason: Error) => void)[],
}));

vi.mock('./conversionPool', async () => {
  const actual =
    await vi.importActual<typeof import('./conversionPool')>(
      './conversionPool'
    );
  const { createWorkerTerminationError } = await vi.importActual<
    typeof import('./workerTermination')
  >('./workerTermination');
  const neverFinishes = () =>
    new Promise((_, reject) => {
      pool.stragglers.push(reject);
    });
  return {
    ...actual,
    describeConversionPool: () => null,
    runConversion: vi.fn(neverFinishes),
    runUploadGeneration: vi.fn(neverFinishes),
    shutdownConversionPool: vi.fn(async () => {
      for (const reject of pool.stragglers.splice(0)) {
        reject(createWorkerTerminationError());
      }
    }),
  };
});

const connection = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../data_layer', async () => ({
  ...(await vi.importActual<typeof import('../data_layer')>('../data_layer')),
  getDatabase: () => connection.db,
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('./storage/StorageHandler', () => ({
  default: class {
    uniqify = (name: string) => `${name}.apkg`;
    uploadFile = async () => {};
  },
}));

import JobRepository from '../data_layer/JobRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type UsersRepository from '../data_layer/UsersRepository';
import NotionController from '../controllers/NotionController';
import type NotionService from '../services/NotionService';
import UploadService from '../services/UploadService';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import {
  drainJobOutcomes,
  resetJobOutcomesForTesting,
  trackJobOutcome,
} from '../usecases/jobs/jobOutcomes';
import { ResumeInterruptedNotionJobsUseCase } from '../usecases/jobs/ResumeInterruptedNotionJobsUseCase';
import {
  runConversion,
  runUploadGeneration,
  shutdownConversionPool,
} from './conversionPool';
import type Package from './parser/Package';
import {
  gracefulShutdown,
  POOL_DRAIN_TIMEOUT_MS,
  resetGracefulShutdownStateForTesting,
  SHUTDOWN_TIMEOUT_MS,
} from './gracefulShutdown';
import {
  createWorkerTerminationError,
  NOTION_RESUMING_REASON,
  WORKER_INTERRUPTED_REASON,
} from './workerTermination';

const fakeServer = {
  close: (cb?: () => void) => {
    cb?.();
    return fakeServer;
  },
  closeIdleConnections: () => {},
} as unknown as http.Server;

const DATABASE_ROUND_TRIP_MS = 20;

function respond() {
  let status = 0;
  let body: unknown = null;
  const res = {
    locals: { owner: '42', subscriber: true },
    headersSent: false,
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (payload: unknown) => {
      body = payload;
      return res;
    },
    set: () => res,
    send: () => res,
  };
  return {
    res: res as unknown as express.Response,
    status: () => status,
    body: () => body,
  };
}

describe('gracefulShutdown with conversions the pool drain cut off', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;
  let databaseClosed: boolean;

  beforeEach(async () => {
    resetGracefulShutdownStateForTesting();
    resetJobOutcomesForTesting();
    pool.stragglers.length = 0;
    databaseClosed = false;
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'job-outcomes-'));
    process.env.WORKSPACE_BASE = workspaceBase;
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    connection.db = db;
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
    const write = JobRepository.prototype.updateJobStatus;
    vi.spyOn(JobRepository.prototype, 'updateJobStatus').mockImplementation(
      async function (this: JobRepository, ...args) {
        await new Promise((resolve) =>
          setTimeout(resolve, DATABASE_ROUND_TRIP_MS)
        );
        if (databaseClosed) throw new Error('aborted');
        return write.apply(this, args);
      }
    );
    vi.spyOn(db, 'destroy').mockImplementation(async () => {
      databaseClosed = true;
    });
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetJobOutcomesForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  it('records a Notion conversion as interrupted, so the next process resumes it', async () => {
    const response = respond();
    await new NotionController({
      getNotionAPI: vi.fn(),
    } as unknown as NotionService).convert(
      {
        body: { id: 'page-abc', type: 'page', title: 'Deck' },
        headers: {},
        cookies: {},
      } as unknown as express.Request,
      response.res
    );
    expect(response.status()).toBe(202);

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(await rowOf('page-abc')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: NOTION_RESUMING_REASON,
    });
  });

  it('records a resumed Notion conversion as interrupted', async () => {
    const now = new Date('2026-12-21T10:00:00.000Z');
    await db('jobs').insert({
      owner: '42',
      object_id: 'page-resumed',
      title: 'Deck',
      type: 'page',
      status: 'interrupted',
      job_reason_failure: NOTION_RESUMING_REASON,
      last_edited_time: new Date(now.getTime() - 60_000),
    });
    const summary = await new ResumeInterruptedNotionJobsUseCase({
      jobs: new JobRepository(db),
      users: { getCardUsage: vi.fn() },
      paying: { execute: async () => true },
      dispatch: runConversion,
    }).execute(now);
    expect(summary.resumed).toBe(1);

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(await rowOf('page-resumed')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });

  it('records a background upload as interrupted', async () => {
    const response = respond();
    const service = new UploadService(
      {} as IUploadRepository,
      new JobRepository(db),
      {
        getCardOptions: vi.fn().mockResolvedValue(null),
        latestAiToggleEventName: vi
          .fn()
          .mockResolvedValue('upload_ai_turned_off'),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const buffer = Buffer.from('slides');
    await service.handleUpload(
      {
        files: [
          {
            originalname: 'lecture.pptx',
            mimetype:
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            buffer,
            size: buffer.length,
          },
        ],
        body: {},
        headers: {},
        cookies: {},
        path: '/api/upload/file',
      } as unknown as express.Request,
      response.res
    );
    expect(response.status()).toBe(202);
    const { jobId } = response.body() as { jobId: string };
    await vi.waitFor(() => expect(pool.stragglers).toHaveLength(1));

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(await rowOf(jobId)).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });

  it('stores a background upload that finishes as the pool drains', async () => {
    let finish: () => void = () => {};
    vi.mocked(runUploadGeneration).mockImplementationOnce(
      (task) =>
        new Promise((resolve) => {
          finish = () => {
            const apkgPath = path.join(task.workspace.location, 'Deck.apkg');
            fs.writeFileSync(apkgPath, 'apkg');
            resolve({
              ok: true,
              packages: [{ name: 'Deck', cardCount: 1, apkgPath } as Package],
              warnings: [],
              cardFingerprints: [],
            });
          };
        })
    );
    vi.mocked(shutdownConversionPool).mockImplementationOnce(async () => {
      finish();
    });
    let storedBeforeClose = false;
    const update = vi.fn(async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, DATABASE_ROUND_TRIP_MS)
      );
      storedBeforeClose = !databaseClosed;
    });
    const response = respond();
    const service = new UploadService(
      { update } as unknown as IUploadRepository,
      new JobRepository(db),
      {
        getCardOptions: vi.fn().mockResolvedValue(null),
        latestAiToggleEventName: vi
          .fn()
          .mockResolvedValue('upload_ai_turned_off'),
        incrementCardUsage: vi.fn(),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const buffer = Buffer.from('slides');
    await service.handleUpload(
      {
        files: [
          {
            originalname: 'lecture.pptx',
            mimetype:
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            buffer,
            size: buffer.length,
          },
        ],
        body: {},
        headers: {},
        cookies: {},
        path: '/api/upload/file',
      } as unknown as express.Request,
      response.res
    );
    const { jobId } = response.body() as { jobId: string };
    await vi.waitFor(() =>
      expect(runUploadGeneration).toHaveBeenCalledTimes(1)
    );

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(storedBeforeClose).toBe(true);
    expect(await rowOf(jobId)).toBeUndefined();
  });

  it('waits for an outcome that a tracked chain registers during the wait', async () => {
    const roundTrip = () =>
      new Promise<void>((resolve) =>
        setTimeout(resolve, DATABASE_ROUND_TRIP_MS)
      );
    let written = false;
    trackJobOutcome(
      roundTrip().then(() => {
        trackJobOutcome(
          roundTrip().then(() => {
            written = true;
          })
        );
      })
    );

    expect(await drainJobOutcomes(5_000)).toBe(0);
    expect(written).toBe(true);
  });

  it('still leaves the write time when the pool drain ran to its own timeout', async () => {
    vi.useFakeTimers();
    let recorded = false;
    vi.mocked(shutdownConversionPool).mockImplementationOnce(async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, POOL_DRAIN_TIMEOUT_MS)
      );
      trackJobOutcome(
        new Promise<void>((resolve) =>
          setTimeout(() => {
            recorded = !databaseClosed;
            resolve();
          }, 500)
        )
      );
    });

    const done = gracefulShutdown('SIGINT', fakeServer, db);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_TIMEOUT_MS - 1);
    await done;

    expect(recorded).toBe(true);
    expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('records every Notion conversion a full pool drain cuts off, though they outnumber the connections', async () => {
    const pageIds = ['page-1', 'page-2', 'page-3', 'page-4'];
    expect(pageIds.length).toBeGreaterThan(db.client.pool.max);
    for (const id of pageIds) {
      const response = respond();
      await new NotionController({
        getNotionAPI: vi.fn(),
      } as unknown as NotionService).convert(
        {
          body: { id, type: 'page', title: 'Deck' },
          headers: {},
          cookies: {},
        } as unknown as express.Request,
        response.res
      );
      expect(response.status()).toBe(202);
    }
    vi.useFakeTimers();
    const rejectStragglers = vi.mocked(shutdownConversionPool);
    rejectStragglers.mockImplementationOnce(async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, POOL_DRAIN_TIMEOUT_MS)
      );
      for (const reject of pool.stragglers.splice(0)) {
        reject(createWorkerTerminationError());
      }
    });
    const unhandled: unknown[] = [];
    const noteUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', noteUnhandled);

    const done = gracefulShutdown('SIGINT', fakeServer, db);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_TIMEOUT_MS - 1);
    await done;
    vi.useRealTimers();
    process.off('unhandledRejection', noteUnhandled);

    const rows = await db('jobs')
      .whereIn('object_id', pageIds)
      .select('status', 'job_reason_failure');
    expect(rows).toEqual(
      pageIds.map(() => ({
        status: 'interrupted',
        job_reason_failure: NOTION_RESUMING_REASON,
      }))
    );
    expect(unhandled).toEqual([]);
    expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('closes the database before the hard exit when a write hangs after a full pool drain', async () => {
    vi.useFakeTimers();
    trackJobOutcome(new Promise(() => {}));
    vi.mocked(shutdownConversionPool).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(), POOL_DRAIN_TIMEOUT_MS);
        })
    );

    const done = gracefulShutdown('SIGINT', fakeServer, db);
    await vi.advanceTimersByTimeAsync(SHUTDOWN_TIMEOUT_MS - 1);
    await done;

    expect(databaseClosed).toBe(true);
    expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(console.warn).toHaveBeenCalledWith(
      '[shutdown] 1 job outcome(s) still unrecorded'
    );
  });

  it('logs a write that fails by its class instead of leaving the rejection unhandled', async () => {
    trackJobOutcome(Promise.reject(new TypeError('connection string')));

    expect(await drainJobOutcomes(1_000)).toBe(0);

    expect(console.error).toHaveBeenCalledWith(
      '[jobs/outcome] could not record how a job ended',
      { error: 'TypeError' }
    );
  });
});
