import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const { mockStreamFn, mockCreateFn } = vi.hoisted(() => ({
  mockStreamFn: vi.fn(),
  mockCreateFn: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn, create: mockCreateFn } };
    }),
  };
});

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class NoopS3Client {
    async send() {
      return {};
    }
  }
  return { ...actual, S3Client: NoopS3Client };
});

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../data_layer/createJobCancelReader', () => ({
  createJobCancelReader: () => () => Promise.resolve(false),
}));

vi.mock('../events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

vi.mock('../../lib/conversionPool', async (importActual) => {
  const actual =
    await importActual<typeof import('../../lib/conversionPool')>();
  const worker = await import('../../usecases/uploads/worker');
  return {
    ...actual,
    runUploadGeneration: worker.runUploadGenerationInWorker,
  };
});

import UploadService from '../UploadService';
import ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import StorageHandler from '../../lib/storage/StorageHandler';
import type DownloadService from '../DownloadService';
import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUploadRepository } from '../../data_layer/UploadRespository';
import type { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../../lib/ops/opsOwner';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';
import { aiBudgetEdge, resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
} from '../../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../test/fakes/builtCardModelProviders';
import { resetZipPhotoReadEdge } from '../../test/fakes/zipPhotoReads';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type JobLister } from './McpToolsService';

const OWNER = 6162;

const AI_ON = { 'claude-ai-flashcards': 'true' };

const CARD_NOTES = 'What filters blood? :: The nephron';

interface ToolCallResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

const agreedInChat = (provider: string) => ({
  ai_provider: provider,
  chat_consent_at: new Date('2026-12-20T10:00:00Z'),
});

let jobsCreated = 0;

function connect(
  locals: Record<string, unknown>,
  storedCardOptions: Record<string, string>
) {
  const users = {
    getCardOptions: vi.fn().mockResolvedValue(storedCardOptions),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn().mockResolvedValue({
      cards_used: 0,
      month_started_at: new Date('2026-12-01T00:00:00Z'),
    }),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
    addCardUsageWithinLimit: vi.fn().mockResolvedValue(true),
  } as unknown as UsersRepository;
  const uploads = new UploadService(
    {
      deleteUpload: () => Promise.resolve(1),
      update: () => Promise.resolve([]),
      findByOwnerAndDedupeKey: () => Promise.resolve(null),
      insertConvertedDeck: () => Promise.resolve([]),
    } as unknown as IUploadRepository,
    {
      create: () => {
        jobsCreated += 1;
        return Promise.resolve();
      },
      updateJobStatus: () => Promise.resolve(),
      findJobById: () => Promise.resolve({ id: 7 }),
      deleteJob: () => Promise.resolve(),
    } as unknown as JobRepository,
    users,
    ...fakeUploadServiceDeps()
  );
  const notUsed = () => Promise.reject(new Error('nothing is held back'));
  const toolsService = new McpToolsService(
    { getJobsByOwner: () => Promise.resolve([]) } as JobLister,
    {} as DownloadService,
    new ApkgPreviewService(),
    (req, res) => uploads.handleUpload(req, res),
    new StorageHandler(),
    { persist: (_owner, objectId) => Promise.resolve(objectId) },
    {} as PhotoToFlashcardsUseCase,
    users,
    {
      holdForPlan: notUsed,
      hasWaitingHold: () => Promise.resolve(false),
      holdPartForPlan: notUsed,
    },
    'https://mcp.test'
  );
  const server = buildMcpServer({
    owner: String(OWNER),
    locals: { owner: OWNER, requestId: 'mcp-doc-outcome', ...locals },
    toolsService,
    recordToolCall: () => {},
    recordToolResult: () => {},
  });
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  return Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]).then(() => client);
}

async function convertNotes(
  locals: Record<string, unknown>,
  stored: Record<string, string>
) {
  const client = await connect(locals, stored);
  return (await client.callTool({
    name: 'convert_to_deck',
    arguments: { text: CARD_NOTES, filename: 'notes.md' },
  })) as ToolCallResult;
}

async function createCards(
  locals: Record<string, unknown>,
  stored: Record<string, string>
) {
  const client = await connect(locals, stored);
  return (await client.callTool({
    name: 'create_deck',
    arguments: {
      cards: [{ front: 'What filters blood?', back: 'The nephron' }],
    },
  })) as ToolCallResult;
}

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

function expectNoAiCall() {
  expect(aiBudgetEdge.balanceReads).toBe(0);
  expect(fakeProviderCalls).toEqual([]);
  expect(mockStreamFn).not.toHaveBeenCalled();
  expect(mockCreateFn).not.toHaveBeenCalled();
}

function expectDeckDelivered(result: ToolCallResult) {
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    downloadUrl: expect.stringMatching(/^https:\/\/mcp\.test\//),
  });
  expect(result.structuredContent?.code).toBeUndefined();
}

describe('a connector document on another AI company, outcome of the agreement check', () => {
  const otherCompanies = ['openai', 'gemini', 'mistral'];
  let base: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-doc-outcome-'));
    vi.stubEnv('UPLOAD_BASE', path.join(base, 'uploads'));
    vi.stubEnv('WORKSPACE_BASE', path.join(base, 'workspaces'));
    vi.stubEnv('SPACES_ENDPOINT', 'https://mcp-doc-outcome.invalid');
    vi.stubEnv('SPACES_DEFAULT_BUCKET_NAME', 'mcp-doc-outcome-bucket');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
    fs.mkdirSync(path.join(base, 'uploads'));
    fs.mkdirSync(path.join(base, 'workspaces'));
    jobsCreated = 0;
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    storedAiProviderChoices.delete(OWNER);
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    restoreBuiltProviders();
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it.each(otherCompanies)(
    'create_deck builds with no AI and asks nothing when AI is off for an unagreed account on %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await createCards({ subscriber: true }, {});

      expect(result.structuredContent?.code).not.toBe('consent_required');
      expectNoAiCall();
    }
  );

  describeWithPython('with the packaged deck build', () => {
    it.each(otherCompanies)(
      'convert_to_deck delivers a deck with a download link and calls no model when AI is off for an unagreed account on %s',
      async (stored) => {
        storedAiProviderChoices.set(OWNER, stored);

        const result = await convertNotes({ subscriber: true }, {});

        expectDeckDelivered(result);
        expectNoAiCall();
      }
    );

    it.each(otherCompanies)(
      'create_deck delivers a deck with a download link and calls no model when AI is off for an unagreed account on %s',
      async (stored) => {
        storedAiProviderChoices.set(OWNER, stored);

        const result = await createCards({ subscriber: true }, {});

        expectDeckDelivered(result);
        expectNoAiCall();
      }
    );
  });

  it.each(otherCompanies)(
    'create_deck goes ahead for a subscriber on %s who agreed in chat and calls only that company',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await createCards(
        { subscriber: true, ...agreedInChat(stored) },
        AI_ON
      );

      expect(result.structuredContent?.code).not.toBe('consent_required');
      expect(jobsCreated).toBeGreaterThan(0);
      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual([`${stored}.writeChunkCards`]),
        { timeout: 15_000 }
      );
    },
    20_000
  );
});
