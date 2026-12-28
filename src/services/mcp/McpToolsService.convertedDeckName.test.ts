import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const builtDecks = vi.hoisted(
  () => [] as { name: string; guidDeckName?: string }[]
);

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

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      const payload = fs.readFileSync(
        path.join(this.currentDirectory, 'deck_info.json'),
        'utf8'
      );
      builtDecks.push(...JSON.parse(payload));
      const apkgPath = path.join(this.currentDirectory, 'deck.apkg');
      fs.writeFileSync(apkgPath, payload);
      return apkgPath;
    }
  },
}));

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
import instrumentedAxios from '../observability/instrumentedAxios';
import StorageHandler from '../../lib/storage/StorageHandler';
import type DownloadService from '../DownloadService';
import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUploadRepository } from '../../data_layer/UploadRespository';
import type { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';
import { wordLayouts } from '../../test/fakes/wordQuestionAnswerDocx';

const OWNER = '4343';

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
  return {
    deleteUpload: () => Promise.resolve(1),
    update: () => Promise.resolve([]),
    findByOwnerAndDedupeKey: () => Promise.resolve(null),
    insertConvertedDeck: () => Promise.resolve([]),
  } as unknown as IUploadRepository;
}

function inMemoryJobs(): JobRepository {
  return {
    create: () => Promise.resolve(),
    updateJobStatus: () => Promise.resolve(),
    deleteJob: () => Promise.resolve(),
  } as unknown as JobRepository;
}

describe('McpToolsService.convertToDeck with a Word document', () => {
  const environment = { ...process.env };
  let base: string;
  let savedTitles: string[];

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-word-'));
    process.env.UPLOAD_BASE = path.join(base, 'uploads');
    process.env.WORKSPACE_BASE = path.join(base, 'workspaces');
    process.env.SPACES_ENDPOINT = 'https://word-storage.invalid';
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'word-bucket';
    delete process.env.SKIP_CREATE_DECK;
    fs.mkdirSync(process.env.UPLOAD_BASE);
    fs.mkdirSync(process.env.WORKSPACE_BASE);
    savedTitles = [];
    builtDecks.length = 0;
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
    process.env = { ...environment };
    fs.rmSync(base, { recursive: true, force: true });
  });

  function connectorTools(): McpToolsService {
    const uploads = new UploadService(
      inMemoryUploads(),
      inMemoryJobs(),
      inMemoryUsers(),
      ...fakeUploadServiceDeps()
    );
    const notUsed = () => Promise.reject(new Error('nothing is held back'));
    return new McpToolsService(
      { getJobsByOwner: () => Promise.resolve([]) } as JobLister,
      {} as DownloadService,
      new ApkgPreviewService(),
      (req, res) => uploads.handleUpload(req, res),
      new StorageHandler(),
      {
        persist: (_owner, objectId, title) => {
          savedTitles.push(title);
          return Promise.resolve(objectId);
        },
      },
      {} as PhotoToFlashcardsUseCase,
      inMemoryUsers(),
      {
        holdForPlan: notUsed,
        hasWaitingHold: () => Promise.resolve(false),
        holdPartForPlan: notUsed,
      }
    );
  }

  it.each([
    [
      'the name it was given',
      { url: 'https://example.com/file', filename: 'Biology notes.docx' },
      'Biology notes',
    ],
    [
      'the last part of its link',
      { url: 'https://example.com/Biology_notes.docx' },
      'Biology_notes',
    ],
  ])(
    'saves the deck under %s, without the file ending',
    async (_label, input, name) => {
      vi.spyOn(instrumentedAxios, 'get').mockResolvedValue({
        data: wordLayouts.questionThenAnswerParagraphs(),
      } as never);

      const result = await connectorTools().convertToDeck(input, OWNER, {
        owner: Number(OWNER),
        patreon: false,
        requestId: 'mcp-word-document',
      });

      expect(result).toMatchObject({
        kind: 'deck',
        filename: `${name}.apkg`,
      });
      expect(savedTitles).toEqual([`${name}.apkg`]);
      expect(builtDecks).toMatchObject([
        { name, guidDeckName: `${name}.docx.html` },
      ]);
    },
    20_000
  );
});
