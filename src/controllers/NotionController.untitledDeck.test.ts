import { vi, type Mock } from 'vitest';
import express from 'express';
import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import UsersRepository from '../data_layer/UsersRepository';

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

import { runConversion } from '../lib/conversionPool';
import JobRepository from '../data_layer/JobRepository';
import { FindOrCreateJobUseCase } from '../usecases/jobs/FindOrCreateJobUseCase';
import { CheckJobLimitUseCase } from '../usecases/jobs/CheckJobLimitUseCase';

const NATIVE_APP = '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0';

describe('a native app Notion conversion sent without a title', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (
      JobRepository as unknown as { TERMINAL_STATUSES: string[] }
    ).TERMINAL_STATUSES = ['done', 'failed', 'cancelled', 'interrupted'];
    (JobRepository as unknown as Mock).mockImplementation(function () {
      return { countOtherActiveJobsByOwner: vi.fn().mockResolvedValue(0) };
    });
    (FindOrCreateJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          job: { id: 77, status: 'started' },
          created: true,
        }),
      };
    });
    (CheckJobLimitUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(true) };
    });
    vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
      cards_used: 0,
      month_started_at: new Date(),
      disposable_email: false,
    });
  });

  it('queues the job named Untitled, the name the deck-ready email shows', async () => {
    const service = {
      getNotionAPI: vi.fn().mockResolvedValue({}),
    } as unknown as NotionService;
    const controller = new NotionController(service);
    const req = {
      body: { id: 'page-abc', type: 'page' },
      params: {},
      query: {},
      headers: { 'user-agent': NATIVE_APP },
    } as unknown as express.Request;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
      locals: { owner: '42' },
    } as unknown as express.Response;

    await controller.convert(req, res);

    const findOrCreate = (FindOrCreateJobUseCase as Mock).mock.results[0]
      .value as { execute: Mock };
    expect(findOrCreate.execute).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'page-abc', title: 'Untitled' })
    );
    expect(runConversion).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'page-abc', title: 'Untitled' })
    );
  });
});
