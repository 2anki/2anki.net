import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import type { ISettingsRepository } from '../data_layer/SettingsRepository';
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
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';
import { AI_PROVIDER_CONSENT_REQUIRED_MESSAGE } from '../lib/claude/providers/AiProviderConsentRequiredError';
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
  requestPath: string,
  locals: Record<string, unknown>,
  fileName: string,
  body: Record<string, unknown>,
  storedCardOptions: Record<string, string> | null = null,
  whileQueued: () => void = () => undefined
) {
  __setFeatureFlagDependencies({ repository: noFeatureFlags });
  const giftReaders = giftReaderSpies();
  const jobs = {
    create: vi.fn().mockImplementation(async () => whileQueued()),
    updateJobStatus: vi.fn().mockResolvedValue(undefined),
    findJobById: vi.fn().mockResolvedValue({ id: 7 }),
    deleteJob: vi.fn().mockResolvedValue(undefined),
  };
  const users = {
    getCardOptions: vi.fn().mockResolvedValue(storedCardOptions),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn().mockResolvedValue({
      cards_used: 0,
      month_started_at: new Date('2026-11-01T00:00:00Z'),
    }),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
  };
  const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
  const service = new UploadService(
    {} as IUploadRepository,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps({
      settings: { attachCustomTemplates } as unknown as ISettingsRepository,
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
    cookies: { anon_id: 'visitor-1' },
    path: requestPath,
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
  return { req, res, giftReaders, jobs, attachCustomTemplates };
}

describe('one image picked from Dropbox or Google Drive', () => {
  let workspaceBase: string;

  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    vi.mocked(track).mockClear();
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-photo-ai-'));
    vi.stubEnv('WORKSPACE_BASE', workspaceBase);
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    storedAiProviderChoices.delete(OWNER);
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    for (const method of ['info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
  });

  afterEach(() => {
    restoreBuiltProviders();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  const importRoutes = ['/api/upload/dropbox', '/api/upload/google_drive'];

  it.each(
    importRoutes.flatMap((route) =>
      ['openai', 'gemini', 'mistral'].map((stored) => ({ route, stored }))
    )
  )(
    'asks for agreement and calls no model from $route for an account on $stored with no agreement',
    async ({ route, stored }) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res, giftReaders, jobs } = await upload(
        route,
        { subscriber: true, ai_provider: stored, chat_consent_at: null },
        'slide.png',
        { 'ai-provider': stored }
      );

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(giftReaders.findGrant).not.toHaveBeenCalled();
      expect(jobs.create).not.toHaveBeenCalled();
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    }
  );

  it.each(importRoutes)(
    'sends the image from %s to OpenAI once the person agreed to it',
    async (route) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      await upload(
        route,
        {
          subscriber: true,
          ai_provider: 'openai',
          chat_consent_at: new Date('2026-12-20T10:00:00Z'),
        },
        'slide.png',
        { 'ai-provider': 'openai' }
      );

      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual(['openai.readPhoto']),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  it.each(importRoutes)(
    'sends the image from %s to Anthropic with no agreement asked on an Anthropic account',
    async (route) => {
      const { res } = await upload(route, { subscriber: true }, 'slide.png', {
        'ai-provider': 'anthropic',
      });

      expect(res.status).not.toHaveBeenCalledWith(409);
      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual(['anthropic.readPhoto']),
        { timeout: 15_000 }
      );
    },
    20_000
  );
});
