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
import {
  CONVERSION_OUT_OF_MEMORY_REASON,
  HTML_NESTED_TOO_DEEPLY_REASON,
} from '../../usecases/jobs/jobFailureReason';
import { MAX_PARSABLE_ELEMENTS } from '../../lib/parser/htmlTooLargeToParse';
import { markdownNestedTooDeeply } from '../../test/fakes/nestedHtml';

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
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-deep-up-'));
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-deep-ws-'));
  process.env.UPLOAD_BASE = uploadBase;
  process.env.WORKSPACE_BASE = workspaceBase;
  process.env.SPACES_ENDPOINT = 'https://deep-storage.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'deep-bucket';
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

describe('McpToolsService.convertToDeck with an HTML page nested too deeply', () => {
  it('relays the nested_too_deeply code with the English advice', async () => {
    const levels = 1_000;
    const result = await connectorTools().convertToDeck(
      {
        text: `<!doctype html><html><body><ul><li>Question${'<div>'.repeat(levels)}answer${'</div>'.repeat(levels)}</li></ul></body></html>`,
        filename: 'notes.html',
      },
      '4343',
      { owner: 4343, patreon: false, requestId: 'mcp-nested-too-deeply' }
    );

    expect(result).toMatchObject({
      kind: 'error',
      code: 'nested_too_deeply',
      message: HTML_NESTED_TOO_DEEPLY_REASON,
    });
  }, 20_000);
});

describe('McpToolsService.createDeck with subdecks and a card it cannot read', () => {
  const createWithBack = (
    tools: McpToolsService,
    back: string,
    patreon = false
  ) =>
    tools.createDeck(
      [
        { front: 'Question', back: 'Answer', deck: 'One' },
        { front: 'Question', back, deck: 'Two' },
      ],
      'Notes',
      undefined,
      '4343',
      { owner: 4343, patreon }
    );

  it('answers a card nested too deeply with the code and the English advice', async () => {
    expect(
      await createWithBack(connectorTools(), markdownNestedTooDeeply())
    ).toEqual({
      kind: 'error',
      code: 'nested_too_deeply',
      message: HTML_NESTED_TOO_DEEPLY_REASON,
    });
  });

  it('answers a card too large to parse with the code and the English advice', async () => {
    expect(
      await createWithBack(
        connectorTools(),
        '*a* '.repeat(MAX_PARSABLE_ELEMENTS + 1_000)
      )
    ).toEqual({
      kind: 'error',
      code: 'too_large',
      message: CONVERSION_OUT_OF_MEMORY_REASON,
    });
  }, 60_000);

  it.each([
    ['no card is left this month', 100],
    ['one card is left this month', 99],
  ])('saves nothing for a plan when %s', async (_label, cardsUsed) => {
    const hold = vi.fn(async () => new Date('2027-01-04T12:00:00Z'));

    const result = await createWithBack(
      connectorTools({ cardsUsed, hold }),
      markdownNestedTooDeeply()
    );

    expect(result).toMatchObject({ kind: 'error', code: 'nested_too_deeply' });
    expect(hold).not.toHaveBeenCalled();
  });

  it('gives a paying account past the free cards the advice, not a hold', async () => {
    const hold = vi.fn(async () => new Date('2027-01-04T12:00:00Z'));

    const result = await createWithBack(
      connectorTools({ cardsUsed: 100, hold }),
      markdownNestedTooDeeply(),
      true
    );

    expect(result).toEqual({
      kind: 'error',
      code: 'nested_too_deeply',
      message: HTML_NESTED_TOO_DEEPLY_REASON,
    });
    expect(hold).not.toHaveBeenCalled();
  });
});
