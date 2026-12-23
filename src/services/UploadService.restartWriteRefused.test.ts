import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import knex, { Knex } from 'knex';

const mockGenerateDeckInfo = vi.fn();
vi.mock('../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../lib/claude/ClaudeService')
  >('../lib/claude/ClaudeService');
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

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: vi.fn().mockResolvedValue(false),
}));

vi.mock('./events/track', () => ({ track: vi.fn() }));

import JobRepository from '../data_layer/JobRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type UsersRepository from '../data_layer/UsersRepository';
import UploadService from './UploadService';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetInProcessJobsForTesting } from '../usecases/jobs/inProcessJobs';
import { resetJobOutcomesForTesting } from '../usecases/jobs/jobOutcomes';

describe('a Claude restart whose failure write a database error refuses, with no shutdown', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;
  let unhandled: unknown[];
  const noteUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    resetJobOutcomesForTesting();
    mockGenerateDeckInfo.mockReset();
    unhandled = [];
    process.on('unhandledRejection', noteUnhandled);
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-write-refused-')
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
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    process.off('unhandledRejection', noteUnhandled);
    vi.restoreAllMocks();
    resetInProcessJobsForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  it('logs the refused write and keeps the server running instead of leaving the rejection unhandled', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-restart',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    const jobRepository = new JobRepository(db);
    const write = JobRepository.prototype.updateJobStatus;
    vi.spyOn(JobRepository.prototype, 'updateJobStatus').mockImplementation(
      async function (this: JobRepository, ...args) {
        if (args[2] === 'failed') throw new Error('connection reset');
        return write.apply(this, args);
      }
    );
    mockGenerateDeckInfo.mockRejectedValue(new Error('Claude made nothing'));
    let status = 0;
    const res = {
      locals: { owner: 42 },
      status: (code: number) => {
        status = code;
        return res;
      },
      json: () => res,
    };

    await new UploadService(
      {} as IUploadRepository,
      jobRepository,
      {
        getCardOptions: vi.fn().mockResolvedValue(null),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    ).restartClaudeJob(
      {
        params: { jobId: 'job-restart' },
        body: {},
      } as unknown as express.Request,
      res as unknown as express.Response
    );

    expect(status).toBe(202);
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        '[jobs/outcome] could not record how a job ended',
        { error: 'Error' }
      )
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
    expect(process.exit).not.toHaveBeenCalled();
  });
});
