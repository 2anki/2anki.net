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
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
  unconfirmedAccounts,
} from '../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../test/fakes/builtCardModelProviders';
import {
  REJECTED_400,
  captureProviderRequests,
} from '../test/fakes/providerRequests';
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';
import { AI_PROVIDER_CHANGED_MESSAGE } from '../lib/claude/providers/AiProviderChangedError';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../lib/claude/providers/AiProviderUnavailableError';

const OWNER = 47;

describe('a Claude restart for an owner whose stored AI provider is not offered', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    resetJobOutcomesForTesting();
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-ai-provider-')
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
    await db('jobs').insert({
      owner: String(OWNER),
      object_id: 'job-restart',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    storedAiProviderChoices.set(OWNER, 'openai');
    spendEveryCredit();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    restoreBuiltProviders();
    resetInProcessJobsForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  function saveJobSettings(settings: Record<string, string>) {
    fs.writeFileSync(
      path.join(workspaceBase, 'job-restart', 'conversion-settings.json'),
      JSON.stringify(settings)
    );
  }

  const jobRow = () => db('jobs').where({ object_id: 'job-restart' }).first();

  function giftReaderSpies() {
    return {
      isEnabled: vi.fn().mockResolvedValue(true),
      findGrant: vi.fn().mockResolvedValue(null),
      giftCostSince: vi.fn().mockResolvedValue(0),
      now: () => new Date(),
      planSpent: vi.fn().mockResolvedValue(true),
      startGrant: vi.fn().mockResolvedValue(null),
    };
  }

  async function restartAs(
    locals: Record<string, unknown>,
    giftReaders: ReturnType<typeof giftReaderSpies>
  ) {
    const res = {
      locals: { owner: OWNER, ...locals },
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
      ...fakeUploadServiceDeps(),
      undefined,
      () => giftReaders
    ).restartClaudeJob(
      {
        params: { jobId: 'job-restart' },
        body: {},
      } as unknown as express.Request,
      res as unknown as express.Response
    );
    return res;
  }

  it.each([
    ['a free owner', {}],
    ['a paying owner', { subscriber: true }],
  ])(
    'with no credits left, %s gets a 409 with the provider refusal, the job row untouched, with no balance or gift read and no model call',
    async (_label, locals) => {
      saveJobSettings({ 'ai-provider': 'openai' });
      const before = await jobRow();
      const giftReaders = giftReaderSpies();

      const res = await restartAs(locals, giftReaders);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'ai_provider_unavailable',
        message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
      });
      expect(
        await db('jobs').where({ object_id: 'job-restart' }).first()
      ).toEqual(before);
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(giftReaders.findGrant).not.toHaveBeenCalled();
      expect(giftReaders.isEnabled).not.toHaveBeenCalled();
      expect(giftReaders.planSpent).not.toHaveBeenCalled();
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );

  it('restarts on a built provider for the ops owner while its flag is off', async () => {
    saveJobSettings({ 'ai-provider': 'openai' });
    resetAiBudgetEdge();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    onlyBuiltProviders('anthropic', 'openai');
    storedAiProviderChoices.set(OWNER, 'openai');
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);

    const res = await restartAs({ subscriber: true }, giftReaderSpies());

    expect(res.status).not.toHaveBeenCalledWith(409);
    await vi.waitFor(
      () =>
        expect([...new Set(fakeProviderCalls)]).toEqual([
          'openai.writeChunkCards',
        ]),
      { timeout: 15_000 }
    );
    expect(mockStreamFn).not.toHaveBeenCalled();
  }, 20_000);

  it('restarts on OpenAI itself for the ops owner while its flag is off', async () => {
    saveJobSettings({ 'ai-provider': 'openai' });
    resetAiBudgetEdge();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    const requests = captureProviderRequests(REJECTED_400);

    const res = await restartAs({ subscriber: true }, giftReaderSpies());

    expect(res.status).toHaveBeenCalledWith(202);
    await vi.waitFor(() => expect(requests.openai.requests).toHaveLength(1), {
      timeout: 15_000,
    });
    expect(requests.elsewhere).toEqual([]);
    expect(mockStreamFn).not.toHaveBeenCalled();
  }, 20_000);

  it('refuses any other account with the OpenAI key set and its flag off', async () => {
    saveJobSettings({ 'ai-provider': 'openai' });
    resetAiBudgetEdge();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    storedAccountEmails.set(OWNER, 'learner@example.com');
    const requests = captureProviderRequests();

    const res = await restartAs({ subscriber: true }, giftReaderSpies());

    expect(res.status).toHaveBeenCalledWith(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
    expect(mockStreamFn).not.toHaveBeenCalled();
  });

  it('refuses the ops owner address while it is unconfirmed with the OpenAI key set and its flag off', async () => {
    saveJobSettings({ 'ai-provider': 'openai' });
    resetAiBudgetEdge();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    unconfirmedAccounts.add(OWNER);
    const requests = captureProviderRequests();

    const res = await restartAs({ subscriber: true }, giftReaderSpies());

    expect(res.status).toHaveBeenCalledWith(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
    expect(mockStreamFn).not.toHaveBeenCalled();
  });

  describe('with both companies on offer', () => {
    const allProviderCalls = () => [...new Set(fakeProviderCalls)];

    beforeEach(() => {
      resetAiBudgetEdge();
      vi.stubEnv('OPENAI_API_KEY', 'sk-test');
      onlyBuiltProviders('anthropic', 'openai');
      storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    });

    it.each([
      { why: 'was accepted for Anthropic', agreed: 'anthropic', now: 'openai' },
      { why: 'was accepted for OpenAI', agreed: 'openai', now: 'anthropic' },
      { why: 'saved no company', agreed: null, now: 'openai' },
      { why: 'saved an unknown company', agreed: 'claude', now: 'openai' },
    ])(
      'sends nothing to $now when the job $why, leaving the job as it was',
      async ({ agreed, now }) => {
        storedAiProviderChoices.set(OWNER, now);
        saveJobSettings({
          'claude-ai-flashcards': 'true',
          ...(agreed == null ? {} : { 'ai-provider': agreed }),
        });
        const before = await jobRow();

        const res = await restartAs({ subscriber: true }, giftReaderSpies());

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
          code: 'ai_provider_changed',
          message: AI_PROVIDER_CHANGED_MESSAGE,
        });
        expect(await jobRow()).toEqual(before);
        expect(aiBudgetEdge.balanceReads).toBe(0);
        expect(fakeProviderCalls).toEqual([]);
      }
    );

    it('sends nothing for a job with no saved settings once the account left Anthropic', async () => {
      const res = await restartAs({ subscriber: true }, giftReaderSpies());

      expect(res.status).toHaveBeenCalledWith(409);
      expect(fakeProviderCalls).toEqual([]);
    });

    it.each<Record<string, string> | null>([
      null,
      {},
      { 'claude-ai-flashcards': 'true' },
    ])(
      'still restarts an older job on Anthropic when its settings are %o',
      async (settings) => {
        storedAiProviderChoices.delete(OWNER);
        if (settings != null) saveJobSettings(settings);

        const res = await restartAs({ subscriber: true }, giftReaderSpies());

        expect(res.status).toHaveBeenCalledWith(202);
        await vi.waitFor(
          () =>
            expect(allProviderCalls()).toEqual(['anthropic.writeChunkCards']),
          { timeout: 15_000 }
        );
      },
      20_000
    );

    it('sends nothing when the account switches between the restart and the model call', async () => {
      storedAiProviderChoices.set(OWNER, 'anthropic');
      saveJobSettings({ 'ai-provider': 'anthropic' });
      const claim = JobRepository.prototype.restartJob;
      vi.spyOn(JobRepository.prototype, 'restartJob').mockImplementation(
        async function (this: JobRepository, ...args) {
          storedAiProviderChoices.set(OWNER, 'openai');
          return claim.apply(this, args);
        }
      );

      const res = await restartAs({ subscriber: true }, giftReaderSpies());

      expect(res.status).toHaveBeenCalledWith(202);
      await vi.waitFor(
        async () => expect(await jobRow()).toMatchObject({ status: 'failed' }),
        { timeout: 15_000 }
      );
      expect(fakeProviderCalls).toEqual([]);
    }, 20_000);

    it.each([
      { why: 'was not an AI job', type: 'conversion', flag: 'true' },
      { why: 'had AI turned off', type: 'claude', flag: 'false' },
    ])('runs no AI for a job that $why', async ({ type, flag }) => {
      storedAiProviderChoices.set(OWNER, 'anthropic');
      await db('jobs').update({ type });
      saveJobSettings({
        'claude-ai-flashcards': flag,
        'ai-provider': 'anthropic',
      });
      const before = await jobRow();

      const res = await restartAs({ subscriber: true }, giftReaderSpies());

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'nothing_to_restart' })
      );
      expect(await jobRow()).toEqual(before);
      expect(fakeProviderCalls).toEqual([]);
    });
  });
});
