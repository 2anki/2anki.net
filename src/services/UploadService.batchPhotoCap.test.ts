import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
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
} from '../test/fakes/zipImageQuizAnthropic';
import { zipPhotoReadsCappedWarningText } from '../lib/zip/zipPhotoReadsCappedWarning';

const OWNER = 62;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function inMemoryUsers(): UsersRepository {
  return {
    getCardOptions: () => Promise.resolve(null),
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

function togglePage(title: string, question: string, answer: string) {
  return `<html><head><title>${title}</title></head><body><article><h1 class="page-title">${title}</h1><div class="page-body"><ul class="toggle"><li><details><summary>${question}</summary><p>${answer}</p></details></li></ul></div></article></body></html>`;
}

function zipOfTwoDecksWithPhotos(): Buffer {
  return Buffer.from(
    zipSync(
      {
        'cells/notes.html': strToU8(
          togglePage('Cells', 'Which organelle holds DNA?', 'The nucleus')
        ),
        'cells/quiz-1.png': PNG_HEADER,
        'atoms/notes.html': strToU8(
          togglePage('Atoms', 'Which particle is positive?', 'The proton')
        ),
        'atoms/quiz-2.png': PNG_HEADER,
      },
      { level: 0 }
    )
  );
}

async function webUploadOfTwoDeckZip() {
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
  const buffer = zipOfTwoDecksWithPhotos();
  const req = {
    files: [
      {
        originalname: 'two decks.zip',
        mimetype: 'application/zip',
        buffer,
        size: buffer.length,
      },
    ],
    body: { 'image-quiz-html-to-anki': 'true' },
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  const res = {
    locals: { requestId: 'batch-zip-quiz', owner: OWNER, subscriber: true },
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

describe('a multi-deck zip upload with photos from a paying account whose month of AI image reads is used up', () => {
  const environment = { ...process.env };
  let base: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-zip-quiz-'));
    process.env.WORKSPACE_BASE = base;
    process.env.SPACES_ENDPOINT = 'https://batch-zip-quiz-storage.invalid';
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'batch-zip-quiz-bucket';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-batch-zip-quiz';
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

  it('answers the batch JSON with the photo read cap notice and sends no photo to the model', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 2000;

    const res = await webUploadOfTwoDeckZip();

    expect(photoCalls()).toEqual([]);
    expect(zipPhotoReadEdge.reserved).toEqual([]);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'batch',
        warningCode: 'zip-photo-reads-capped:month:0:2:2000',
        warning: zipPhotoReadsCappedWarningText({
          limit: 'month',
          read: 0,
          notRead: 2,
          cap: 2000,
        }),
      })
    );
  }, 20_000);
});
