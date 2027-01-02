import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const builtDecks = vi.hoisted(
  () => [] as { name: string; cards: { name: string; back: string }[] }[]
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

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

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
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../../test/fakes/zipPhotoReads';
import {
  fakeAnthropicFetch,
  photoCalls,
  resetAnthropicEdge,
  zipOfQuizPhotos,
} from '../../test/fakes/zipImageQuizAnthropic';

const OWNER = '4747';

function inMemoryUsers(): UsersRepository {
  return {
    getCardUsage: () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: new Date('2027-01-01T00:00:00Z'),
      }),
    incrementCardUsage: () => Promise.resolve(2),
    addCardUsageWithinLimit: () => Promise.resolve(true),
    latestAiToggleEventName: () => Promise.resolve(null),
    getCardOptions: () =>
      Promise.resolve({ 'image-quiz-html-to-anki': 'true' }),
  } as unknown as UsersRepository;
}

function connectorTools(): McpToolsService {
  const uploads = new UploadService(
    {
      deleteUpload: () => Promise.resolve(1),
      update: () => Promise.resolve([]),
      findByOwnerAndDedupeKey: () => Promise.resolve(null),
      insertConvertedDeck: () => Promise.resolve([]),
    } as unknown as IUploadRepository,
    {
      create: () => Promise.resolve(),
      updateJobStatus: () => Promise.resolve(),
      deleteJob: () => Promise.resolve(),
    } as unknown as JobRepository,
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

function convertQuizPhotoZip() {
  vi.spyOn(instrumentedAxios, 'get').mockResolvedValue({
    data: zipOfQuizPhotos(),
  } as never);
  return connectorTools().convertToDeck(
    { url: 'https://example.com/quiz-photos.zip' },
    OWNER,
    { owner: Number(OWNER), subscriber: true, requestId: 'mcp-zip-quiz' }
  );
}

function cardFronts() {
  return builtDecks.flatMap((deck) => deck.cards.map((card) => card.name));
}

describe('McpToolsService.convertToDeck with a zip of photos from a paying account with the image quiz stored', () => {
  const environment = { ...process.env };
  let base: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-zip-quiz-'));
    process.env.UPLOAD_BASE = path.join(base, 'uploads');
    process.env.WORKSPACE_BASE = path.join(base, 'workspaces');
    process.env.SPACES_ENDPOINT = 'https://mcp-zip-quiz-storage.invalid';
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'mcp-zip-quiz-bucket';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-mcp-zip-quiz';
    delete process.env.SKIP_CREATE_DECK;
    fs.mkdirSync(process.env.UPLOAD_BASE);
    fs.mkdirSync(process.env.WORKSPACE_BASE);
    builtDecks.length = 0;
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    resetAnthropicEdge();
    storedAiProviderChoices.set(Number(OWNER), 'anthropic');
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicFetch));
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
    process.env = { ...environment };
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('reads each photo through the model and delivers a deck of their questions', async () => {
    const result = await convertQuizPhotoZip();

    expect(result).toMatchObject({ kind: 'deck' });
    expect(photoCalls()).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved.map((row) => row.owner.userId)).toEqual([
      Number(OWNER),
      Number(OWNER),
    ]);
    expect(cardFronts()).toEqual([
      expect.stringContaining('Which organelle holds DNA?'),
      expect.stringContaining('Which organelle holds DNA?'),
    ]);
  }, 20_000);

  it('with the month used up sends no photo to the model and still delivers the photos as image cards', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 2000;

    const result = await convertQuizPhotoZip();

    expect(result).toMatchObject({ kind: 'deck' });
    expect(photoCalls()).toEqual([]);
    expect(zipPhotoReadEdge.reserved).toEqual([]);
    expect(cardFronts()).toEqual([
      expect.stringMatching(/<img src="[0-9a-f]+\.png">/),
      expect.stringMatching(/<img src="[0-9a-f]+\.png">/),
    ]);
  }, 20_000);
});
