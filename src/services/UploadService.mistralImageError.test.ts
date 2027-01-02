import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import type { Knex } from 'knex';

const account = vi.hoisted(() => ({
  photosThisMonth: 0,
  disposableEmail: false,
  flagReadFails: false,
  boughtCredits: 0,
  creditsSpent: 0,
  creditReadFails: false,
  ankifyComp: false,
  boughtCreditReads: 0,
  creditReadUserIds: [] as number[],
}));

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('./events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../data_layer/EventsRepository', () => ({
  EventsRepository: vi.fn().mockImplementation(function () {
    return { countByNameForUser: async () => account.photosThisMonth };
  }),
}));

vi.mock('../data_layer/UsersRepository', async () => {
  const fakes = await import('../test/fakes/photoTermsAccount');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { getCardUsage: async () => fakes.readCardUsage(account) };
    }),
  };
});

vi.mock('../data_layer/createAiCreditReaders', async () => {
  const fakes = await import('../test/fakes/photoTermsAccount');
  return { createAiCreditReaders: () => fakes.fakeCreditReaders(account) };
});

vi.mock('../services/events/track', () => ({
  track: vi.fn(),
}));

import UploadService from './UploadService';
import { buildPhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import { MistralApiError } from '../lib/claude/providers/mistralErrors';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import {
  createMistralEdge,
  RATE_LIMITED_429,
  type MistralEdge,
} from '../test/fakes/mistralEdge';
import { freshPhotoTermsAccount } from '../test/fakes/photoTermsAccount';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';

const OWNER = 42;
const FAKE_ORG = 'org-fakemistral0000imageupload';
const UPSTREAM_TEXT = `Rate limit reached for mistral-large in workspace ${FAKE_ORG}.`;
const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let mistral: MistralEdge;
let workspace = '';

function mistralFlagOn() {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_mistral' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

function usersRepository(): UsersRepository {
  return {
    getCardUsage: vi.fn(async () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: null,
        disposable_email: false,
      })
    ),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
    getCardOptions: vi.fn().mockResolvedValue(null),
  } as unknown as UsersRepository;
}

async function uploadPhoto() {
  const service = new UploadService(
    {} as IUploadRepository,
    {
      create: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository,
    usersRepository(),
    ...fakeUploadServiceDeps({
      photoToFlashcards: buildPhotoToFlashcardsUseCase({} as Knex),
    })
  );
  const req = {
    files: [
      {
        originalname: 'lecture-slide.png',
        mimetype: 'image/png',
        size: 2048,
        buffer: Buffer.from(ONE_BY_ONE_PNG_BASE64, 'base64'),
      },
    ],
    body: { 'ai-provider': 'mistral' },
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  let status = 0;
  let json: unknown = null;
  const res = {
    locals: {
      owner: OWNER,
      ai_provider: 'mistral',
      chat_consent_at: new Date('2026-12-20T10:00:00Z'),
    },
    status: vi.fn((code: number) => {
      status = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      json = body;
      return res;
    }),
    send: vi.fn(() => res),
    set: vi.fn(() => res),
    attachment: vi.fn(() => res),
    contentType: vi.fn(() => res),
    get: vi.fn(() => undefined),
    setHeader: vi.fn(() => res),
  };
  const upload = service.handleUpload(req, res as unknown as express.Response);
  await vi.runAllTimersAsync();
  await upload;
  return { status, json };
}

describe('MistralApiError', () => {
  it('keeps the upstream detail out of the message and in its own field', () => {
    const error = new MistralApiError(
      429,
      'rate_limited',
      '1300',
      'Rate limit reached for org-x'
    );

    expect(error.message).not.toContain('Rate limit reached');
    expect(error.message).not.toContain('org-x');
    expect(error.message).toBe('Mistral API 429');
    expect(error.upstreamDetail).toBe('Rate limit reached for org-x');
    expect(error).toMatchObject({
      status: 429,
      type: 'rate_limited',
      code: '1300',
    });
  });
});

describe('UploadService — a single photo read by Mistral that answers 429', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    Object.assign(account, freshPhotoTermsAccount());
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-mistral-'));
    process.env.WORKSPACE_BASE = workspace;
    mistral = createMistralEdge();
    const rateLimited = {
      status: RATE_LIMITED_429.status,
      body: { ...RATE_LIMITED_429.body, message: UPSTREAM_TEXT },
    };
    mistral.answers.push(...Array.from({ length: 10 }, () => rateLimited));
    vi.stubGlobal('fetch', vi.fn(mistral.fetch));
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test-image-error');
    storedAiProviderChoices.set(OWNER, 'mistral');
    mistralFlagOn();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    if (workspace.startsWith(os.tmpdir())) {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('answers without Mistral’s message text or the workspace id', async () => {
    const { status, json } = await uploadPhoto();

    expect(mistral.urls.length).toBeGreaterThan(0);
    expect(status).toBe(429);
    expect(json).toEqual({ code: '1300', message: 'Mistral API 429' });
    const body = JSON.stringify(json);
    expect(body).not.toContain(UPSTREAM_TEXT);
    expect(body).not.toContain('Rate limit reached');
    expect(body).not.toContain(FAKE_ORG);
  });

  it('refuses to follow a redirect with the key', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);

    await uploadPhoto();

    expect(fetchSpy.mock.calls.length).toBeGreaterThan(0);
    expect(
      fetchSpy.mock.calls.map(([, init]) => init?.redirect ?? null)
    ).toEqual(fetchSpy.mock.calls.map(() => 'error'));
  });
});
