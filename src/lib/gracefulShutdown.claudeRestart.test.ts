import { vi, type MockInstance } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import type http from 'http';
import knex, { Knex } from 'knex';

vi.mock('./conversionPool', async () => {
  const actual =
    await vi.importActual<typeof import('./conversionPool')>(
      './conversionPool'
    );
  return {
    ...actual,
    shutdownConversionPool: vi.fn(),
    describeConversionPool: vi.fn(() => null),
  };
});

const mockGenerateDeckInfo = vi.fn();
vi.mock('./claude/ClaudeService', async () => {
  const actual = await vi.importActual<typeof import('./claude/ClaudeService')>(
    './claude/ClaudeService'
  );
  return {
    ...actual,
    generateDeckInfo: (...args: unknown[]) => mockGenerateDeckInfo(...args),
  };
});

vi.mock('../data_layer/createAiGiftReaders', () => ({
  getAiGiftReaders: () => ({
    isEnabled: async () => false,
    findGrant: async () => null,
    giftCostSince: async () => 0,
    now: () => new Date(),
    planSpent: async () => false,
    startGrant: async () => null,
  }),
}));

vi.mock('./featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: vi.fn().mockResolvedValue(false),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import JobRepository from '../data_layer/JobRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type UsersRepository from '../data_layer/UsersRepository';
import UploadService from '../services/UploadService';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetInProcessJobsForTesting } from '../usecases/jobs/inProcessJobs';
import { resetJobOutcomesForTesting } from '../usecases/jobs/jobOutcomes';
import { shutdownConversionPool } from './conversionPool';
import { WORKER_INTERRUPTED_REASON } from './workerTermination';
import {
  gracefulShutdown,
  resetGracefulShutdownStateForTesting,
} from './gracefulShutdown';

const fakeServer = {
  close: (cb?: () => void) => {
    cb?.();
    return fakeServer;
  },
  closeIdleConnections: () => {},
} as unknown as http.Server;

function restartResponse() {
  let status = 0;
  const res = {
    locals: { owner: 42 },
    status: (code: number) => {
      status = code;
      return res;
    },
    json: () => res,
  };
  return {
    res: res as unknown as express.Response,
    status: () => status,
  };
}

