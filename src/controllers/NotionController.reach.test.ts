import { vi, type Mock } from 'vitest';
import express from 'express';
import { inspect } from 'node:util';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import UsersRepository from '../data_layer/UsersRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';

vi.mock('../lib/conversionPool', () => ({
  __esModule: true,
  runConversion: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../services/events/track', () => ({
  __esModule: true,
  track: vi.fn(),
}));
vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));
vi.mock('../data_layer/createAiGiftReaders', () => ({
  createAiGiftReaders: () => ({ findGrant: async () => null }),
}));
vi.mock('../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({ sumActivePurchasedCredits: async () => 0 }),
}));
vi.mock('../data_layer/JobRepository');
vi.mock('../usecases/jobs/FindOrCreateJobUseCase');
vi.mock('../usecases/jobs/ClaimJobForRestartUseCase');
vi.mock('../usecases/jobs/CheckJobLimitUseCase');
vi.mock('../usecases/jobs/CheckRoomForNewJobUseCase');
vi.mock('../usecases/jobs/CancelJobUseCase');

import { runConversion } from '../lib/conversionPool';
import JobRepository from '../data_layer/JobRepository';
import { FindOrCreateJobUseCase } from '../usecases/jobs/FindOrCreateJobUseCase';
import { ClaimJobForRestartUseCase } from '../usecases/jobs/ClaimJobForRestartUseCase';
import { CheckJobLimitUseCase } from '../usecases/jobs/CheckJobLimitUseCase';
import { CheckRoomForNewJobUseCase } from '../usecases/jobs/CheckRoomForNewJobUseCase';
import { CancelJobUseCase } from '../usecases/jobs/CancelJobUseCase';

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const NATIVE_APP = '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0';
const PAGE_ID = '5d1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a4b';
const JOB_NUMBER = 77;
const WALL_ARM_OWNER = '42';

function splitFlag(on: boolean) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG ? on : null),
      set: () => Promise.resolve(null),
    },
  });
}

function notionErrorNaming(id: string) {
  return new APIResponseError({
    code: APIErrorCode.ObjectNotFound,
    status: 404,
    message: `Could not find block with ID: ${id}.`,
    headers: {},
    rawBodyText: `{"object":"error","message":"Could not find block with ID: ${id}."}`,
    additional_data: undefined,
    request_id: 'notion-req-1',
  });
}

function jobMocks(updateJobStatus: Mock) {
  (
    JobRepository as unknown as { TERMINAL_STATUSES: string[] }
  ).TERMINAL_STATUSES = ['done', 'failed', 'cancelled', 'interrupted'];
  (JobRepository as unknown as Mock).mockImplementation(function () {
    return { updateJobStatus };
  });
  (FindOrCreateJobUseCase as Mock).mockImplementation(function () {
    return {
      execute: vi.fn().mockResolvedValue({
        job: { id: JOB_NUMBER, status: 'started' },
        created: true,
      }),
    };
  });
  (ClaimJobForRestartUseCase as Mock).mockImplementation(function () {
    return { execute: vi.fn().mockResolvedValue(true) };
  });
  (CheckJobLimitUseCase as Mock).mockImplementation(function () {
    return { execute: vi.fn().mockResolvedValue(true) };
  });
  (CheckRoomForNewJobUseCase as Mock).mockImplementation(function () {
    return { execute: vi.fn().mockResolvedValue(true) };
  });
  (CancelJobUseCase as Mock).mockImplementation(function () {
    return { execute: vi.fn().mockResolvedValue(undefined) };
  });
}

const arms: [string, string, Record<string, unknown>][] = [
  ['native app', NATIVE_APP, {}],
  ['paying browser', BROWSER, { subscriber: true }],
  ['wall-split arm', BROWSER, {}],
];

describe('NotionController convert log lines for every caller', () => {
  let controller: NotionController;
  let req: Partial<express.Request>;
  let res: Partial<express.Response>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let infoSpy: ReturnType<typeof vi.spyOn>;

  async function convertFailingWith(
    error: Error,
    userAgent: string,
    locals: Record<string, unknown>
  ) {
    jobMocks(vi.fn().mockResolvedValue(undefined));
    (runConversion as Mock).mockRejectedValue(error);
    req.headers = { 'user-agent': userAgent };
    res.locals = { ...res.locals, ...locals };
    await controller.convert(req as express.Request, res as express.Response);
    await new Promise((resolve) => setTimeout(resolve, 10));
    return (runConversion as Mock).mock.calls[0][0];
  }

  const logged = () =>
    inspect([errorSpy.mock.calls, infoSpy.mock.calls], { depth: null });

  beforeEach(() => {
    vi.clearAllMocks();
    splitFlag(true);
    controller = new NotionController({
      getNotionAPI: vi.fn(),
    } as unknown as NotionService);
    req = {
      body: { id: PAGE_ID, title: 'Test Page', type: 'page' },
      params: {},
      query: {},
    };
    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
      locals: { owner: WALL_ARM_OWNER, requestId: 'req-reach-1' },
    };
    vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
      cards_used: 0,
      month_started_at: new Date(),
      disposable_email: false,
    });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
  });

  it('puts the wall-split owner in the wall arm', async () => {
    const queued = await convertFailingWith(
      notionErrorNaming(PAGE_ID),
      BROWSER,
      {}
    );

    expect(queued.wallSplitArm).toBe('wall');
  });

  it.each(arms)(
    'logs a %s job whose worker fails on a Notion error by job number, without the page id',
    async (_label, userAgent, locals) => {
      await convertFailingWith(notionErrorNaming(PAGE_ID), userAgent, locals);

      expect(errorSpy.mock.calls).toEqual([
        [
          '[notion/convert] worker failed',
          {
            requestId: 'req-reach-1',
            jobId: JOB_NUMBER,
            owner: WALL_ARM_OWNER,
            error: expect.objectContaining({
              name: 'APIResponseError',
              code: APIErrorCode.ObjectNotFound,
              message: 'Could not find block with ID: <redacted>.',
            }),
          },
        ],
      ]);
      expect(logged()).not.toContain(PAGE_ID);
    }
  );

  it.each([
    ['native app', true, NATIVE_APP, {}],
    ['paying browser', true, BROWSER, { subscriber: true }],
    ['wall-split arm', false, BROWSER, {}],
  ] as const)(
    'logs a %s job the pool drain interrupted with resumable %s, without the page id',
    async (_label, resumable, userAgent, locals) => {
      await convertFailingWith(
        new Error('Terminating worker thread'),
        userAgent,
        locals
      );

      expect(infoSpy.mock.calls).toContainEqual([
        '[notion/convert] worker interrupted by pool drain',
        {
          requestId: 'req-reach-1',
          jobId: JOB_NUMBER,
          owner: WALL_ARM_OWNER,
          resumable,
        },
      ]);
      expect(logged()).not.toContain(PAGE_ID);
    }
  );
});
