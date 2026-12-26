import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { APIError } from '@anthropic-ai/sdk/core/error';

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
  const spawn = () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    setImmediate(() => {
      const apkgPath = path.join(photoTerms.apkgDir, 'Photo deck.apkg');
      fs.writeFileSync(apkgPath, 'apkg');
      proc.stdout.emit('data', apkgPath);
      proc.emit('close', 0);
    });
    return proc;
  };
  return { ...actual, spawn, default: { ...actual, spawn } };
});

interface SessionLocals {
  owner: number | null;
  patreon: boolean;
  subscriber: boolean;
}

let mockLocals: SessionLocals = {
  owner: 42,
  patreon: false,
  subscriber: false,
};

vi.mock('./middleware/RequireAuthentication', () => {
  const attach = (res: express.Response) => {
    res.locals.owner = mockLocals.owner ?? undefined;
    res.locals.patreon = mockLocals.patreon;
    res.locals.subscriber = mockLocals.subscriber;
  };
  const OptionalAuthentication = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    attach(res);
    next();
  };
  const RequireAuthentication = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (mockLocals.owner == null) {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    attach(res);
    next();
  };
  return {
    __esModule: true,
    default: RequireAuthentication,
    OptionalAuthentication,
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import ErrorHandler from './middleware/ErrorHandler';
import { track } from '../services/events/track';
import {
  creditReaderUserIds,
  readCardUsage,
} from '../test/fakes/photoTermsAccount';

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const THROWAWAY_MESSAGE =
  "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans.";

const FREE_QUOTA_MESSAGE =
  "Free plan is 5 photos per month. You've used 5. Paid plans include AI credits for more.";

const FREE: SessionLocals = { owner: 42, patreon: false, subscriber: false };
const SUBSCRIBER: SessionLocals = {
  owner: 42,
  patreon: false,
  subscriber: true,
};
const LIFETIME: SessionLocals = { owner: 42, patreon: true, subscriber: false };

const SOURCES = ['web', 'ios', 'macos'] as const;

const CLAUDE_ORG_SECRET = 'org-7f3a-secret-workspace';
const CLAUDE_REQUEST_SECRET = 'req_011secretrequestid';

describe('POST /api/image-occlusion/photo-to-deck — free photo terms', () => {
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
    mockLocals = FREE;
    photoTerms.photosThisMonth = 0;
    photoTerms.disposableEmail = false;
    photoTerms.flagReadFails = false;
    photoTerms.boughtCredits = 0;
    photoTerms.creditsSpent = 0;
    photoTerms.creditReadFails = false;
    photoTerms.ankifyComp = false;
    photoTerms.boughtCreditReads = 0;
    photoTerms.creditReadUserIds = [];
    photoTerms.apkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-terms-'));
    mockCountByNameForUser.mockImplementation(async () =>
      Promise.resolve(photoTerms.photosThisMonth)
    );
    mockGetCardUsage.mockImplementation(async () => readCardUsage(photoTerms));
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
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (photoTerms.apkgDir.startsWith(os.tmpdir())) {
      fs.rmSync(photoTerms.apkgDir, { recursive: true, force: true });
    }
  });

  const postPhoto = async (source: string) => {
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
          source,
        }),
      }
    );
    const contentType = response.headers.get('content-type') ?? '';
    const body: unknown = contentType.includes('json')
      ? await response.json()
      : await response.arrayBuffer();
    return { status: response.status, body };
  };

  describe.each(SOURCES)('from the %s client', (source) => {
    it('refuses a free throwaway-email account before reading the photo, keeping the fields of the quota refusal', async () => {
      photoTerms.disposableEmail = true;

      const { status, body } = await postPhoto(source);

      expect(status).toBe(429);
      expect(body).toEqual({
        message: THROWAWAY_MESSAGE,
        code: 'disposable_email',
        used: 0,
        limit: 0,
      });
      expect(mockMessageCreate).not.toHaveBeenCalled();
      expect(mockCountByNameForUser).not.toHaveBeenCalled();
    });

    it('logs the refusal with the client surface and no account detail', async () => {
      photoTerms.disposableEmail = true;

      await postPhoto(source);

      expect(console.info).toHaveBeenCalledWith(
        JSON.stringify({
          event: 'photo_free_terms_refused',
          reason: 'disposable_email',
          surface: `photo_to_deck_${source}`,
        })
      );
    });

    it('refuses a throwaway-email account whose bought credits are under one call', async () => {
      photoTerms.disposableEmail = true;
      photoTerms.boughtCredits = 49;

      const { status } = await postPhoto(source);

      expect(status).toBe(429);
    });

    it('builds the deck for a free throwaway-email account whose bought credits cover the photo', async () => {
      photoTerms.disposableEmail = true;
      photoTerms.boughtCredits = 250;

      const { status } = await postPhoto(source);

      expect(status).toBe(200);
      expect(mockMessageCreate).toHaveBeenCalledTimes(1);
      expect(photoTerms.boughtCreditReads).toBeGreaterThan(0);
    });

    it('keeps the 5-a-month quota for a throwaway-email account paying with bought credits', async () => {
      photoTerms.disposableEmail = true;
      photoTerms.boughtCredits = 250;
      photoTerms.photosThisMonth = 5;

      const { status, body } = await postPhoto(source);

      expect(status).toBe(429);
      expect(body).toEqual({ message: FREE_QUOTA_MESSAGE, used: 5, limit: 5 });
    });

    it('builds the deck for an ordinary free account under the quota', async () => {
      photoTerms.photosThisMonth = 4;

      const { status } = await postPhoto(source);

      expect(status).toBe(200);
      expect(photoTerms.boughtCreditReads).toBe(0);
      expect(track).toHaveBeenCalledWith(
        'vision_photo_converted',
        expect.objectContaining({
          userId: 42,
          props: expect.objectContaining({
            surface: `photo_to_deck_${source}`,
            card_count: 1,
          }),
        })
      );
    });

    it('answers an ordinary free account at the quota with the same body as before', async () => {
      photoTerms.photosThisMonth = 5;

      const { status, body } = await postPhoto(source);

      expect(status).toBe(429);
      expect(body).toEqual({ message: FREE_QUOTA_MESSAGE, used: 5, limit: 5 });
      expect(console.info).not.toHaveBeenCalledWith(
        expect.stringContaining('photo_free_terms_refused')
      );
    });

    it.each([
      ['a monthly plan, Auto Sync or a pass', SUBSCRIBER],
      ['lifetime', LIFETIME],
    ])(
      'builds the deck for a throwaway-email account on %s without reading the flag',
      async (_label, locals) => {
        mockLocals = locals;
        photoTerms.disposableEmail = true;
        photoTerms.photosThisMonth = 50;

        const { status } = await postPhoto(source);

        expect(status).toBe(200);
        expect(mockGetCardUsage).not.toHaveBeenCalled();
        expect(mockCountByNameForUser).not.toHaveBeenCalled();
      }
    );

    it('refuses a throwaway-email account on an Ankify comp with no plan and no bought credits', async () => {
      photoTerms.disposableEmail = true;
      photoTerms.ankifyComp = true;

      const { status, body } = await postPhoto(source);

      expect(status).toBe(429);
      expect(body).toMatchObject({ code: 'disposable_email' });
    });

    it.each([
      ['no plan', false],
      ['an Ankify comp', true],
    ])(
      'builds the deck for a throwaway-email account on %s with a bought pack, charged as the same account on an ordinary address',
      async (_label, ankifyComp) => {
        photoTerms.disposableEmail = true;
        photoTerms.ankifyComp = ankifyComp;
        photoTerms.boughtCredits = 250;

        const { status } = await postPhoto(source);

        expect(status).toBe(200);
        const usage = vi
          .mocked(track)
          .mock.calls.find(([name]) => name === 'ai_usage_recorded');
        expect(usage?.[1]).toMatchObject({
          userId: 42,
          props: { surface: `photo_to_deck_${source}` },
        });
        expect(usage?.[1]?.props).not.toHaveProperty('paid_with');
      }
    );

    it.each([
      ['no plan', false],
      ['an Ankify comp', true],
    ])(
      'refuses a throwaway-email account on %s once its bought pack is spent',
      async (_label, ankifyComp) => {
        photoTerms.disposableEmail = true;
        photoTerms.ankifyComp = ankifyComp;
        photoTerms.boughtCredits = 250;
        photoTerms.creditsSpent = 201;

        const { status, body } = await postPhoto(source);

        expect(status).toBe(429);
        expect(body).toMatchObject({ code: 'disposable_email' });
        expect(mockMessageCreate).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['no plan', false],
      ['an Ankify comp', true],
    ])(
      'charges an account on %s with a bought pack and an ordinary address as before, with no bought-credit stamp',
      async (_label, ankifyComp) => {
        photoTerms.ankifyComp = ankifyComp;
        photoTerms.boughtCredits = 250;

        const { status } = await postPhoto(source);

        expect(status).toBe(200);
        const usage = vi
          .mocked(track)
          .mock.calls.find(([name]) => name === 'ai_usage_recorded');
        expect(usage?.[1]).toMatchObject({ userId: 42 });
        expect(usage?.[1]?.props).not.toHaveProperty('paid_with');
      }
    );

    it('asks a signed-out visitor to sign in, as before', async () => {
      mockLocals = { owner: null, patreon: false, subscriber: false };

      const { status, body } = await postPhoto(source);

      expect(status).toBe(401);
      expect(body).toEqual({ message: 'Authentication required' });
      expect(mockGetCardUsage).not.toHaveBeenCalled();
      expect(mockMessageCreate).not.toHaveBeenCalled();
    });
  });

  describe('when a terms read fails', () => {
    it('builds the deck when the flag read fails, logging only the error name', async () => {
      photoTerms.flagReadFails = true;

      const { status } = await postPhoto('web');

      expect(status).toBe(200);
      expect(mockMessageCreate).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        JSON.stringify({
          event: 'photo_free_terms_read_failed',
          read: 'throwaway_address',
          error: 'DatabaseUnavailableError',
        })
      );
    });

    it('keeps the monthly quota when the flag read fails', async () => {
      photoTerms.flagReadFails = true;
      photoTerms.photosThisMonth = 5;

      const { status, body } = await postPhoto('web');

      expect(status).toBe(429);
      expect(body).toEqual({ message: FREE_QUOTA_MESSAGE, used: 5, limit: 5 });
    });

    it('builds the deck for a throwaway-email account when the bought-credit read fails, logging only the error name', async () => {
      photoTerms.disposableEmail = true;
      photoTerms.creditReadFails = true;

      const { status } = await postPhoto('web');

      expect(status).toBe(200);
      expect(console.warn).toHaveBeenCalledWith(
        JSON.stringify({
          event: 'photo_free_terms_read_failed',
          read: 'bought_credits',
          error: 'DatabaseUnavailableError',
        })
      );
      expect(console.warn).not.toHaveBeenCalledWith(
        expect.stringContaining('secret')
      );
    });
  });

  it('refuses a subscriber whose AI credits are spent before reading the photo', async () => {
    mockLocals = SUBSCRIBER;
    photoTerms.boughtCredits = 250;
    photoTerms.creditsSpent = 250;

    const { status, body } = await postPhoto('web');

    expect(status).toBe(402);
    expect(body).toMatchObject({ code: 'ai_credits_exhausted' });
    expect(creditReaderUserIds(photoTerms)).toEqual([42]);
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it('reads the flag of an ordinary free account and skips the bought-credit read', async () => {
    await postPhoto('web');

    expect(mockGetCardUsage).toHaveBeenCalledWith(42);
    expect(photoTerms.boughtCreditReads).toBe(0);
  });

  describe('when the Claude API refuses the photo', () => {
    const claudeRefusal = (status: number, type: string) => {
      const body = {
        type: 'error',
        error: {
          type,
          message: `This request would exceed the rate limit for your organization (${CLAUDE_ORG_SECRET}) of 400,000 input tokens per minute.`,
        },
        request_id: CLAUDE_REQUEST_SECRET,
      };
      const headers = new Headers({ 'request-id': CLAUDE_REQUEST_SECRET });
      return APIError.generate(status, body, undefined, headers);
    };

    it.each([
      {
        status: 403,
        type: 'permission_error',
        source: 'web',
        locals: FREE,
        who: 'free',
      },
      {
        status: 403,
        type: 'permission_error',
        source: 'ios',
        locals: FREE,
        who: 'free',
      },
      {
        status: 403,
        type: 'permission_error',
        source: 'web',
        locals: SUBSCRIBER,
        who: 'paying',
      },
      {
        status: 429,
        type: 'rate_limit_error',
        source: 'web',
        locals: FREE,
        who: 'free',
      },
      {
        status: 429,
        type: 'rate_limit_error',
        source: 'ios',
        locals: FREE,
        who: 'free',
      },
      {
        status: 429,
        type: 'rate_limit_error',
        source: 'macos',
        locals: LIFETIME,
        who: 'lifetime',
      },
      {
        status: 429,
        type: 'rate_limit_error',
        source: 'web',
        locals: SUBSCRIBER,
        who: 'paying',
      },
    ])(
      'answers a Claude $status $type for a $who account on the $source client with 503 ai_unavailable, never our sign-in or quota answer',
      async ({ status, type, source, locals }) => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mockLocals = locals;
        mockMessageCreate.mockRejectedValue(claudeRefusal(status, type));

        const response = await postPhoto(source);

        expect(response.status).toBe(503);
        expect(response.body).toEqual({
          message:
            "Couldn't reach the AI that reads your photo. Try again in a few minutes.",
          code: 'ai_unavailable',
        });
        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(`upstream_status=${status}`)
        );
        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(CLAUDE_ORG_SECRET)
        );
      }
    );

    it('answers 503 ai_unavailable when the web page asks to offer choices', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockMessageCreate.mockRejectedValue(
        claudeRefusal(429, 'rate_limit_error')
      );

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
            source: 'web',
            clarify: '1',
          }),
        }
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'ai_unavailable' });
    });

    it.each([
      { status: 413, type: 'request_too_large', answered: 413, source: 'ios' },
      {
        status: 422,
        type: 'invalid_request_error',
        answered: 422,
        source: 'macos',
      },
      {
        status: 400,
        type: 'invalid_request_error',
        answered: 400,
        source: 'web',
      },
      { status: 529, type: 'overloaded_error', answered: 400, source: 'web' },
    ])(
      'answers a $status $type from the $source client with status $answered and none of the provider text',
      async ({ status, type, answered, source }) => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mockMessageCreate.mockRejectedValue(claudeRefusal(status, type));

        const response = await postPhoto(source);

        expect(response.status).toBe(answered);
        expect(response.body).toMatchObject({
          message:
            'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
        });
        expect(JSON.stringify(response.body)).not.toContain(CLAUDE_ORG_SECRET);
        expect(JSON.stringify(response.body)).not.toContain(
          CLAUDE_REQUEST_SECRET
        );
        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(CLAUDE_ORG_SECRET)
        );
      }
    );
  });
});