describe('gracefulShutdown with a Claude restart running in this process', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;
  let jobRepository: JobRepository;

  beforeEach(async () => {
    resetGracefulShutdownStateForTesting();
    resetInProcessJobsForTesting();
    resetJobOutcomesForTesting();
    mockGenerateDeckInfo.mockReset();
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'shutdown-claude-restart-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
    fs.mkdirSync(path.join(workspaceBase, 'job-restart'));
    fs.writeFileSync(
      path.join(workspaceBase, 'job-restart', 'page.html'),
      '<html><body>Q/A</body></html>'
    );
    db = knex({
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
      t.unique(['object_id', 'owner']);
    });
    jobRepository = new JobRepository(db);
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(db, 'destroy').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetInProcessJobsForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  async function startRestart(
    generate: (onProgress: (step: string) => Promise<void>) => Promise<unknown>
  ) {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-restart',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    mockGenerateDeckInfo.mockImplementation(
      (_content, _media, _instructions, onProgress) => generate(onProgress)
    );
    const service = new UploadService(
      {} as IUploadRepository,
      jobRepository,
      {
        getCardOptions: vi.fn().mockResolvedValue(null),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const response = restartResponse();
    await service.restartClaudeJob(
      {
        params: { jobId: 'job-restart' },
        body: {},
      } as unknown as express.Request,
      response.res
    );
    expect(response.status()).toBe(202);
  }

  it('marks the restart interrupted, so Restart can claim it again, though it wrote progress after the new color booted', async () => {
    await startRestart(async (onProgress) => {
      await onProgress('step2_creating_flashcards');
      return new Promise(() => {});
    });
    await vi.waitFor(async () => {
      expect((await rowOf('job-restart')).status).toBe(
        'step2_creating_flashcards'
      );
    });

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(await rowOf('job-restart')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
    expect(await jobRepository.restartJob('job-restart', '42')).toMatchObject({
      status: 'started',
    });
  });

  it('names the restart by its job number, not its workspace id, when the shutdown write fails', async () => {
    await startRestart(async (onProgress) => {
      await onProgress('step2_creating_flashcards');
      return new Promise(() => {});
    });
    await vi.waitFor(async () => {
      expect((await rowOf('job-restart')).status).toBe(
        'step2_creating_flashcards'
      );
    });
    const jobNumber = (await rowOf('job-restart')).id;
    vi.spyOn(JobRepository.prototype, 'updateJobStatus').mockRejectedValue(
      new Error('write failed for /workspaces/job-restart')
    );

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect(jobNumber).toEqual(expect.any(Number));
    expect(console.error).toHaveBeenCalledWith(
      '[shutdown] Could not end an in-process job',
      expect.objectContaining({ job: jobNumber })
    );
  });

  describe('when the restart fails during the shutdown', () => {
    let databaseClosed: boolean;
    let unhandled: unknown[];
    const noteUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };

    beforeEach(() => {
      databaseClosed = false;
      unhandled = [];
      process.on('unhandledRejection', noteUnhandled);
      const write = JobRepository.prototype.updateJobStatus;
      vi.spyOn(JobRepository.prototype, 'updateJobStatus').mockImplementation(
        async function (this: JobRepository, ...args) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (databaseClosed) throw new Error('aborted');
          return write.apply(this, args);
        }
      );
      vi.mocked(db.destroy).mockImplementation(async () => {
        databaseClosed = true;
      });
    });

    afterEach(() => {
      process.off('unhandledRejection', noteUnhandled);
    });

    async function startFailableRestart() {
      let fail: (error: Error) => void = () => {};
      await startRestart(async (onProgress) => {
        await onProgress('step2_creating_flashcards');
        return new Promise((_, reject) => {
          fail = reject;
        });
      });
      await vi.waitFor(async () => {
        expect((await rowOf('job-restart')).status).toBe(
          'step2_creating_flashcards'
        );
      });
      return (error: Error) => fail(error);
    }

    it('records a restart that fails while the pool drains before the database closes', async () => {
      const fail = await startFailableRestart();
      vi.mocked(shutdownConversionPool).mockImplementationOnce(async () => {
        fail(new Error('Claude made nothing'));
        await new Promise((resolve) => setImmediate(resolve));
      });

      await gracefulShutdown('SIGINT', fakeServer, db);

      expect((await rowOf('job-restart')).status).toBe('failed');
      expect(unhandled).toEqual([]);
      expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
    });

    it('logs a failure write the closed database refuses instead of leaving the rejection unhandled', async () => {
      const fail = await startFailableRestart();
      vi.mocked(db.destroy).mockImplementation(async () => {
        databaseClosed = true;
        fail(new Error('Claude made nothing'));
      });

      await gracefulShutdown('SIGINT', fakeServer, db);

      await vi.waitFor(() =>
        expect(console.error).toHaveBeenCalledWith(
          '[jobs/outcome] could not record how a job ended',
          { error: 'Error' }
        )
      );
      expect(unhandled).toEqual([]);
      expect(process.exit).toHaveBeenCalledExactlyOnceWith(0);
      expect(await rowOf('job-restart')).toMatchObject({
        status: 'interrupted',
        job_reason_failure: WORKER_INTERRUPTED_REASON,
      });
    });
  });

  it('leaves a restart that already ended alone', async () => {
    await startRestart(() => Promise.reject(new Error('Claude made nothing')));
    await vi.waitFor(async () => {
      expect((await rowOf('job-restart')).status).toBe('failed');
    });

    await gracefulShutdown('SIGINT', fakeServer, db);

    expect((await rowOf('job-restart')).status).toBe('failed');
  });
});
