import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type express from 'express';

const photoTerms = vi.hoisted(() => ({
  photosThisMonth: 0,
  disposableEmail: false,
  boughtCreditsCover: false,
  apkgDir: '',
}));

const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockBoughtCreditsCover = vi.hoisted(() => vi.fn());

vi.mock('../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../lib/claude/ClaudeService', async (importActual) => ({
  ...(await importActual<typeof import('../lib/claude/ClaudeService')>()),
  getAnthropicClient: () => ({ messages: { create: mockMessageCreate } }),
}));

vi.mock('../lib/claude/aiSpendGuard', async (importActual) => ({
  ...(await importActual<typeof import('../lib/claude/aiSpendGuard')>()),
  withAiBudget: (_subject: unknown, run: () => Promise<unknown>) => run(),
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
import { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type { IEventsRepository } from '../data_layer/EventsRepository';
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

function photoEvents(): IEventsRepository {
  return {
    countByNameForUser: vi.fn(async () =>
      Promise.resolve(photoTerms.photosThisMonth)
    ),
  } as unknown as IEventsRepository;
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
      photoToFlashcards: new PhotoToFlashcardsUseCase(photoEvents(), {
        isThrowawayAddress: async (userId) =>
          (await users.getCardUsage(userId)).disposable_email === true,
        boughtCreditsCover: mockBoughtCreditsCover,
      }),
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
    photoTerms.photosThisMonth = 0;
    photoTerms.disposableEmail = false;
    photoTerms.boughtCreditsCover = false;
    photoTerms.apkgDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'upload-photo-')
    );
    process.env.WORKSPACE_BASE = photoTerms.apkgDir;
    __setFeatureFlagDependencies({ repository: noFlagsSet() });
    mockBoughtCreditsCover.mockImplementation(async () =>
      Promise.resolve(photoTerms.boughtCreditsCover)
    );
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
    expect(mockBoughtCreditsCover).not.toHaveBeenCalled();
  });

  it('builds the deck for a throwaway-email account whose bought credits cover the photo', async () => {
    photoTerms.disposableEmail = true;
    photoTerms.boughtCreditsCover = true;

    const { status } = await uploadPhoto({});

    expect(status).toBe(200);
    expect(mockMessageCreate).toHaveBeenCalledTimes(1);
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
      expect(mockBoughtCreditsCover).not.toHaveBeenCalled();
    }
  );
});
