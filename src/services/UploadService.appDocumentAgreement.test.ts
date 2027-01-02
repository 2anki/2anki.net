import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';

const { mockStreamFn, mockCreateFn, conversions } = vi.hoisted(() => ({
  mockStreamFn: vi.fn(),
  mockCreateFn: vi.fn(),
  conversions: [] as Array<{ file: string; ai: boolean }>,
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
  return {
    ...actual,
    runUploadGeneration: (
      task: Parameters<typeof worker.runUploadGenerationInWorker>[0],
      onProgress?: (step: string) => void
    ) => {
      const ai = task.settings.claudeAIFlashcards;
      conversions.push({ file: task.files[0].originalname, ai });
      if (ai) return worker.runUploadGenerationInWorker(task, onProgress);
      return Promise.resolve({ ok: true, packages: [], warnings: [] });
    },
  };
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
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../test/fakes/aiBudgetEdge';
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
import { zipOfQuizPhotos } from '../test/fakes/zipImageQuizAnthropic';

const OWNER = 61;

const noFeatureFlags: IFeatureFlagsRepository = {
  getAll: () => Promise.resolve([]),
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(null),
};

function mimetypeOf(name: string): string {
  if (name.endsWith('.pptx'))
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (name.endsWith('.docx'))
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (name.endsWith('.xlsx'))
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (name.includes('.zip')) return 'application/zip';
  return 'text/html';
}

function contentsOf(name: string): Buffer {
  if (name.endsWith('.pptx')) return Buffer.from('slides with no text');
  if (name.includes('.zip')) return zipOfQuizPhotos();
  return Buffer.from('<p>Nothing to ask here.</p>');
}

async function upload(
  locals: Record<string, unknown>,
  fileName: string,
  body: Record<string, unknown>,
  storedCardOptions: Record<string, string> | null = null
) {
  __setFeatureFlagDependencies({ repository: noFeatureFlags });
  const giftReaders = {
    isEnabled: vi.fn().mockResolvedValue(true),
    findGrant: vi.fn().mockResolvedValue(null),
    giftCostSince: vi.fn().mockResolvedValue(0),
    now: () => new Date('2026-12-01T00:00:00Z'),
    planSpent: vi.fn().mockResolvedValue(true),
    startGrant: vi.fn().mockResolvedValue(null),
  };
  const jobs = {
    create: vi.fn().mockResolvedValue({ id: 7 }),
    updateJobStatus: vi.fn().mockResolvedValue(undefined),
    findJobById: vi.fn().mockResolvedValue({ id: 7 }),
    deleteJob: vi.fn().mockResolvedValue(undefined),
    deleteRunningJob: vi.fn().mockResolvedValue(undefined),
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
  const service = new UploadService(
    {} as IUploadRepository,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps({
      settings: {
        attachCustomTemplates: vi.fn().mockResolvedValue(undefined),
      } as unknown as ISettingsRepository,
      photoToFlashcards: new PhotoToFlashcardsUseCase(),
    }),
    undefined,
    () => giftReaders
  );
  const buffer = contentsOf(fileName);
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
    cookies: { anon_id: 'visitor-2' },
    path: '/api/upload/file',
  } as unknown as express.Request;
  const res = {
    locals: { requestId: 'app-agreement', owner: OWNER, ...locals },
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
  return { res, jobs };
}

const agreedInChat = (provider: string) => ({
  ai_provider: provider,
  chat_consent_at: new Date('2026-12-20T10:00:00Z'),
});

const otherCompanies = ['openai', 'gemini', 'mistral'];

const fallbackTracked = () =>
  vi
    .mocked(track)
    .mock.calls.filter(([name]) => name === 'ai_fallback_triggered');

describe('a document from the app that yields no cards with AI left unset', () => {
  let workspaceBase: string;

  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    vi.mocked(track).mockClear();
    conversions.length = 0;
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'app-agreement-'));
    vi.stubEnv('WORKSPACE_BASE', workspaceBase);
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    storedAiProviderChoices.delete(OWNER);
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    for (const method of ['info', 'warn', 'error', 'log'] as const) {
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

  it.each(
    otherCompanies.flatMap((stored) =>
      [{}, agreedInChat('anthropic'), { ai_provider: stored }].map(
        (agreement) => ({ stored, agreement })
      )
    )
  )(
    'asks for agreement instead of retrying with $stored when it was not agreed ($agreement)',
    async ({ stored, agreement }) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res, jobs } = await upload(
        { subscriber: true, ...agreement },
        'empty.html',
        { source: 'app' }
      );

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
      expect(fallbackTracked()).toEqual([]);
      expect(jobs.create).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    }
  );

  it.each([
    { stored: null, agreement: {} },
    { stored: 'anthropic', agreement: {} },
    { stored: 'openai', agreement: agreedInChat('openai') },
    { stored: 'mistral', agreement: agreedInChat('mistral') },
  ])(
    'still retries with AI when the account is on $stored and nothing more needs agreeing',
    async ({ stored, agreement }) => {
      if (stored != null) storedAiProviderChoices.set(OWNER, stored);

      const { res } = await upload(
        { subscriber: true, ...agreement },
        'empty.html',
        { source: 'app' }
      );

      expect(res.status).toHaveBeenCalledWith(202);
      expect(fallbackTracked()).toHaveLength(1);
    }
  );

  it.each(
    otherCompanies.flatMap((stored) =>
      [{}, agreedInChat('anthropic'), { ai_provider: stored }].map(
        (agreement) => ({ stored, agreement })
      )
    )
  )(
    'asks for agreement instead of retrying a connector document with $stored when it was not agreed ($agreement)',
    async ({ stored, agreement }) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res, jobs } = await upload(
        { subscriber: true, mcp_auth: true, ...agreement },
        'empty.html',
        {}
      );

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
      expect(fallbackTracked()).toEqual([]);
      expect(jobs.create).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    }
  );

  it.each([
    { stored: null, agreement: {} },
    { stored: 'anthropic', agreement: {} },
    { stored: 'gemini', agreement: agreedInChat('gemini') },
  ])(
    'still retries a connector document with AI when the account is on $stored and nothing more needs agreeing',
    async ({ stored, agreement }) => {
      if (stored != null) storedAiProviderChoices.set(OWNER, stored);

      const { res } = await upload(
        { subscriber: true, mcp_auth: true, ...agreement },
        'empty.html',
        {}
      );

      expect(res.status).toHaveBeenCalledWith(202);
      expect(fallbackTracked()).toHaveLength(1);
    }
  );

  it('still retries with AI for a web upload on an account that chose another company', async () => {
    storedAiProviderChoices.set(OWNER, 'openai');

    const { res } = await upload({ subscriber: true }, 'empty.html', {
      'ai-provider': 'openai',
    });

    expect(res.status).toHaveBeenCalledWith(202);
    expect(fallbackTracked()).toHaveLength(1);
  });

  it.each(otherCompanies)(
    'fails a slow upload from the app cleanly instead of retrying it with %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res, jobs } = await upload({ subscriber: true }, 'slides.pptx', {
        source: 'app',
      });

      expect(res.status).toHaveBeenCalledWith(202);
      await vi.waitFor(
        () =>
          expect(jobs.updateJobStatus).toHaveBeenCalledWith(
            expect.any(String),
            String(OWNER),
            'failed',
            AI_PROVIDER_CONSENT_REQUIRED_MESSAGE
          ),
        { timeout: 15_000 }
      );
      expect(conversions).toEqual([{ file: 'slides.pptx', ai: false }]);
      expect(fallbackTracked()).toEqual([]);
      expect(jobs.deleteRunningJob).not.toHaveBeenCalled();
      expect(jobs.create).toHaveBeenCalledTimes(1);
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    },
    20_000
  );

  it.each(otherCompanies)(
    'fails a slow connector document cleanly instead of retrying it with %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res, jobs } = await upload(
        { subscriber: true, mcp_auth: true },
        'slides.pptx',
        {}
      );

      expect(res.status).toHaveBeenCalledWith(202);
      await vi.waitFor(
        () =>
          expect(jobs.updateJobStatus).toHaveBeenCalledWith(
            expect.any(String),
            String(OWNER),
            'failed',
            AI_PROVIDER_CONSENT_REQUIRED_MESSAGE
          ),
        { timeout: 15_000 }
      );
      expect(conversions).toEqual([{ file: 'slides.pptx', ai: false }]);
      expect(fallbackTracked()).toEqual([]);
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    },
    20_000
  );

  it.each([null, 'anthropic'])(
    'still retries a slow connector document with AI for an account on %s',
    async (stored) => {
      if (stored != null) storedAiProviderChoices.set(OWNER, stored);

      const { jobs } = await upload(
        { subscriber: true, mcp_auth: true },
        'slides.pptx',
        {}
      );

      await vi.waitFor(() => expect(fallbackTracked()).toHaveLength(1), {
        timeout: 15_000,
      });
      expect(jobs.deleteRunningJob).toHaveBeenCalledTimes(1);
    },
    20_000
  );

  it.each([null, 'anthropic'])(
    'still retries a slow upload from the app with AI for an account on %s',
    async (stored) => {
      if (stored != null) storedAiProviderChoices.set(OWNER, stored);

      const { jobs } = await upload({ subscriber: true }, 'slides.pptx', {
        source: 'app',
      });

      await vi.waitFor(() => expect(fallbackTracked()).toHaveLength(1), {
        timeout: 15_000,
      });
      expect(jobs.deleteRunningJob).toHaveBeenCalledTimes(1);
    },
    20_000
  );
});

