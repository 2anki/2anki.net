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

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('./events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../data_layer/createAiGiftReaders', () => {
  const noGift = () => ({
    isEnabled: async () => false,
    findGrant: async () => null,
    giftCostSince: async () => 0,
    now: () => new Date(),
    planSpent: async () => false,
    startGrant: async () => null,
  });
  return {
    getAiGiftReaders: noGift,
    createAiGiftReaders: noGift,
    markAiGiftFirstUse: async () => undefined,
  };
});

vi.mock('./events/track', () => ({ track: vi.fn() }));

import JobRepository from '../data_layer/JobRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type UsersRepository from '../data_layer/UsersRepository';
import UploadService from './UploadService';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetInProcessJobsForTesting } from '../usecases/jobs/inProcessJobs';
import { resetJobOutcomesForTesting } from '../usecases/jobs/jobOutcomes';
import { resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import { createOpenAIEdge, type OpenAIEdge } from '../test/fakes/openaiEdge';
import { track } from './events/track';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';

const OWNER = 50;
const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Kidney', cards: [{ q: 'What filters blood?', a: 'The nephron' }] },
]);

describe('a Claude restart for an owner who picked OpenAI with the OpenAI flag on', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;
  let openai: OpenAIEdge;

  beforeAll(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        openai.fetch(input, init)
      )
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    resetJobOutcomesForTesting();
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    vi.mocked(track).mockClear();
    openai = createOpenAIEdge();
    openai.answers.push({ text: COMPACT_DECK_REPLY });
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-restart');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_openai' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-openai-'));
    process.env.WORKSPACE_BASE = workspaceBase;
    fs.mkdirSync(path.join(workspaceBase, 'job-restart'));
    fs.writeFileSync(
      path.join(workspaceBase, 'job-restart', 'page.html'),
      '<html><body><p>The nephron filters blood.</p></body></html>'
    );
    fs.writeFileSync(
      path.join(workspaceBase, 'job-restart', 'conversion-settings.json'),
      JSON.stringify({ 'ai-provider': 'openai' })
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
    await db('jobs').insert({
      owner: String(OWNER),
      object_id: 'job-restart',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    storedAiProviderChoices.set(OWNER, 'openai');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetInProcessJobsForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  it('writes the restarted cards through OpenAI, unstored, and records the usage as openai', async () => {
    const res = {
      locals: { owner: OWNER, subscriber: true },
      status: vi.fn(),
      json: vi.fn(),
    };
    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);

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

    expect(res.status).toHaveBeenCalledWith(202);
    await vi.waitFor(() => {
      expect(
        vi
          .mocked(track)
          .mock.calls.filter(([event]) => event === 'ai_usage_recorded')
      ).toHaveLength(1);
    });
    expect(openai.requests).toHaveLength(1);
    expect(openai.requests[0]).toMatchObject({
      model: 'gpt-6.2-sol',
      store: false,
    });
    expect(
      vi
        .mocked(track)
        .mock.calls.find(([event]) => event === 'ai_usage_recorded')?.[1]
    ).toMatchObject({ userId: OWNER, props: { provider: 'openai' } });
    expect(mockStreamFn).not.toHaveBeenCalled();
  });
});
