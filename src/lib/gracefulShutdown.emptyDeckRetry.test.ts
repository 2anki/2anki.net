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
import JobRepository from '../data_layer/JobRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type UsersRepository from '../data_layer/UsersRepository';
import UploadService from '../services/UploadService';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetJobOutcomesForTesting } from '../usecases/jobs/jobOutcomes';
import { runUploadGeneration, shutdownConversionPool } from './conversionPool';
import {
  gracefulShutdown,
  resetGracefulShutdownStateForTesting,
} from './gracefulShutdown';
import {
  createWorkerTerminationError,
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

describe('gracefulShutdown with an empty deck that retries with AI', () => {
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

  it('records the retry as interrupted when the empty deck lands as the pool drains', async () => {
    let finish: () => void = () => {};
    vi.mocked(runUploadGeneration)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                ok: true,
                packages: [],
                warnings: [],
                cardFingerprints: [],
              });
          })
      )
      .mockImplementationOnce(async () => {
        await new Promise((resolve) =>
          setTimeout(resolve, DATABASE_ROUND_TRIP_MS)
        );
        throw createWorkerTerminationError();
      });
    vi.mocked(shutdownConversionPool).mockImplementationOnce(async () => {
      finish();
    });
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
    await vi.waitFor(() =>
      expect(runUploadGeneration).toHaveBeenCalledTimes(1)
    );

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(await db('jobs').where({ type: 'claude' }).first()).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });
});
