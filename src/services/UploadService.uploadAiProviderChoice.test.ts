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
import { AI_PROVIDER_CONSENT_REQUIRED_MESSAGE } from '../lib/claude/providers/AiProviderConsentRequiredError';
import { track } from './events/track';
import { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { zipOfQuizPhotos } from '../test/fakes/zipImageQuizAnthropic';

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
  if (name.endsWith('.zip')) return 'application/zip';
  return 'text/markdown';
}

function contentsOf(name: string): Buffer {
  if (name.endsWith('.png'))
    return Buffer.from(ONE_BY_ONE_PNG_BASE64, 'base64');
  if (name.endsWith('.zip')) return zipOfQuizPhotos();
  return Buffer.from('# Kidney\n\n- What filters blood? The nephron');
}

async function upload(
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
    cookies: { anon_id: 'visitor-1' },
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
  return { req, res, giftReaders, jobs, attachCustomTemplates };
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
      {
        'claude-ai-flashcards': 'true',
        'ai-gift-switch': 'true',
        'ai-provider': 'openai',
      },
      'notes.md',
    ],
    [
      'a paying owner asking for Claude cards',
      { subscriber: true },
      { 'claude-ai-flashcards': 'true', 'ai-provider': 'openai' },
      'notes.md',
    ],
    [
      'a paying owner whose PDF would get Claude cards by default',
      { subscriber: true },
      { 'ai-provider': 'openai' },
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
    const { res, giftReaders, jobs } = await upload({}, 'lecture.pdf', {
      'ai-provider': 'openai',
    });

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
      const { res, jobs } = await upload(locals, 'slide.png', {
        'ai-provider': 'openai',
      });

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
  const agreedToOpenAi = {
    subscriber: true,
    ai_provider: 'openai',
    chat_consent_at: new Date('2026-12-20T10:00:00Z'),
  };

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
      body: { 'claude-ai-flashcards': 'true', 'ai-provider': 'openai' },
      call: 'openai.writeChunkCards',
    },
    {
      fileName: 'slide.png',
      body: { 'ai-provider': 'openai' },
      call: 'openai.readPhoto',
    },
  ])(
    'sends $fileName to that provider, never Anthropic',
    async ({ fileName, body, call }) => {
      await upload(agreedToOpenAi, fileName, body);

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
    {
      fileName: 'notes.md',
      body: { 'claude-ai-flashcards': 'true', 'ai-provider': 'openai' },
    },
    { fileName: 'slide.png', body: { 'ai-provider': 'openai' } },
  ])(
    'sends $fileName to OpenAI itself, never Anthropic',
    async ({ fileName, body }) => {
      restoreBuiltProviders();
      const requests = captureProviderRequests(REJECTED_400);

      await upload(agreedToOpenAi, fileName, body);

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
      'ai-provider': 'openai',
    });

    expect(res.status).toHaveBeenCalledWith(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(mockCreateFn).not.toHaveBeenCalled();
  });

  it('refuses the same upload from the ops owner address while it is unconfirmed before any request', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    unconfirmedAccounts.add(OWNER);
    const requests = captureProviderRequests();

    const { res } = await upload({ subscriber: true }, 'notes.md', {
      'claude-ai-flashcards': 'true',
      'ai-provider': 'openai',
    });

    expect(res.status).toHaveBeenCalledWith(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(mockCreateFn).not.toHaveBeenCalled();
  });
});