describe('a zip from the app whose name hides its extension', () => {
  let workspaceBase: string;

  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'app-zip-name-'));
    vi.stubEnv('WORKSPACE_BASE', workspaceBase);
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    storedAiProviderChoices.delete(OWNER);
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    for (const method of ['info', 'warn', 'error', 'log'] as const) {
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

  it.each(otherCompanies)(
    'asks for agreement and reads no photo when photos.zip (1) would read its photos with %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res, jobs } = await upload(
        { subscriber: true },
        'photos.zip (1)',
        { source: 'app' },
        { 'image-quiz-html-to-anki': 'true' }
      );

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
      expect(jobs.create).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    }
  );
});

describe('an Office document or zip from the app on a company not agreed', () => {
  let workspaceBase: string;

  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    conversions.length = 0;
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'app-office-'));
    vi.stubEnv('WORKSPACE_BASE', workspaceBase);
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    storedAiProviderChoices.delete(OWNER);
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    for (const method of ['info', 'warn', 'error', 'log'] as const) {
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

  const expectAgreementAsked = ({
    res,
    jobs,
  }: Awaited<ReturnType<typeof upload>>) => {
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      code: 'consent_required',
      message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
    });
    expect(jobs.create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(conversions).toEqual([]);
    expect(fakeProviderCalls).toEqual([]);
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(mockCreateFn).not.toHaveBeenCalled();
  };

  it.each(
    otherCompanies.flatMap((stored) =>
      ['notes.docx', 'sheet.xlsx'].map((file) => ({ stored, file }))
    )
  )(
    'asks for agreement and calls no model when $file from the app goes to $stored',
    async ({ stored, file }) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await upload(
        { subscriber: true },
        file,
        { source: 'app' },
        { 'claude-ai-flashcards': 'true' }
      );

      expectAgreementAsked(result);
    }
  );

  it.each(otherCompanies)(
    'asks a free account with no credits or gift for agreement before anything runs on %s',
    async (stored) => {
      spendEveryCredit();
      storedAiProviderChoices.set(OWNER, stored);

      const result = await upload(
        {},
        'notes.docx',
        { source: 'app' },
        { 'claude-ai-flashcards': 'true' }
      );

      expectAgreementAsked(result);
    }
  );

  it.each(otherCompanies)(
    'converts a free account zip with the image quiz on without AI and asks nothing on %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const { res } = await upload(
        {},
        'photos.zip',
        { source: 'app' },
        { 'image-quiz-html-to-anki': 'true' }
      );

      expect(res.status).not.toHaveBeenCalledWith(409);
      expect(conversions).toEqual([{ file: 'photos.zip', ai: false }]);
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
    }
  );
});
