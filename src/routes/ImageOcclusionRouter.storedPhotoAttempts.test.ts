import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';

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
  deckWorkspaces: [] as string[],
}));

const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockGetCardUsage = vi.hoisted(() => vi.fn());
const mockCountByNameForUser = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../services/events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/IoDraftRepository', () => ({
  IoDraftRepository: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/NotionRespository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/EventsRepository', () => ({
  EventsRepository: vi.fn().mockImplementation(function () {
    return { countByNameForUser: mockCountByNameForUser };
  }),
}));

vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { getCardUsage: mockGetCardUsage };
  }),
}));

vi.mock('../data_layer/createAiCreditReaders', async () => {
  const { fakeCreditReaders } = await import('../test/fakes/photoTermsAccount');
  return { createAiCreditReaders: () => fakeCreditReaders(photoTerms) };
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
  const spawn = (
    _command: string,
    _args: string[],
    options: { cwd: string }
  ) => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    photoTerms.deckWorkspaces.push(options.cwd);
    setImmediate(() => {
      const apkgPath = path.join(options.cwd, 'Photo deck.apkg');
      fs.writeFileSync(apkgPath, 'apkg');
      proc.stdout.emit('data', apkgPath);
      proc.emit('close', 0);
    });
    return proc;
  };
  return { ...actual, spawn, default: { ...actual, spawn } };
});

interface SessionLocals {
  owner: number;
  patreon: boolean;
  subscriber: boolean;
}

let mockLocals: SessionLocals = { owner: 1, patreon: false, subscriber: false };

vi.mock('./middleware/RequireAuthentication', () => {
  const attach = (res: express.Response) => {
    res.locals.owner = mockLocals.owner;
    res.locals.patreon = mockLocals.patreon;
    res.locals.subscriber = mockLocals.subscriber;
  };
  const passThrough = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    attach(res);
    next();
  };
  return {
    __esModule: true,
    default: passThrough,
    OptionalAuthentication: passThrough,
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import ErrorHandler from './middleware/ErrorHandler';
import { readCardUsage } from '../test/fakes/photoTermsAccount';
import { FREE_UNREAD_PHOTOS_PER_MONTH } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const NO_CARDS_REPLY = {
  model: 'claude-sonnet-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: '[]' }],
  usage: { input_tokens: 100, output_tokens: 5 },
};

let nextOwner = 5000;
const freshFreeAccount = (): SessionLocals => ({
  owner: nextOwner++,
  patreon: false,
  subscriber: false,
});

describe('POST /api/image-occlusion/photo-to-deck — unread photos stored before this process started', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(defaultJsonBody());
    app.use(ImageOcclusionRouter());
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        if (!err) {
          next();
          return;
        }
        void ErrorHandler(res, req, err);
      }
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLocals = freshFreeAccount();
    photoTerms.photosThisMonth = 0;
    mockGetCardUsage.mockImplementation(async () => readCardUsage(photoTerms));
    mockMessageCreate.mockResolvedValue(NO_CARDS_REPLY);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const workspace of photoTerms.deckWorkspaces.splice(0)) {
      if (workspace.startsWith(os.tmpdir())) {
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    }
  });

  const postPhoto = async (extra: Record<string, unknown> = {}) => {
    const response = await fetch(
      `${baseUrl}/api/image-occlusion/photo-to-deck`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: ONE_BY_ONE_PNG_BASE64,
          mediaType: 'image/png',
          width: 1,
          height: 1,
          source: 'ios',
          ...extra,
        }),
      }
    );
    const contentType = response.headers.get('content-type') ?? '';
    const body: unknown = contentType.includes('json')
      ? await response.json()
      : await response.arrayBuffer();
    return { status: response.status, body };
  };

  it('refuses a free account whose stored unread photos already fill the month, without calling Claude', async () => {
    mockCountByNameForUser.mockImplementation(async (name: string) =>
      Promise.resolve(
        name === 'vision_photo_unread' ? FREE_UNREAD_PHOTOS_PER_MONTH : 0
      )
    );

    const { status, body } = await postPhoto();

    expect(status).toBe(429);
    expect(body).toMatchObject({
      code: 'photo_attempts_limited',
      used: FREE_UNREAD_PHOTOS_PER_MONTH,
      limit: FREE_UNREAD_PHOTOS_PER_MONTH,
    });
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it('refuses the clarify flow the same way once the month is used up', async () => {
    mockCountByNameForUser.mockImplementation(async (name: string) =>
      Promise.resolve(
        name === 'vision_photo_unread' ? FREE_UNREAD_PHOTOS_PER_MONTH : 0
      )
    );

    const { status, body } = await postPhoto({ clarify: 1 });

    expect(status).toBe(429);
    expect(body).toMatchObject({ code: 'photo_attempts_limited' });
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it('still reads the photo when one stored try is left', async () => {
    mockCountByNameForUser.mockImplementation(async (name: string) =>
      Promise.resolve(
        name === 'vision_photo_unread' ? FREE_UNREAD_PHOTOS_PER_MONTH - 1 : 0
      )
    );

    expect((await postPhoto()).status).toBe(422);
    expect(mockMessageCreate).toHaveBeenCalledTimes(1);
  });
});
