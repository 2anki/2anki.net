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
import { aiBudgetEdge, resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import { createMistralEdge, type MistralEdge } from '../test/fakes/mistralEdge';
import { track } from './events/track';
import { AI_PROVIDER_CHANGED_MESSAGE } from '../lib/claude/providers/AiProviderChangedError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';

const OWNER = 60;
const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Kidney', cards: [{ q: 'What filters blood?', a: 'The nephron' }] },
]);

describe('a Claude restart for an owner who picked Mistral with the Mistral flag on', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;
  let mistral: MistralEdge;

  function saveJobSettings(settings: Record<string, string>) {
    fs.writeFileSync(
      path.join(workspaceBase, 'job-restart', 'conversion-settings.json'),
      JSON.stringify(settings)
    );
  }

  const jobRow = () => db('jobs').where({ object_id: 'job-restart' }).first();

  async function restart() {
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
    return res;
  }

  beforeAll(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        mistral.fetch(input, init)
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
    mistral = createMistralEdge();
    mistral.answers.push({ text: COMPACT_DECK_REPLY });
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test-restart');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_mistral' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-mistral-'));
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
    await db('jobs').insert({
      owner: String(OWNER),
      object_id: 'job-restart',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    storedAiProviderChoices.set(OWNER, 'mistral');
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

  it('writes the restarted cards through Mistral and records the usage as mistral', async () => {
    saveJobSettings({ 'ai-provider': 'mistral' });

    const res = await restart();

    expect(res.status).toHaveBeenCalledWith(202);
    await vi.waitFor(() => {
      expect(
        vi
          .mocked(track)
          .mock.calls.filter(([event]) => event === 'ai_usage_recorded')
      ).toHaveLength(1);
    });
    expect(mistral.requests).toHaveLength(1);
    expect(mistral.requests[0]).toMatchObject({
      model: 'mistral-large-4-0',
      reasoning_effort: 'low',
    });
    expect(
      vi
        .mocked(track)
        .mock.calls.find(([event]) => event === 'ai_usage_recorded')?.[1]
    ).toMatchObject({ userId: OWNER, props: { provider: 'mistral' } });
    expect(mockStreamFn).not.toHaveBeenCalled();
  });

  it.each([
    { why: 'was accepted for Anthropic', agreed: 'anthropic', now: 'mistral' },
    { why: 'was accepted for Mistral', agreed: 'mistral', now: 'anthropic' },
    { why: 'was accepted for Gemini', agreed: 'gemini', now: 'mistral' },
    { why: 'saved no company', agreed: null, now: 'mistral' },
  ])(
    'sends nothing to $now when the job $why, leaving the job as it was',
    async ({ agreed, now }) => {
      storedAiProviderChoices.set(OWNER, now);
      saveJobSettings({
        'claude-ai-flashcards': 'true',
        ...(agreed == null ? {} : { 'ai-provider': agreed }),
      });
      const before = await jobRow();

      const res = await restart();

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'ai_provider_changed',
        message: AI_PROVIDER_CHANGED_MESSAGE,
      });
      expect(await jobRow()).toEqual(before);
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(mistral.requests).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );

  it.each([
    { from: 'mistral', to: 'anthropic' },
    { from: 'anthropic', to: 'mistral' },
  ])(
    'sends nothing when the account moves from $from to $to between the restart and the model call',
    async ({ from, to }) => {
      storedAiProviderChoices.set(OWNER, from);
      saveJobSettings({ 'ai-provider': from });
      const claim = JobRepository.prototype.restartJob;
      vi.spyOn(JobRepository.prototype, 'restartJob').mockImplementation(
        async function (this: JobRepository, ...args) {
          storedAiProviderChoices.set(OWNER, to);
          return claim.apply(this, args);
        }
      );

      const res = await restart();

      expect(res.status).toHaveBeenCalledWith(202);
      await vi.waitFor(
        async () =>
          expect(await jobRow()).toMatchObject({
            status: 'failed',
            job_reason_failure: AI_PROVIDER_CHANGED_MESSAGE,
          }),
        { timeout: 15_000 }
      );
      expect(mistral.requests).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
    },
    20_000
  );
});
