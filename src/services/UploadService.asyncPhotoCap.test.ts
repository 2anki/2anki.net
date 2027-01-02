import { vi, type MockInstance } from 'vitest';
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

vi.mock('../data_layer/createJobCancelReader', () => ({
  createJobCancelReader: () => async () => false,
}));

vi.mock(
  '../data_layer/ConversionResultCacheRepository',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../data_layer/ConversionResultCacheRepository')
      >();
    return { ...actual, getConversionResultCache: () => undefined };
  }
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
  anthropicEdge,
  fakeAnthropicFetch,
  photoCalls,
  resetAnthropicEdge,
  zipOfQuizPhotosAndNotes,
} from '../test/fakes/zipImageQuizAnthropic';
import { resetCreditMarkers } from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';
import { resetAiSpendClaims } from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';

const OWNER = 73;
const JOB_ROW = 9;
const CAP_LOG =
  '[UploadService] async upload kept zip photos past the AI read cap as plain images';

async function asyncUploadOfQuizZip() {
  const storedDeck = vi.fn().mockResolvedValue([]);
  const jobs = {
    create: vi.fn().mockResolvedValue({ id: JOB_ROW }),
    updateJobStatus: vi.fn().mockResolvedValue(undefined),
    findJobById: vi.fn().mockResolvedValue({ id: JOB_ROW }),
    deleteJob: vi.fn().mockResolvedValue(1),
    deleteRunningJob: vi.fn().mockResolvedValue(1),
  };
  const users = {
    getCardOptions: () => Promise.resolve(null),
    latestAiToggleEventName: () => Promise.resolve(null),
    getCardUsage: () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: new Date('2027-01-01T00:00:00Z'),
      }),
    incrementCardUsage: () => Promise.resolve(1),
  };
  const service = new UploadService(
    {
      update: storedDeck,
      findByOwnerAndDedupeKey: () => Promise.resolve(null),
    } as unknown as IUploadRepository,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps()
  );
  const buffer = zipOfQuizPhotosAndNotes();
  const req = {
    files: [
      {
        originalname: 'cells.zip',
        mimetype: 'application/zip',
        buffer,
        size: buffer.length,
      },
    ],
    body: {
      'claude-ai-flashcards': 'true',
      'image-quiz-html-to-anki': 'true',
    },
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  const res = {
    locals: { requestId: 'async-zip-quiz', owner: OWNER, subscriber: true },
    headersSent: false,
    status: vi.fn(() => res),
    json: vi.fn(() => res),
    set: vi.fn(() => res),
    send: vi.fn(() => res),
    contentType: vi.fn(() => res),
    redirect: vi.fn(() => res),
    attachment: vi.fn(() => res),
  };
  await service.handleUpload(req, res as unknown as express.Response);
  await vi.waitFor(() => expect(storedDeck).toHaveBeenCalled(), {
    timeout: 15_000,
  });
  return { res, storedDeck };
}

describe('an async Claude-cards upload of an image-quiz zip from a paying owner', () => {
  const environment = { ...process.env };
  let base: string;
  let info: MockInstance<typeof console.info>;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'async-zip-quiz-'));
    process.env.WORKSPACE_BASE = base;
    process.env.SPACES_ENDPOINT = 'https://async-zip-quiz-storage.invalid';
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'async-zip-quiz-bucket';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-async-zip-quiz';
    delete process.env.SKIP_CREATE_DECK;
    builtDecks.length = 0;
    resetCreditMarkers();
    resetAiSpendClaims();
    resetInflightReservations();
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
    info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    __resetFeatureFlagModuleForTests();
    process.env = { ...environment };
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('with the month used up logs the read cap for the job and still ships the deck', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 2000;

    const { res, storedDeck } = await asyncUploadOfQuizZip();

    expect(res.status).toHaveBeenCalledWith(202);
    expect(photoCalls()).toEqual([]);
    expect(anthropicEdge.calls.length).toBeGreaterThan(0);
    expect(zipPhotoReadEdge.reserved).toEqual([]);
    expect(info).toHaveBeenCalledWith(CAP_LOG, { job: JOB_ROW });
    expect(storedDeck).toHaveBeenCalledTimes(1);
    expect(
      builtDecks.flatMap((deck) => deck.cards.map((card) => card.name))
    ).toEqual(
      expect.arrayContaining([expect.stringContaining('What holds DNA?')])
    );
  }, 20_000);

  it('under the cap reads the photos and logs no read cap', async () => {
    const { res, storedDeck } = await asyncUploadOfQuizZip();

    expect(res.status).toHaveBeenCalledWith(202);
    expect(photoCalls()).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(info).not.toHaveBeenCalledWith(CAP_LOG, expect.anything());
    expect(storedDeck).toHaveBeenCalledTimes(1);
  }, 20_000);
});
