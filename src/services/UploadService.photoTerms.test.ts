import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type express from 'express';
import type { Knex } from 'knex';

const photoTerms = vi.hoisted(() => ({
  photosThisMonth: 0,
  disposableEmail: false,
  flagReadFails: false,
  boughtCredits: 0,
  creditsSpent: 0,
  creditReadFails: false,
  ankifyComp: false,
  boughtCreditReads: 0,
  creditReadUserIds: [] as number[],
  apkgDir: '',
}));

const mockMessageCreate = vi.hoisted(() => vi.fn());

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
    return { countByNameForUser: async () => photoTerms.photosThisMonth };
  }),
}));

vi.mock('../data_layer/UsersRepository', async () => {
  const fakes = await import('../test/fakes/photoTermsAccount');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { getCardUsage: async () => fakes.readCardUsage(photoTerms) };
    }),
  };
});

vi.mock('../data_layer/createAiCreditReaders', async () => {
  const fakes = await import('../test/fakes/photoTermsAccount');
  return { createAiCreditReaders: () => fakes.fakeCreditReaders(photoTerms) };
});

vi.mock('../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../lib/claude/ClaudeService', async (importActual) => ({
  ...(await importActual<typeof import('../lib/claude/ClaudeService')>()),
  getAnthropicClient: () => ({ messages: { create: mockMessageCreate } }),
}));

vi.mock('node:child_process', async (importActual) => {
  const actual = await importActual<typeof import('node:child_process')>();
  const spawn = () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    setImmediate(() => {
      const apkgPath = path.join(photoTerms.apkgDir, 'lecture-slide.apkg');
      fs.writeFileSync(apkgPath, 'apkg');
      proc.stdout.emit('data', apkgPath);
      proc.emit('close', 0);
    });
    return proc;
  };
  return { ...actual, spawn, default: { ...actual, spawn } };
});

import UploadService from './UploadService';
import { track } from './events/track';
import { buildPhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import {
  FREE_UNREAD_PHOTOS_PER_MONTH,
  PHOTO_ATTEMPTS_LIMITED_CODE,
} from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  creditReaderUserIds,
  freshPhotoTermsAccount,
} from '../test/fakes/photoTermsAccount';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type { IFeatureFlagsRepository } from '../data_layer/FeatureFlagsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const THROWAWAY_MESSAGE =
  "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans.";

function usersRepository(): UsersRepository {
  return {
    getCardUsage: vi.fn(async () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: null,
        disposable_email: photoTerms.disposableEmail,
      })
    ),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
    getCardOptions: vi.fn().mockResolvedValue(null),
  } as unknown as UsersRepository;
}

function noFlagsSet(): IFeatureFlagsRepository {
  return {
    getAll: () => Promise.resolve([]),
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(null),
  };
}

