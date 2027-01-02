import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';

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

vi.mock('../lib/conversionPool', async (importActual) => {
  const actual = await importActual<typeof import('../lib/conversionPool')>();
  const worker = await import('../usecases/uploads/worker');
  return { ...actual, runUploadGeneration: worker.runUploadGenerationInWorker };
});

vi.mock('../lib/anki/CardGenerator', () => ({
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
      return fs.realpathSync(apkgPath);
    }
  },
}));

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('./events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

import UploadService from './UploadService';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../test/fakes/zipPhotoReads';
import {
  fakeAnthropicFetch,
  photoCalls,
  resetAnthropicEdge,
  zipOfQuizPhotos,
} from '../test/fakes/zipImageQuizAnthropic';
import { zipPhotoReadsCappedWarningText } from '../lib/zip/zipPhotoReadsCappedWarning';

const OWNER = 61;
const STORED_IMAGE_QUIZ = { 'image-quiz-html-to-anki': 'true' };

function inMemoryUsers(): UsersRepository {
  return {
    getCardOptions: () => Promise.resolve(STORED_IMAGE_QUIZ),
    latestAiToggleEventName: () => Promise.resolve(null),
    getCardUsage: () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: new Date('2027-01-01T00:00:00Z'),
      }),
    incrementCardUsage: () => Promise.resolve(2),
    addCardUsageWithinLimit: () => Promise.resolve(true),
  } as unknown as UsersRepository;
}

async function appUploadOfQuizPhotoZip() {
  const service = new UploadService(
    {
      update: () => Promise.resolve([]),
      findByOwnerAndDedupeKey: () => Promise.resolve(null),
      insertConvertedDeck: () => Promise.resolve([]),
    } as unknown as IUploadRepository,
    {} as JobRepository,
    inMemoryUsers(),
    ...fakeUploadServiceDeps()
  );
  const buffer = zipOfQuizPhotos();
  const req = {
    files: [
      {
        originalname: 'quiz photos.zip',
        mimetype: 'application/zip',
        buffer,
        size: buffer.length,
      },
    ],
    body: { source: 'app' },
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  const res = {
    locals: { requestId: 'app-zip-quiz', owner: OWNER, subscriber: true },
    headersSent: false,
    status: vi.fn(() => res),
    json: vi.fn(() => res),
    set: vi.fn(() => res),
    send: vi.fn(() => res),
    contentType: vi.fn(() => res),
    redirect: vi.fn(() => res),
    setHeader: vi.fn(() => res),
    attachment: vi.fn(() => res),
    end: vi.fn(() => res),
  };
  await service.handleUpload(req, res as unknown as express.Response);
  return res;
}

function imageQuizCards() {
  return builtDecks.flatMap((deck) => deck.cards.map((card) => card.name));
}

function imageQuizBacks() {
  return builtDecks.flatMap((deck) =>
    deck.cards.map((card) => card.back.replace(/<[^>]*>/g, '').trim())
  );
}

describe('an app zip upload from a paying account with the image quiz stored in its card options', () => {
  const environment = { ...process.env };
  let base: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'app-zip-quiz-'));
    process.env.WORKSPACE_BASE = base;
    process.env.SPACES_ENDPOINT = 'https://app-zip-quiz-storage.invalid';
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'app-zip-quiz-bucket';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-app-zip-quiz';
    delete process.env.SKIP_CREATE_DECK;
    builtDecks.length = 0;
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    resetAnthropicEdge();
    storedAiProviderChoices.set(OWNER, 'anthropic');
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

  it('reads each photo through the model and counts the reads against the account', async () => {
    const res = await appUploadOfQuizPhotoZip();

    expect(photoCalls()).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved.map((row) => row.owner.userId)).toEqual([
      OWNER,
      OWNER,
    ]);
    expect(imageQuizCards()).toEqual([
      expect.stringContaining('Which organelle holds DNA?'),
      expect.stringContaining('Which organelle holds DNA?'),
    ]);
    expect(imageQuizBacks()).toEqual(['The nucleus', 'The nucleus']);
    expect(res.set).not.toHaveBeenCalledWith(
      'X-Warning-Code',
      expect.stringMatching(/^zip-photo-reads-capped:/)
    );
  }, 20_000);

  it('with the month used up sends no photo to the model, keeps both photos as images and says so', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 2000;

    const res = await appUploadOfQuizPhotoZip();

    expect(photoCalls()).toEqual([]);
    expect(zipPhotoReadEdge.reserved).toEqual([]);
    expect(imageQuizCards()).toEqual([
      expect.stringMatching(/<img src="[0-9a-f]+\.png">/),
      expect.stringMatching(/<img src="[0-9a-f]+\.png">/),
    ]);
    expect(imageQuizBacks()).toEqual(['', '']);
    expect(res.set).toHaveBeenCalledWith(
      'X-Warning',
      zipPhotoReadsCappedWarningText({
        limit: 'month',
        read: 0,
        notRead: 2,
        cap: 2000,
      })
    );
    expect(res.set).toHaveBeenCalledWith(
      'X-Warning-Code',
      'zip-photo-reads-capped:month:0:2:2000'
    );
  }, 20_000);
});
