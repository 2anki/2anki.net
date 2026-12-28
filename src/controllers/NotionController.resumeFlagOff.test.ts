import { vi, type Mock } from 'vitest';
import express from 'express';
import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import UsersRepository from '../data_layer/UsersRepository';
import { NOTION_RESUMING_REASON } from '../lib/workerTermination';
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
vi.mock('../data_layer/JobRepository');
vi.mock('../usecases/jobs/FindOrCreateJobUseCase');
vi.mock('../usecases/jobs/ClaimJobForRestartUseCase');
vi.mock('../usecases/jobs/CheckJobLimitUseCase');
vi.mock('../usecases/jobs/CancelJobUseCase');

import { runConversion } from '../lib/conversionPool';
import JobRepository from '../data_layer/JobRepository';
import { FindOrCreateJobUseCase } from '../usecases/jobs/FindOrCreateJobUseCase';
import { ClaimJobForRestartUseCase } from '../usecases/jobs/ClaimJobForRestartUseCase';
import { CheckJobLimitUseCase } from '../usecases/jobs/CheckJobLimitUseCase';
import { CancelJobUseCase } from '../usecases/jobs/CancelJobUseCase';

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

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

function setupConvertMocks(updateJobStatus: Mock) {
  (
    JobRepository as unknown as { TERMINAL_STATUSES: string[] }
  ).TERMINAL_STATUSES = ['done', 'failed', 'cancelled', 'interrupted'];
  (JobRepository as unknown as Mock).mockImplementation(function () {
    return {
      updateJobStatus,
      countOtherActiveJobsByOwner: vi.fn().mockResolvedValue(0),
    };
  });
  (FindOrCreateJobUseCase as Mock).mockImplementation(function () {
    return {
      execute: vi.fn().mockResolvedValue({
        job: { id: 77, status: 'started' },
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
  (CancelJobUseCase as Mock).mockImplementation(function () {
    return { execute: vi.fn().mockResolvedValue(undefined) };
  });
}

describe('NotionController convert while the signed-in wall split is off', () => {
  let controller: NotionController;
  let req: Partial<express.Request>;
  let res: Partial<express.Response>;

  beforeEach(() => {
    vi.clearAllMocks();
    const service = {
      getNotionAPI: vi.fn().mockResolvedValue({
        listBlocksPage: vi.fn().mockResolvedValue({
          results: [],
          next_cursor: null,
          has_more: false,
        }),
        getPage: vi.fn().mockResolvedValue(null),
      }),
    } as unknown as NotionService;
    controller = new NotionController(service);
    req = {
      body: { id: 'page-abc', title: 'Test Page', type: 'page' },
      params: {},
      query: {},
      headers: { 'user-agent': BROWSER },
    };
    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
      locals: { owner: '42' },
    } as unknown as Partial<express.Response>;
    vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
      cards_used: 0,
      month_started_at: new Date(),
      disposable_email: false,
    });
  });

  afterEach(() => {
    (UsersRepository.prototype.getCardUsage as Mock).mockRestore?.();
    __resetFeatureFlagModuleForTests();
  });

  it('marks a free browser job the pool drain interrupted to start again on its own while the flag is off', async () => {
    splitFlag(false);
    const updateJobStatus = vi.fn().mockResolvedValue(undefined);
    setupConvertMocks(updateJobStatus);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    (runConversion as Mock).mockRejectedValue(
      new Error('Terminating worker thread')
    );

    await controller.convert(req as express.Request, res as express.Response);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(updateJobStatus).toHaveBeenCalledWith(
      'page-abc',
      '42',
      'interrupted',
      NOTION_RESUMING_REASON
    );
  });
});
