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
import { NotAPowerPointFileError } from '../../infrastracture/adapters/fileConversion/ConvertPPTToPDF';

const originalEnv = {
  UPLOAD_BASE: process.env.UPLOAD_BASE,
  WORKSPACE_BASE: process.env.WORKSPACE_BASE,
  SPACES_ENDPOINT: process.env.SPACES_ENDPOINT,
  SPACES_DEFAULT_BUCKET_NAME: process.env.SPACES_DEFAULT_BUCKET_NAME,
};
let uploadBase: string;
let workspaceBase: string;

function inMemoryUsers(): UsersRepository {
  return {
    getCardUsage: () =>
      Promise.resolve({
        cards_used: 0,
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

function connectorTools(): McpToolsService {
  const uploads = new UploadService(
    inMemoryUploads(),
    inMemoryJobs(),
    inMemoryUsers(),
    ...fakeUploadServiceDeps()
  );
  const notUsed = () => Promise.reject(new Error('no hold on a parse error'));
  return new McpToolsService(
    { getJobsByOwner: () => Promise.resolve([]) } as JobLister,
    {} as DownloadService,
    new ApkgPreviewService(),
    (req, res) => uploads.handleUpload(req, res),
    new StorageHandler(),
    { persist: (_owner, objectId) => Promise.resolve(objectId) },
    {} as PhotoToFlashcardsUseCase,
    inMemoryUsers(),
    {
      holdForPlan: notUsed,
      hasWaitingHold: () => Promise.resolve(false),
      holdPartForPlan: notUsed,
    }
  );
}

beforeAll(() => {
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ppt-up-'));
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ppt-ws-'));
  process.env.UPLOAD_BASE = uploadBase;
  process.env.WORKSPACE_BASE = workspaceBase;
  process.env.SPACES_ENDPOINT = 'https://ppt-storage.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'ppt-bucket';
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

describe('McpToolsService.convertToDeck with a file that is not a PowerPoint', () => {
  it('relays the not_a_powerpoint code with the English export advice', async () => {
    const result = await connectorTools().convertToDeck(
      {
        text: '<!doctype html><html><body><p>notes</p></body></html>',
        filename: 'slides.pptx',
      },
      '4343',
      { owner: 4343, patreon: false, requestId: 'mcp-not-a-powerpoint' }
    );

    expect(result).toMatchObject({
      kind: 'error',
      code: 'not_a_powerpoint',
      message: new NotAPowerPointFileError().message,
    });
  }, 20_000);
});
