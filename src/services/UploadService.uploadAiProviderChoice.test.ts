import { vi } from 'vitest';
import type express from 'express';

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

vi.mock('../data_layer/createJobCancelReader', () => ({
  createJobCancelReader: () => () => Promise.resolve(false),
}));

vi.mock('./events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/conversionPool', async (importActual) => {
  const actual = await importActual<typeof import('../lib/conversionPool')>();
  const worker = await import('../usecases/uploads/worker');
  return { ...actual, runUploadGeneration: worker.runUploadGenerationInWorker };
});

import UploadService from './UploadService';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type { IFeatureFlagsRepository } from '../data_layer/FeatureFlagsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { aiBudgetEdge, resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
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
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../lib/claude/providers/AiProviderUnavailableError';
import { track } from './events/track';
import { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

const OWNER = 53;

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const noFeatureFlags: IFeatureFlagsRepository = {
  getAll: () => Promise.resolve([]),
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(null),
};

function giftReaderSpies() {
  return {
    isEnabled: vi.fn().mockResolvedValue(true),
    findGrant: vi.fn().mockResolvedValue(null),
    giftCostSince: vi.fn().mockResolvedValue(0),
    now: () => new Date('2026-12-01T00:00:00Z'),
    planSpent: vi.fn().mockResolvedValue(true),
    startGrant: vi.fn().mockResolvedValue(null),
  };
}

function mimetypeOf(name: string): string {
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.png')) return 'image/png';
  return 'text/markdown';
}

async function upload(
  locals: Record<string, unknown>,
  fileName: string,
  body: Record<string, string>
) {
  __setFeatureFlagDependencies({ repository: noFeatureFlags });
  const giftReaders = giftReaderSpies();
  const jobs = {
    create: vi.fn().mockResolvedValue(undefined),
    updateJobStatus: vi.fn().mockResolvedValue(undefined),
    findJobById: vi.fn().mockResolvedValue({ id: 7 }),
    deleteJob: vi.fn().mockResolvedValue(undefined),
  };
  const users = {
    getCardOptions: vi.fn().mockResolvedValue(null),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn().mockResolvedValue({
      cards_used: 0,
      month_started_at: new Date('2026-11-01T00:00:00Z'),
    }),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
  };
  const service = new UploadService(
    {} as IUploadRepository,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps({
      photoToFlashcards: new PhotoToFlashcardsUseCase(),
    }),
    undefined,
    () => giftReaders
  );
  const buffer = fileName.endsWith('.png')
    ? Buffer.from(ONE_BY_ONE_PNG_BASE64, 'base64')
    : Buffer.from('# Kidney\n\n- What filters blood? The nephron');
  const req = {
    files: [
      {
        originalname: fileName,
        mimetype: mimetypeOf(fileName),
        buffer,
        size: buffer.length,
      },
    ],
    body,
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  const res = {
    locals: { requestId: 'provider-choice', owner: OWNER, ...locals },
    headersSent: false,
    status: vi.fn(() => res),
    json: vi.fn(() => res),
    set: vi.fn(() => res),
    send: vi.fn(() => res),
    contentType: vi.fn(() => res),
    redirect: vi.fn(() => res),
    setHeader: vi.fn(() => res),
    attachment: vi.fn(() => res),
    end: vi.fn(() => res),
  };
  await service.handleUpload(req, res as unknown as express.Response);
  return { res, giftReaders, jobs };
}

describe('an upload from an owner whose stored AI provider is not offered', () => {
  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    vi.mocked(track).mockClear();
    storedAiProviderChoices.set(OWNER, 'openai');
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
  });

  it.each([
    [
      'a free owner with the gift switch on',
      {},
      { 'claude-ai-flashcards': 'true', 'ai-gift-switch': 'true' },
      'notes.md',
    ],
    [
      'a paying owner asking for Claude cards',
      { subscriber: true },
      { 'claude-ai-flashcards': 'true' },
      'notes.md',
    ],
    [
      'a paying owner whose PDF would get Claude cards by default',
      { subscriber: true },
      {},
      'lecture.pdf',
    ],
  ])(
    '%s gets a 409 before any credit or gift is read, with no grant started and no model call',
    async (_label, locals, body, fileName) => {
      const { res, giftReaders, jobs } = await upload(locals, fileName, body);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'ai_provider_unavailable',
        message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
      });
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(giftReaders.isEnabled).not.toHaveBeenCalled();
      expect(giftReaders.findGrant).not.toHaveBeenCalled();
      expect(giftReaders.planSpent).not.toHaveBeenCalled();
      expect(giftReaders.startGrant).not.toHaveBeenCalled();
      expect(vi.mocked(track).mock.calls.map(([name]) => name)).not.toContain(
        'ai_gift_claimed'
      );
      expect(jobs.create).not.toHaveBeenCalled();
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );

  it('a free owner whose PDF leaves AI at the default is not switched to Claude cards, with no gift read', async () => {
    const { res, giftReaders, jobs } = await upload({}, 'lecture.pdf', {});

    expect(res.status).not.toHaveBeenCalledWith(409);
    expect(giftReaders.findGrant).not.toHaveBeenCalled();
    expect(giftReaders.isEnabled).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(jobs.create).not.toHaveBeenCalled();
    expect(mockStreamFn).not.toHaveBeenCalled();
  });

  it.each([
    ['a free owner', {}],
    ['a paying owner', { subscriber: true }],
  ])(
    '%s dropping a single photo with AI cards off gets a 409 before any credit is read, with no model call',
    async (_label, locals) => {
      const { res, jobs } = await upload(locals, 'slide.png', {});

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'ai_provider_unavailable',
        message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
      });
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(jobs.create).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );
});

describe('an upload from the ops owner who picked a built provider with its flag off', () => {
  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    onlyBuiltProviders('anthropic', 'openai');
    storedAiProviderChoices.set(OWNER, 'openai');
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    for (const method of ['info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
  });

  afterEach(() => {
    restoreBuiltProviders();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
  });

  it.each<{ fileName: string; body: Record<string, string>; call: string }>([
    {
      fileName: 'notes.md',
      body: { 'claude-ai-flashcards': 'true' },
      call: 'openai.writeChunkCards',
    },
    { fileName: 'slide.png', body: {}, call: 'openai.readPhoto' },
  ])(
    'sends $fileName to that provider, never Anthropic',
    async ({ fileName, body, call }) => {
      await upload({ subscriber: true }, fileName, body);

      await vi.waitFor(
        () => expect([...new Set(fakeProviderCalls)]).toEqual([call]),
        { timeout: 15_000 }
      );
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    },
    20_000
  );

  it.each<{ fileName: string; body: Record<string, string> }>([
    { fileName: 'notes.md', body: { 'claude-ai-flashcards': 'true' } },
    { fileName: 'slide.png', body: {} },
  ])(
    'sends $fileName to OpenAI itself, never Anthropic',
    async ({ fileName, body }) => {
      restoreBuiltProviders();
      const requests = captureProviderRequests(REJECTED_400);

      await upload({ subscriber: true }, fileName, body);

      await vi.waitFor(() => expect(requests.openai.requests).toHaveLength(1), {
        timeout: 15_000,
      });
      expect(requests.elsewhere).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    },
    20_000
  );

  it('refuses the same upload from any other account before any request', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(OWNER, 'learner@example.com');
    const requests = captureProviderRequests();

    const { res } = await upload({ subscriber: true }, 'notes.md', {
      'claude-ai-flashcards': 'true',
    });

    expect(res.status).toHaveBeenCalledWith(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(mockCreateFn).not.toHaveBeenCalled();
  });
});
