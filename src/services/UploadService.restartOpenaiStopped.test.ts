import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import knex, { Knex } from 'knex';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class AcceptingS3Client {
    async send() {
      return {};
    }
  }
  return { ...actual, S3Client: AcceptingS3Client };
});

vi.mock('../lib/anki/CardGenerator', async () => {
  const { PythonZeroCardsError } =
    await import('../lib/anki/PythonZeroCardsError');
  return {
    __esModule: true,
    default: class FakePythonCardGenerator {
      constructor(private readonly currentDirectory: string) {}
      async run(): Promise<string> {
        const deckInfo = JSON.parse(
          fs.readFileSync(
            path.join(this.currentDirectory, 'deck_info.json'),
            'utf8'
          )
        ) as { cards: unknown[] }[];
        const cards = deckInfo.reduce(
          (sum, deck) => sum + deck.cards.length,
          0
        );
        if (cards === 0) throw new PythonZeroCardsError('no cards to write');
        const apkgPath = path.join(this.currentDirectory, 'restarted.apkg');
        fs.writeFileSync(apkgPath, `cards:${cards}`);
        return fs.realpathSync(apkgPath);
      }
    },
  };
});

vi.mock('./EmailService/EmailService', () => ({
  getDefaultEmailService: () => email,
}));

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

vi.mock(
  '../data_layer/ConversionResultCacheRepository',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../data_layer/ConversionResultCacheRepository')
      >();
    return { ...actual, getConversionResultCache: () => undefined };
  }
);

