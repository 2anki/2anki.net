import { vi, type MockedClass } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';

vi.mock('../usecases/uploads/GeneratePackagesUseCase', () => ({
  __esModule: true,
  default: vi.fn(),
}));

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: vi.fn().mockResolvedValue(false),
}));

const workspace = vi.hoisted(() => ({ location: '' }));
vi.mock('../lib/parser/WorkSpace', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      id: 'page-limit-ws-id',
      get location() {
        return workspace.location;
      },
      getFirstAPKG: () => Promise.resolve(null),
    };
  }),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { delete: vi.fn(), uploadFile: vi.fn(), uniqify: vi.fn() };
  }),
}));

import GeneratePackagesUseCase from '../usecases/uploads/GeneratePackagesUseCase';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from '../infrastracture/adapters/fileConversion/convertPDFToImages';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { track } from './events/track';
import UploadService from './UploadService';

const MockGeneratePackagesUseCase = GeneratePackagesUseCase as MockedClass<
  typeof GeneratePackagesUseCase
>;

describe('UploadService.handleUpload — PDF page limit on a free AI job', () => {
  beforeEach(() => {
    workspace.location = fs.mkdtempSync(path.join(os.tmpdir(), 'page-limit-'));
    vi.mocked(track).mockClear();
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(new Error(PDF_EXCEEDS_MAX_PAGE_LIMIT)),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(workspace.location, { recursive: true, force: true });
  });

  it.each([
    ['web', {}],
    ['the MCP connector', { mcp_auth: true }],
  ])(
    'logs the refusal as info and counts it once for a free account on gift credits from %s',
    async (_caller, callerLocals) => {
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const updateJobStatus = vi.fn().mockResolvedValue(undefined);
      const jobs = {
        create: vi.fn().mockResolvedValue(undefined),
        updateJobStatus,
        findJobById: vi.fn().mockResolvedValue({ id: 7 }),
        deleteJob: vi.fn().mockResolvedValue(undefined),
      } as unknown as JobRepository;
      const users = {
        getCardUsage: vi
          .fn()
          .mockResolvedValue({ cards_used: 0, month_started_at: new Date() }),
        getCardOptions: vi.fn().mockResolvedValue(null),
      } as unknown as UsersRepository;
      const service = new UploadService(
        {} as IUploadRepository,
        jobs,
        users,
        ...fakeUploadServiceDeps(),
        undefined,
        () => ({
          isEnabled: async () => true,
          findGrant: async () => ({
            id: 3,
            userId: 42,
            credits: 100,
            claimedAt: new Date('2026-11-25T10:00:00.000Z'),
            expiresAt: new Date('2099-11-27T10:00:00.000Z'),
          }),
          giftCostSince: async () => 0,
          now: () => new Date('2026-11-25T12:00:00.000Z'),
          planSpent: async () => false,
          startGrant: async () => null,
        })
      );
      const status = vi.fn();
      const res = {
        locals: { owner: 42, subscriber: false, ...callerLocals },
        status,
        json: vi.fn(),
        set: vi.fn(),
        send: vi.fn(),
      };
      status.mockReturnValue(res);

      await service.handleUpload(
        {
          files: [
            {
              originalname: 'lecture.html',
              mimetype: 'text/html',
              size: 4096,
              path: '/tmp/lecture.html',
            },
          ],
          body: { 'claude-ai-flashcards': 'true' },
          path: '/api/upload/file',
        } as unknown as express.Request,
        res as unknown as express.Response
      );

      await vi.waitFor(() =>
        expect(updateJobStatus).toHaveBeenCalledWith(
          'page-limit-ws-id',
          '42',
          'failed',
          PDF_EXCEEDS_MAX_PAGE_LIMIT
        )
      );
      expect(status).toHaveBeenCalledWith(202);
      const failures = vi
        .mocked(track)
        .mock.calls.filter(([event]) => event === 'conversion_failed');
      expect(failures).toHaveLength(1);
      expect(failures[0][1]).toMatchObject({
        props: { reason: 'pdf_page_limit' },
      });
      expect(infoSpy).toHaveBeenCalledWith(
        '[UploadService] async job user-input state',
        { jobId: 'page-limit-ws-id', kind: 'PdfPageLimit' }
      );
      expect(errorSpy).not.toHaveBeenCalled();
    }
  );
});