describe('an upload that names the AI company the person agreed to', () => {
  const AI_ON = {
    'claude-ai-flashcards': 'true',
    'image-quiz-html-to-anki': 'true',
  };
  let workspaceBase: string;

  beforeEach(() => {
    resetAiBudgetEdge();
    mockStreamFn.mockReset();
    mockCreateFn.mockReset();
    vi.mocked(track).mockClear();
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agreed-ai-'));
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

  function expectNoAi({
    giftReaders,
    jobs,
  }: Pick<Awaited<ReturnType<typeof upload>>, 'giftReaders' | 'jobs'>) {
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(giftReaders.findGrant).not.toHaveBeenCalled();
    expect(giftReaders.startGrant).not.toHaveBeenCalled();
    expect(jobs.create).not.toHaveBeenCalled();
    expect(fakeProviderCalls).toEqual([]);
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(mockCreateFn).not.toHaveBeenCalled();
  }

  const storeProvider = (stored: string | null) => {
    if (stored != null) storedAiProviderChoices.set(OWNER, stored);
  };

  it.each([
    { stored: 'openai', agreed: 'anthropic' },
    { stored: 'anthropic', agreed: 'openai' },
    { stored: null, agreed: 'openai' },
    { stored: null, agreed: 'claude' },
    { stored: null, agreed: '' },
    { stored: null, agreed: 'toString' },
    { stored: null, agreed: ['anthropic', 'openai'] },
    { stored: 'gemini', agreed: 'anthropic' },
    { stored: 'anthropic', agreed: 'gemini' },
    { stored: 'openai', agreed: 'gemini' },
    { stored: 'gemini', agreed: 'openai' },
    { stored: null, agreed: 'gemini' },
    { stored: 'mistral', agreed: 'anthropic' },
    { stored: 'anthropic', agreed: 'mistral' },
    { stored: 'openai', agreed: 'mistral' },
    { stored: 'mistral', agreed: 'openai' },
    { stored: 'gemini', agreed: 'mistral' },
    { stored: 'mistral', agreed: 'gemini' },
    { stored: null, agreed: 'mistral' },
  ])(
    'converts a document by the rules when $agreed was agreed and $stored is stored',
    async ({ stored, agreed }) => {
      storeProvider(stored);

      const result = await upload({ subscriber: true }, 'notes.md', {
        ...AI_ON,
        'ai-provider': agreed,
      });

      expectNoAi(result);
      expect(result.attachCustomTemplates).toHaveBeenCalledWith(
        String(OWNER),
        expect.objectContaining({
          claudeAIFlashcards: false,
          imageQuizHtmlToAnki: false,
        })
      );
    }
  );

  it.each<{
    why: string;
    locals: Record<string, unknown>;
    fileName: string;
    body: Record<string, string>;
    options: Record<string, string> | null;
  }>([
    {
      why: 'the account setting would turn AI on',
      locals: { subscriber: true },
      fileName: 'notes.md',
      body: {},
      options: AI_ON,
    },
    {
      why: 'a PDF would get AI cards by default',
      locals: { subscriber: true },
      fileName: 'lecture.pdf',
      body: {},
      options: null,
    },
    {
      why: 'the gift switch was on',
      locals: {},
      fileName: 'notes.md',
      body: { 'claude-ai-flashcards': 'true', 'ai-gift-switch': 'true' },
      options: null,
    },
  ])(
    'runs no AI for another company although $why',
    async ({ locals, fileName, body, options }) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      const result = await upload(
        locals,
        fileName,
        { ...body, 'ai-provider': 'anthropic' },
        options
      );

      expectNoAi(result);
    }
  );

  it.each([{ subscriber: true }, {}])(
    'points a single photo to Photo to Deck before any model call (%o)',
    async (locals) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      const result = await upload(locals, 'slide.png', {
        'ai-provider': 'anthropic',
      });

      expectNoAi(result);
      expect(result.res.status).toHaveBeenCalledWith(400);
      expect(result.res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'image_only_no_text',
          photoToDeckUrl: '/photo-to-deck',
        })
      );
    }
  );

  it.each([
    { agreed: 'openai', previews: 0 },
    { agreed: 'anthropic', previews: 1 },
  ])(
    'asks Anthropic for $previews previews when the session ended after $agreed was agreed',
    async ({ agreed, previews }) => {
      mockCreateFn.mockResolvedValue({
        model: 'claude',
        content: [{ type: 'text', text: '[]' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      });

      await upload({ owner: undefined }, 'notes.md', {
        'claude-ai-flashcards': 'true',
        'ai-provider': agreed,
      });

      expect(mockCreateFn).toHaveBeenCalledTimes(previews);
    }
  );

  const agreedInChat = (provider: string) => ({
    ai_provider: provider,
    chat_consent_at: new Date('2026-12-20T10:00:00Z'),
  });

  it.each([
    {
      how: 'named',
      stored: 'openai',
      extra: { 'ai-provider': 'openai' },
      documentAgreement: {},
    },
    {
      how: 'left out by the app',
      stored: 'openai',
      extra: { source: 'app' },
      documentAgreement: agreedInChat('openai'),
    },
    {
      how: 'named',
      stored: 'gemini',
      extra: { 'ai-provider': 'gemini' },
      documentAgreement: {},
    },
    {
      how: 'left out by the app',
      stored: 'gemini',
      extra: { source: 'app' },
      documentAgreement: agreedInChat('gemini'),
    },
    {
      how: 'named',
      stored: 'mistral',
      extra: { 'ai-provider': 'mistral' },
      documentAgreement: {},
    },
    {
      how: 'left out by the app',
      stored: 'mistral',
      extra: { source: 'app' },
      documentAgreement: agreedInChat('mistral'),
    },
  ])(
    'sends a document and a photo to $stored when it is $how',
    async ({ stored, extra, documentAgreement }) => {
      storedAiProviderChoices.set(OWNER, stored);

      await upload({ subscriber: true, ...documentAgreement }, 'notes.md', {
        ...AI_ON,
        ...extra,
      });
      await upload(
        { subscriber: true, ...agreedInChat(stored) },
        'slide.png',
        extra
      );

      await vi.waitFor(
        () =>
          expect([...new Set(fakeProviderCalls)].sort()).toEqual([
            `${stored}.readPhoto`,
            `${stored}.writeChunkCards`,
          ]),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  const singlePhotoSenders = [
    { from: 'the app', locals: {}, body: { source: 'app' } },
    { from: 'the connector', locals: { mcp_auth: true }, body: {} },
  ];

  it.each(['openai', 'gemini', 'mistral'])(
    'asks for agreement and calls no model when a photo from the web names %s with no agreement',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await upload(
        { subscriber: true, ai_provider: stored, chat_consent_at: null },
        'slide.png',
        { 'ai-provider': stored }
      );

      expectNoAi(result);
      expect(result.res.status).toHaveBeenCalledWith(409);
      expect(result.res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
    }
  );

  it('sends a photo from the web that names OpenAI once the person agreed to it', async () => {
    storedAiProviderChoices.set(OWNER, 'openai');

    await upload({ subscriber: true, ...agreedInChat('openai') }, 'slide.png', {
      'ai-provider': 'openai',
    });

    await vi.waitFor(
      () => expect(fakeProviderCalls).toEqual(['openai.readPhoto']),
      { timeout: 15_000 }
    );
  }, 20_000);

  it.each(
    singlePhotoSenders.flatMap((sender) =>
      [{}, agreedInChat('anthropic'), { ai_provider: 'openai' }].map(
        (agreement) => ({ ...sender, agreement })
      )
    )
  )(
    'asks for agreement and calls no model when a photo from $from goes to OpenAI with $agreement agreed',
    async ({ locals, body, agreement }) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      const result = await upload(
        { subscriber: true, ...locals, ...agreement },
        'slide.png',
        body
      );

      expectNoAi(result);
      expect(result.res.status).toHaveBeenCalledWith(409);
      expect(result.res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
    }
  );

  it.each(singlePhotoSenders)(
    'sends a photo from $from to OpenAI once the person agreed to it',
    async ({ locals, body }) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      await upload(
        { subscriber: true, ...locals, ...agreedInChat('openai') },
        'slide.png',
        body
      );

      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual(['openai.readPhoto']),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  it.each(
    singlePhotoSenders.flatMap((sender) =>
      [null, 'anthropic'].flatMap((stored) =>
        [{ subscriber: true }, {}].map((plan) => ({ ...sender, stored, plan }))
      )
    )
  )(
    'sends a photo from $from to Anthropic with no agreement asked for an account on $stored ($plan)',
    async ({ locals, body, stored, plan }) => {
      storeProvider(stored);

      await upload({ ...plan, ...locals }, 'slide.png', body);

      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual(['anthropic.readPhoto']),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  it('follows the account setting for a connector upload the person agreed to', async () => {
    storedAiProviderChoices.set(OWNER, 'openai');

    await upload(
      { subscriber: true, mcp_auth: true, ...agreedInChat('openai') },
      'notes.md',
      {},
      AI_ON
    );

    await vi.waitFor(
      () => expect(fakeProviderCalls).toContain('openai.writeChunkCards'),
      { timeout: 15_000 }
    );
  }, 20_000);

  const otherCompanies = ['openai', 'gemini', 'mistral'];

  it.each(
    otherCompanies.flatMap((stored) =>
      [{}, agreedInChat('anthropic'), { ai_provider: stored }].flatMap(
        (agreement) =>
          [{ subscriber: true }, {}].map((plan) => ({
            stored,
            agreement,
            plan,
          }))
      )
    )
  )(
    'asks for agreement and calls no model when a document from the app goes to $stored with $agreement agreed ($plan)',
    async ({ stored, agreement, plan }) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await upload(
        { ...plan, ...agreement },
        'notes.md',
        { source: 'app' },
        AI_ON
      );

      expectNoAi(result);
      expect(result.res.status).toHaveBeenCalledWith(409);
      expect(result.res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
    }
  );

  it.each(otherCompanies)(
    'asks for agreement and reads no photo when a zip from the app would read its photos with %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await upload(
        { subscriber: true },
        'photos.zip',
        { source: 'app' },
        { 'image-quiz-html-to-anki': 'true' }
      );

      expectNoAi(result);
      expect(result.res.status).toHaveBeenCalledWith(409);
      expect(result.res.json).toHaveBeenCalledWith({
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
    }
  );

  it.each(otherCompanies)(
    'converts a document from the app with no AI and asks nothing when AI is off for %s',
    async (stored) => {
      storedAiProviderChoices.set(OWNER, stored);

      const result = await upload({ subscriber: true }, 'notes.md', {
        source: 'app',
      });

      expectNoAi(result);
      expect(result.res.status).not.toHaveBeenCalledWith(409);
      expect(result.attachCustomTemplates).toHaveBeenCalledWith(
        String(OWNER),
        expect.objectContaining({ claudeAIFlashcards: false })
      );
    }
  );

  it.each(
    [null, 'anthropic'].flatMap((stored) =>
      [{ subscriber: true }, {}].map((plan) => ({ stored, plan }))
    )
  )(
    'sends a document from the app to Anthropic with no agreement asked for an account on $stored ($plan)',
    async ({ stored, plan }) => {
      storeProvider(stored);

      await upload(plan, 'notes.md', { source: 'app' }, AI_ON);

      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual(['anthropic.writeChunkCards']),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  it.each([null, 'anthropic'])(
    'converts a document from the app with no AI and asks nothing when AI is off for an account on %s',
    async (stored) => {
      storeProvider(stored);

      const result = await upload({ subscriber: true }, 'notes.md', {
        source: 'app',
      });

      expectNoAi(result);
      expect(result.res.status).not.toHaveBeenCalledWith(409);
      expect(result.attachCustomTemplates).toHaveBeenCalledWith(
        String(OWNER),
        expect.objectContaining({ claudeAIFlashcards: false })
      );
    }
  );

  it.each([
    { who: 'a pass holder', locals: { owner: undefined, subscriber: true } },
  ])(
    'sends a document from the app to Anthropic for $who on a signed-out session',
    async ({ locals }) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      await upload(locals, 'notes.md', { source: 'app', ...AI_ON });

      await vi.waitFor(
        () => expect(fakeProviderCalls).toEqual(['anthropic.writeChunkCards']),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  it('asks Anthropic for a preview of a document from the app on a signed-out session', async () => {
    storedAiProviderChoices.set(OWNER, 'openai');
    mockCreateFn.mockResolvedValue({
      model: 'claude',
      content: [{ type: 'text', text: '[]' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });

    await upload({ owner: undefined }, 'notes.md', {
      source: 'app',
      'claude-ai-flashcards': 'true',
    });

    expect(mockCreateFn).toHaveBeenCalledTimes(1);
    expect(fakeProviderCalls).toEqual([]);
  });

  function savedSettings(): Record<string, string>[] {
    return fs
      .readdirSync(workspaceBase)
      .map((id) => path.join(workspaceBase, id, 'conversion-settings.json'))
      .filter((file) => fs.existsSync(file))
      .map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  }

  it.each([
    { from: 'a page', extra: { 'ai-provider': 'openai' }, agreement: {} },
    {
      from: 'the app',
      extra: { source: 'app' },
      agreement: agreedInChat('openai'),
    },
  ])(
    'saves the agreed company with a job from $from for its restart',
    async ({ extra, agreement }) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      await upload({ subscriber: true, ...agreement }, 'notes.md', {
        ...AI_ON,
        ...extra,
      });

      expect(savedSettings()).toEqual([
        expect.objectContaining({ ...AI_ON, 'ai-provider': 'openai' }),
      ]);
    }
  );

  it.each([null, 'anthropic'])(
    'sends a file from an older page to Anthropic for an account on %s',
    async (stored) => {
      storeProvider(stored);

      await upload({ subscriber: true }, 'notes.md', { ...AI_ON });
      await upload({ subscriber: true }, 'slide.png', {});

      await vi.waitFor(
        () =>
          expect([...new Set(fakeProviderCalls)].sort()).toEqual([
            'anthropic.readPhoto',
            'anthropic.writeChunkCards',
          ]),
        { timeout: 15_000 }
      );
    },
    20_000
  );

  it.each(['notes.md', 'slide.png'])(
    'runs no AI on %s from an older page, which named Anthropic, for an account on OpenAI',
    async (fileName) => {
      storedAiProviderChoices.set(OWNER, 'openai');

      expectNoAi(
        await upload({ subscriber: true }, fileName, { ...AI_ON }, AI_ON)
      );
    }
  );

  it.each([
    { who: 'a page', from: 'anthropic', to: 'openai', extra: 'anthropic' },
    { who: 'a page', from: 'openai', to: 'anthropic', extra: 'openai' },
    { who: 'the app', from: 'openai', to: 'anthropic', extra: null },
    { who: 'the app', from: 'anthropic', to: 'openai', extra: null },
    { who: 'a page', from: 'anthropic', to: 'gemini', extra: 'anthropic' },
    { who: 'a page', from: 'gemini', to: 'anthropic', extra: 'gemini' },
    { who: 'a page', from: 'gemini', to: 'openai', extra: 'gemini' },
    { who: 'the app', from: 'gemini', to: 'anthropic', extra: null },
    { who: 'the app', from: 'openai', to: 'gemini', extra: null },
    { who: 'a page', from: 'anthropic', to: 'mistral', extra: 'anthropic' },
    { who: 'a page', from: 'mistral', to: 'anthropic', extra: 'mistral' },
    { who: 'a page', from: 'mistral', to: 'openai', extra: 'mistral' },
    { who: 'a page', from: 'gemini', to: 'mistral', extra: 'gemini' },
    { who: 'the app', from: 'mistral', to: 'anthropic', extra: null },
    { who: 'the app', from: 'openai', to: 'mistral', extra: null },
  ])(
    'sends nothing when $who agreed to $from and the account moved to $to while the job was queued',
    async ({ from, to, extra }) => {
      storedAiProviderChoices.set(OWNER, from);

      const { jobs } = await upload(
        { subscriber: true, ...(extra == null ? agreedInChat(from) : {}) },
        'notes.md',
        {
          ...AI_ON,
          ...(extra == null ? { source: 'app' } : { 'ai-provider': extra }),
        },
        null,
        () => storedAiProviderChoices.set(OWNER, to)
      );

      await vi.waitFor(
        () =>
          expect(jobs.updateJobStatus).toHaveBeenCalledWith(
            expect.any(String),
            String(OWNER),
            'failed',
            AI_PROVIDER_CHANGED_MESSAGE
          ),
        { timeout: 15_000 }
      );
      expect(fakeProviderCalls).toEqual([]);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(mockCreateFn).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
    },
    20_000
  );
});