import JobRepository from '../data_layer/JobRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type UsersRepository from '../data_layer/UsersRepository';
import UploadService from './UploadService';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetInProcessJobsForTesting } from '../usecases/jobs/inProcessJobs';
import { resetJobOutcomesForTesting } from '../usecases/jobs/jobOutcomes';
import { resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../test/fakes/openaiEdge';
import { chunkHtmlByDetails } from '../lib/claude/ClaudeService';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../lib/claude/providers/AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from '../lib/claude/providers/providerOutOfCreditAlert';
import { reservedCreditsFor } from '../lib/claude/aiCredits/inflightReservations';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';

const OWNER = 52;
const JOB = 'job-restart-stopped';
const HEART_SECTION = `<p>${'The heart pumps blood through its four chambers. '.repeat(300)}</p>`;
const HEART_HTML = `<h1>Heart</h1>${HEART_SECTION}${HEART_SECTION}${HEART_SECTION}`;
const HEART_CHUNK_COUNT = chunkHtmlByDetails(HEART_HTML).length;
const ONE_CARD_REPLY = {
  text: JSON.stringify([
    { deck: 'Restarted', cards: [{ q: 'How many chambers?', a: 'Four' }] },
  ]),
  usage: { input_tokens: 100, output_tokens: 20 },
};

describe('a Claude restart for an owner on OpenAI when OpenAI runs out of credit', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  let workspaceBase: string;
  let db: Knex;
  let openai: OpenAIEdge;
  let storedRows: { skippedAiFiles?: unknown }[];

  beforeAll(() => {
    delete process.env.SKIP_CREATE_DECK;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        openai.fetch(input, init)
      )
    );
  });

  afterAll(() => {
    if (skipCreateDeck != null) process.env.SKIP_CREATE_DECK = skipCreateDeck;
    vi.unstubAllGlobals();
  });

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    resetJobOutcomesForTesting();
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
    openai = createOpenAIEdge();
    storedRows = [];
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-restart-stopped');
    vi.stubEnv('SPACES_ENDPOINT', 'https://restart-storage.invalid');
    vi.stubEnv('SPACES_DEFAULT_BUCKET_NAME', 'restart-bucket');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_openai' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-openai-stopped-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
    fs.mkdirSync(path.join(workspaceBase, JOB));
    fs.writeFileSync(
      path.join(workspaceBase, JOB, 'conversion-settings.json'),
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
      object_id: JOB,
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
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(async () => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    storedAiProviderChoices.delete(OWNER);
    resetInProcessJobsForTesting();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  function writePage(name: string, html: string) {
    fs.writeFileSync(path.join(workspaceBase, JOB, name), html);
  }

  function jobRow() {
    return db('jobs').where({ object_id: JOB }).first();
  }

  async function restart() {
    const res = {
      locals: { owner: OWNER, subscriber: true },
      status: vi.fn(),
      json: vi.fn(),
    };
    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);
    const uploadRepository = {
      update: vi.fn(
        (
          _owner: number,
          _filename: string,
          _key: string,
          _size: number,
          _source: unknown,
          meta: { skippedAiFiles?: unknown }
        ) => {
          storedRows.push(meta);
          return Promise.resolve([]);
        }
      ),
    };
    await new UploadService(
      uploadRepository as unknown as IUploadRepository,
      new JobRepository(db),
      {
        getCardOptions: vi.fn().mockResolvedValue(null),
        incrementCardUsage: vi.fn().mockResolvedValue(undefined),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    ).restartClaudeJob(
      { params: { jobId: JOB }, body: {} } as unknown as express.Request,
      res as unknown as express.Response
    );
    expect(res.status).toHaveBeenCalledWith(202);
  }

  it('splits the restarted file into more than one chunk', () => {
    expect(HEART_CHUNK_COUNT).toBeGreaterThan(1);
  });

  it('keeps the cards written before the stop and stores the file as stopped early', async () => {
    writePage('heart.html', HEART_HTML);
    openai.answers.push(
      ONE_CARD_REPLY,
      ...Array.from({ length: HEART_CHUNK_COUNT * 4 }, () => OUT_OF_CREDIT_429)
    );

    await restart();

    await vi.waitFor(async () => expect(await jobRow()).toBeUndefined(), {
      timeout: 20_000,
    });
    expect(storedRows).toEqual([
      { skippedAiFiles: [{ name: 'heart.html', reason: 'stopped_early' }] },
    ]);
    expect(console.info).toHaveBeenCalledWith(
      '[UploadService] Claude restart: chosen AI provider stopped partway, shipping produced cards',
      { job: expect.any(Number) }
    );
    expect(reservedCreditsFor(OWNER)).toBe(0);
  }, 30_000);

  it('fails the job with the provider refusal when OpenAI refused the whole file', async () => {
    writePage('heart.html', HEART_HTML);
    openai.answers.push(
      ...Array.from({ length: HEART_CHUNK_COUNT * 4 }, () => OUT_OF_CREDIT_429)
    );

    await restart();

    await vi.waitFor(
      async () =>
        expect(await jobRow()).toMatchObject({
          status: 'failed',
          job_reason_failure: AI_PROVIDER_UNAVAILABLE_MESSAGE,
        }),
      { timeout: 20_000 }
    );
    expect(storedRows).toEqual([]);
    expect(reservedCreditsFor(OWNER)).toBe(0);
  }, 30_000);

  it('keeps the file OpenAI charged for and names the refused one, never saying no credits were used', async () => {
    writePage('kidney.html', '<h1>Kidney</h1><p>The kidney filters blood.</p>');
    writePage('lung.html', '<h1>Lung</h1><p>The lung exchanges gases.</p>');
    openai.answers.push(
      ONE_CARD_REPLY,
      ...Array.from({ length: 20 }, () => OUT_OF_CREDIT_429)
    );

    await restart();

    await vi.waitFor(async () => expect(await jobRow()).toBeUndefined(), {
      timeout: 20_000,
    });
    expect(storedRows).toHaveLength(1);
    expect(storedRows[0].skippedAiFiles).toEqual([
      {
        name: expect.stringMatching(/^(kidney|lung)\.html$/),
        reason: 'provider_unavailable',
      },
    ]);
    expect(reservedCreditsFor(OWNER)).toBe(0);
  }, 30_000);
});
