import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import knex, { Knex } from 'knex';

const { mockStreamFn } = vi.hoisted(() => ({ mockStreamFn: vi.fn() }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn } };
    }),
  };
});

vi.mock('../lib/htmlRead/readHtmlOffThread', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/htmlRead/readHtmlOffThread')>();
  return { ...actual, readHtmlOffThread: vi.fn() };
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
import { readHtmlOffThread } from '../lib/htmlRead/readHtmlOffThread';
import {
  ConversionQueueRefusedError,
  type QueueRefusalReason,
} from '../lib/workerTermination';
import {
  HTML_NESTED_TOO_DEEPLY_REASON,
  jobFailureReasonFromError,
} from '../usecases/jobs/jobFailureReason';

const readMock = vi.mocked(readHtmlOffThread);

describe('a Claude restart whose page read the busy reader turns away', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    resetJobOutcomesForTesting();
    mockStreamFn.mockReset();
    readMock.mockReset();
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-read-refused-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
    fs.mkdirSync(path.join(workspaceBase, 'job-restart'));
    fs.writeFileSync(
      path.join(workspaceBase, 'job-restart', 'page.html'),
      '<html><body><p>The nephron filters blood.</p></body></html>'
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
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetInProcessJobsForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  it.each<QueueRefusalReason>(['owner_queue_full', 'lane_busy'])(
    'ends the job refused as %s with the try-again reason, not the nesting one',
    async (reason) => {
      readMock.mockRejectedValue(new ConversionQueueRefusedError(reason, 0));
      await db('jobs').insert({
        owner: '42',
        object_id: 'job-restart',
        title: 'Deck',
        type: 'claude',
        status: 'failed',
        last_edited_time: new Date(),
      });
      const res = {
        locals: { owner: 42 },
        status: () => res,
        json: () => res,
      };

      await new UploadService(
        {} as IUploadRepository,
        new JobRepository(db),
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

      await vi.waitFor(async () => {
        const job = await db('jobs')
          .where({ object_id: 'job-restart' })
          .first();
        expect(job.status).toBe('failed');
        expect(job.job_reason_failure).not.toBeNull();
      });
      const job = await db('jobs').where({ object_id: 'job-restart' }).first();
      expect(readMock).toHaveBeenCalledWith(
        'claudeDocument',
        expect.anything(),
        'user:42'
      );
      expect(job.job_reason_failure).not.toBe(HTML_NESTED_TOO_DEEPLY_REASON);
      expect(job.job_reason_failure).toBe(
        jobFailureReasonFromError(new Error('anything else'), 'job-restart')
      );
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );
});