async function uploadPhoto(locals: Record<string, unknown>) {
  const users = usersRepository();
  const service = new UploadService(
    {} as IUploadRepository,
    {
      create: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository,
    users,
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
    body: {},
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  let status = 0;
  let json: unknown = null;
  const res = {
    locals: { owner: 42, ...locals },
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
  await service.handleUpload(req, res as unknown as express.Response);
  return { status, json };
}

describe('UploadService — a single photo dropped on the upload page, free photo terms', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(photoTerms, freshPhotoTermsAccount());
    photoTerms.apkgDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'upload-photo-')
    );
    process.env.WORKSPACE_BASE = photoTerms.apkgDir;
    __setFeatureFlagDependencies({ repository: noFlagsSet() });
    mockMessageCreate.mockResolvedValue({
      model: 'claude-sonnet-5',
      stop_reason: 'end_turn',
      content: [
        {
          type: 'text',
          text: '[{"deck":"Cells","cards":[{"q":"What powers the cell?","a":"Mitochondria"}]}]',
        },
      ],
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    if (photoTerms.apkgDir.startsWith(os.tmpdir())) {
      fs.rmSync(photoTerms.apkgDir, { recursive: true, force: true });
    }
  });

  it('refuses a free throwaway-email account with the throwaway code and message', async () => {
    photoTerms.disposableEmail = true;

    const { status, json } = await uploadPhoto({});

    expect(status).toBe(429);
    expect(json).toEqual({
      code: 'disposable_email',
      message: THROWAWAY_MESSAGE,
      used: 0,
      limit: 0,
    });
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'image_disposable_email' }),
      })
    );
  });

  it('keeps the ordinary free account at the quota on the same body and failure reason', async () => {
    photoTerms.photosThisMonth = 5;

    const { status, json } = await uploadPhoto({});

    expect(status).toBe(429);
    expect(json).toEqual({
      code: 'image_conversion_failed',
      message:
        "Free plan is 5 photos per month. You've used 5. Paid plans include AI credits for more.",
      used: 5,
      limit: 5,
    });
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'image_429' }),
      })
    );
  });

  it('builds the deck for an ordinary free account under the quota', async () => {
    photoTerms.photosThisMonth = 4;

    const { status } = await uploadPhoto({});

    expect(status).toBe(200);
    expect(photoTerms.boughtCreditReads).toBe(0);
  });

  it.each([
    ['no plan', false],
    ['an Ankify comp', true],
  ])(
    'builds the deck for a throwaway-email account on %s that holds a bought credit pack',
    async (_label, ankifyComp) => {
      photoTerms.disposableEmail = true;
      photoTerms.ankifyComp = ankifyComp;
      photoTerms.boughtCredits = 250;

      const { status } = await uploadPhoto({});

      expect(status).toBe(200);
      expect(mockMessageCreate).toHaveBeenCalledTimes(1);
      expect(photoTerms.boughtCreditReads).toBeGreaterThan(0);
    }
  );

  it('refuses an Ankify comp holder on a throwaway address with no bought credits', async () => {
    photoTerms.disposableEmail = true;
    photoTerms.ankifyComp = true;

    const { status, json } = await uploadPhoto({});

    expect(status).toBe(429);
    expect(json).toMatchObject({ code: 'disposable_email' });
  });

  it.each([
    ['the flag', 'flagReadFails', false],
    ['the bought credits', 'creditReadFails', true],
  ] as const)(
    'builds the deck when the read of %s fails',
    async (_label, failingRead, flagged) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      photoTerms.disposableEmail = flagged;
      photoTerms[failingRead] = true;

      const { status } = await uploadPhoto({});

      expect(status).toBe(200);
    }
  );

  it('refuses a subscriber whose AI credits are spent before reading the photo', async () => {
    photoTerms.boughtCredits = 250;
    photoTerms.creditsSpent = 250;

    const { status, json } = await uploadPhoto({ subscriber: true });

    expect(status).toBe(402);
    expect(json).toMatchObject({ code: 'ai_credits_exhausted' });
    expect(creditReaderUserIds(photoTerms)).toEqual([42]);
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['a monthly plan, Auto Sync or a pass', { subscriber: true }],
    ['lifetime', { patreon: true }],
  ])(
    'builds the deck for a throwaway-email account on %s',
    async (_label, locals) => {
      photoTerms.disposableEmail = true;
      photoTerms.photosThisMonth = 50;

      const { status } = await uploadPhoto(locals);

      expect(status).toBe(200);
      expect(photoTerms.boughtCreditReads).toBe(0);
    }
  );

  it('refuses a free account whose unread photos are used up, with no model call', async () => {
    mockMessageCreate.mockResolvedValue({
      model: 'claude-sonnet-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '[]' }],
      usage: { input_tokens: 100, output_tokens: 5 },
    });
    for (let i = 0; i < FREE_UNREAD_PHOTOS_PER_MONTH; i++) {
      expect((await uploadPhoto({ owner: 902 })).status).not.toBe(429);
    }
    mockMessageCreate.mockClear();

    const { status, json } = await uploadPhoto({ owner: 902 });

    expect(status).toBe(429);
    expect(json).toMatchObject({
      code: PHOTO_ATTEMPTS_LIMITED_CODE,
      used: FREE_UNREAD_PHOTOS_PER_MONTH,
      limit: FREE_UNREAD_PHOTOS_PER_MONTH,
    });
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });
});
