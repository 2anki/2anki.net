import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class SilentS3Client {
    async send() {
      return {};
    }
  }
  return { ...actual, S3Client: SilentS3Client };
});

vi.mock('../../lib/conversionPool', async (importActual) => {
  const actual =
    await importActual<typeof import('../../lib/conversionPool')>();
  const worker = await import('../../usecases/uploads/worker');
  return {
    ...actual,
    runUploadGeneration: worker.runUploadGenerationInWorker,
  };
});

vi.mock('../events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

vi.mock('../events/track', () => ({ track: vi.fn() }));

import { McpToolsService, type JobLister } from './McpToolsService';
import UploadService from '../UploadService';
import ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import StorageHandler from '../../lib/storage/StorageHandler';
import type DownloadService from '../DownloadService';
import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUploadRepository } from '../../data_layer/UploadRespository';
import type Uploads from '../../data_layer/public/Uploads';
import type { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';
import { HTML_NESTED_TOO_DEEPLY_REASON } from '../../usecases/jobs/jobFailureReason';
import { MAX_FRAGMENT_TAG_WORK } from '../../lib/parser/htmlTooLargeToParse';

const originalEnv = {
  UPLOAD_BASE: process.env.UPLOAD_BASE,
  WORKSPACE_BASE: process.env.WORKSPACE_BASE,
  SPACES_ENDPOINT: process.env.SPACES_ENDPOINT,
  SPACES_DEFAULT_BUCKET_NAME: process.env.SPACES_DEFAULT_BUCKET_NAME,
};
let uploadBase: string;
let workspaceBase: string;

function inMemoryUsers(cardsUsed = 0): UsersRepository {
  return {
    getCardUsage: () =>
      Promise.resolve({
        cards_used: cardsUsed,
        month_started_at: new Date('2026-12-01T00:00:00Z'),
      }),
    incrementCardUsage: () => Promise.resolve(1),
    addCardUsageWithinLimit: () => Promise.resolve(true),
    getCardOptions: () => Promise.resolve(null),
  } as unknown as UsersRepository;
}

function inMemoryUploads(): IUploadRepository {
  const unsupported = () => Promise.reject(new Error('not used by upload'));
  return {
    deleteUpload: () => Promise.resolve(1),
    getUploadsByOwner: () => Promise.resolve([] as Uploads[]),
    findByIdAndOwner: () => Promise.resolve(null),
    findConnectorDeckByObjectId: () => Promise.resolve(null),
    findByKey: () => Promise.resolve(null),
    findAllByObjectIdAndOwner: () => Promise.resolve([] as Uploads[]),
    update: () => Promise.resolve([] as Uploads[]),
    getLastUploadForUser: () => Promise.resolve(null),
    getLastReconvertibleUpload: () => Promise.resolve(null),
    findByOwnerAndDedupeKey: () => Promise.resolve(null),
    insertNativeDeck: unsupported,
    insertNotionDeck: unsupported,
    insertConvertedDeck: unsupported,
  };
}

function inMemoryJobs(): JobRepository {
  return {
    create: () => Promise.resolve(),
    updateJobStatus: () => Promise.resolve(),
    deleteJob: () => Promise.resolve(),
  } as unknown as JobRepository;
}

function connectorTools(
  account: { cardsUsed: number; hold: () => Promise<Date | null> } = {
    cardsUsed: 0,
    hold: () => Promise.reject(new Error('no hold on a parse error')),
  }
): McpToolsService {
  const uploads = new UploadService(
    inMemoryUploads(),
    inMemoryJobs(),
    inMemoryUsers(),
    ...fakeUploadServiceDeps()
  );
  return new McpToolsService(
    { getJobsByOwner: () => Promise.resolve([]) } as JobLister,
    {} as DownloadService,
    new ApkgPreviewService(),
    (req, res) => uploads.handleUpload(req, res),
    new StorageHandler(),
    { persist: (_owner, objectId) => Promise.resolve(objectId) },
    {} as PhotoToFlashcardsUseCase,
    inMemoryUsers(account.cardsUsed),
    {
      holdForPlan: account.hold,
      hasWaitingHold: () => Promise.resolve(false),
      holdPartForPlan: account.hold,
    }
  );
}

beforeAll(() => {
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-wide-up-'));
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-wide-ws-'));
  process.env.UPLOAD_BASE = uploadBase;
  process.env.WORKSPACE_BASE = workspaceBase;
  process.env.SPACES_ENDPOINT = 'https://wide-storage.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'wide-bucket';
});

afterAll(() => {
  fs.rmSync(uploadBase, { recursive: true, force: true });
  fs.rmSync(workspaceBase, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

beforeEach(() => {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
});

describe('McpToolsService.createDeck with a card back of many top-level paragraphs', () => {
  it('answers a back past the fragment tag work limit with the nested_too_deeply code', async () => {
    const paragraphs = 15_000;
    expect(paragraphs ** 2).toBeGreaterThan(MAX_FRAGMENT_TAG_WORK);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const result = await connectorTools().createDeck(
      [
        { front: 'Question', back: 'Answer' },
        { front: 'Wide', back: 'a\n\n'.repeat(paragraphs) },
      ],
      'Notes',
      undefined,
      '4343',
      { owner: 4343, patreon: false }
    );

    expect(result).toEqual({
      kind: 'error',
      code: 'nested_too_deeply',
      message: HTML_NESTED_TOO_DEEPLY_REASON,
    });
    expect(info).toHaveBeenCalledWith(
      '[DeckParser] card over the fragment tag work limit, refused',
      expect.objectContaining({ thresholdTagWork: MAX_FRAGMENT_TAG_WORK })
    );
    info.mockRestore();
  }, 60_000);
});
