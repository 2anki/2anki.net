import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';

// A job read that fails is never a cancel: the real UploadService, worker,
// PrepareDeck, ClaudeService and spend guard, with S3, the deck writer, the
// Anthropic SDK, the jobs table and the database readers faked at the edge.
// Every read of the job row rejects from the first Claude call until the
// decks are being stored.

const storedBodies = vi.hoisted(() => [] as string[]);
const jobReads = vi.hoisted(() => ({ failing: false }));

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class RecordingS3Client {
    async send(command: { input?: { Body?: unknown } }) {
      if (command instanceof actual.PutObjectCommand) {
        storedBodies.push(String(command.input?.Body ?? ''));
      }
      return {};
    }
  }
  return { ...actual, S3Client: RecordingS3Client };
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
      const deckInfo = JSON.parse(
        fs.readFileSync(
          path.join(this.currentDirectory, 'deck_info.json'),
          'utf8'
        )
      ) as { name?: string; cards: unknown[] }[];
      const cards = deckInfo.reduce((sum, deck) => sum + deck.cards.length, 0);
      const deckName = (deckInfo[0]?.name ?? 'deck').replace(/[^\w-]/g, '_');
      const apkgPath = path.join(this.currentDirectory, `${deckName}.apkg`);
      fs.writeFileSync(apkgPath, `cards:${cards}`);
      return fs.realpathSync(apkgPath);
    }
  },
}));

// The first response comes back truncated, so its two halves are sent too.
const CARDS_PER_RESPONSE = vi.hoisted(() => 5);
const sdk = vi.hoisted(() => ({ started: 0 }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  const stream = () => {
    const index = sdk.started++;
    if (index === 0) jobReads.failing = true;
    const message = Promise.resolve({
      id: `msg_${index}`,
      content: [
        {
          type: 'text',
          text: JSON.stringify([
            {
              deck: 'Claude deck',
              cards: Array.from({ length: CARDS_PER_RESPONSE }, (_, i) => ({
                q: `Front ${index}-${i}`,
                a: 'Back',
              })),
            },
          ]),
        },
      ],
      stop_reason: index === 0 ? 'max_tokens' : 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 1000 },
    });
    return { on: () => undefined, finalMessage: () => message };
  };
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream, create: vi.fn() } };
    }),
  };
});

const jobsTable = vi.hoisted(() => ({
  current: null as null | {
    findJobById: (objectId: string, owner: string) => Promise<unknown>;
  },
}));

vi.mock('../data_layer/createJobCancelReader', () => ({
  createJobCancelReader:
    () =>
    async ({ objectId, owner }: { objectId: string; owner: string }) =>
      (await jobsTable.current?.findJobById(objectId, owner)) == null,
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

vi.mock('../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    getPlanInputs: async () => ({
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: async () => 0,
    sumActivePurchasedCredits: async () => 0,
    activeGrantsLeft: async () => [],
    activePurchasedGrantsLeft: async () => [],
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-11-20T00:00:00.000Z'),
      windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    }),
    userCostSince: async () => 0,
    userCostSplitSince: async () => ({ costUsd: 0, boughtCredits: 0 }),
  }),
}));

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) => {
  const actual =
    await importActual<
      typeof import('../data_layer/AiUsageMetricsRepository')
    >();
  class QuietUsageReader {
    userRecordedCostSince = async () => 0;
    eventCountSince = async () => 0;
    anonymousPassRecordedCostSince = async () => 0;
    anonymousPassEventCountSince = async () => 0;
  }
  return { ...actual, AiUsageMetricsRepository: QuietUsageReader };
});

vi.mock('../data_layer/createAiGiftReaders', async (importActual) => {
  const actual =
    await importActual<typeof import('../data_layer/createAiGiftReaders')>();
  return {
    ...actual,
    createAiGiftReaders: () => ({
      isEnabled: async () => false,
      findGrant: async () => null,
      giftCostSince: async () => 0,
    }),
  };
});

vi.mock('./events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import UploadService from './UploadService';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type Uploads from '../data_layer/public/Uploads';
import type { IFeatureFlagsRepository } from '../data_layer/FeatureFlagsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { resetCreditMarkers } from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';
import type { UploadGiftModeDeps } from '../lib/claude/aiCredits/gift/uploadGiftMode';
import { resetAiSpendClaims } from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';

const OWNER = 42;
const CARDS_USED = 40;
const PARSER_CARDS = 25;

function fakeJobsTable() {
  const rows = new Map<string, { id: number; owner: string }>();
  const jobs = {
    rows,
    create: vi.fn(async (objectId: string, owner: string) => {
      rows.set(objectId, { id: 7, owner });
    }),
    updateJobStatus: vi.fn(async () => undefined),
    findJobById: vi.fn(async (objectId: string, owner: string) => {
      if (jobReads.failing) throw new Error('the jobs table timed out');
      const row = rows.get(objectId);
      return row?.owner === owner ? { ...row, object_id: objectId } : undefined;
    }),
    deleteJob: vi.fn(async (id: string) => {
      for (const [objectId, row] of rows) {
        if (String(row.id) === id) rows.delete(objectId);
      }
      return 1;
    }),
  };
  jobsTable.current = jobs;
  return jobs;
}

function usersWith(cardsUsed: number) {
  const month = { used: cardsUsed };
  return {
    getCardOptions: vi.fn().mockResolvedValue(null),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn(async () => ({
      cards_used: month.used,
      month_started_at: new Date('2026-12-01T00:00:00Z'),
      disposable_email: false,
    })),
    incrementCardUsage: vi.fn(async (_owner: unknown, cards: number) => {
      month.used += Math.max(0, cards);
      return 1;
    }),
    cardsUsed: () => month.used,
  };
}

function recordingUploads(): IUploadRepository {
  const unsupported = () => Promise.reject(new Error('not used by upload'));
  return {
    deleteUpload: () => Promise.resolve(1),
    getUploadsByOwner: () => Promise.resolve([] as Uploads[]),
    findByIdAndOwner: () => Promise.resolve(null),
    findConnectorDeckByObjectId: () => Promise.resolve(null),
    findByKey: () => Promise.resolve(null),
    findAllByObjectIdAndOwner: () => Promise.resolve([] as Uploads[]),
    update: vi.fn(async () => {
      jobReads.failing = false;
      return [] as Uploads[];
    }),
    getLastUploadForUser: () => Promise.resolve(null),
    getLastReconvertibleUpload: () => Promise.resolve(null),
    findByOwnerAndDedupeKey: () => Promise.resolve(null),
    insertNativeDeck: unsupported,
    insertNotionDeck: unsupported,
    insertConvertedDeck: unsupported,
  };
}

function noGift(): UploadGiftModeDeps {
  return {
    isEnabled: async () => false,
    findGrant: async () => null,
    giftCostSince: async () => 0,
    now: () => new Date('2026-12-17T12:00:00.000Z'),
    planSpent: async () => true,
    startGrant: async () => null,
  };
}

function notionPage(topic: string): Buffer {
  const toggles = Array.from(
    { length: 20 },
    (_, i) =>
      `<ul class="toggle"><li><details open=""><summary>${topic} front ${i}</summary><p>${topic} back ${i}</p></details></li></ul>`
  ).join('');
  return Buffer.from(
    `<html><head><title>${topic}</title></head><body><article class="page sans"><header><h1 class="page-title">${topic}</h1></header><div class="page-body">${toggles}</div></article></body></html>`
  );
}

function file(originalname: string, mimetype: string, buffer: Buffer) {
  return { originalname, mimetype, buffer, size: buffer.length };
}

function ankiAppXml(cards: number): Buffer {
  const body = Array.from(
    { length: cards },
    (_, i) =>
      `<card><field name="Front">bulk front ${i}</field><field name="Back">bulk back ${i}</field></card>`
  ).join('');
  return Buffer.from(
    `<deck name="Bulk"><fields><text name="Front" sides="10"></text><text name="Back" sides="01"></text></fields><cards>${body}</cards></deck>`
  );
}

function payingResponse() {
  const res = {
    locals: { owner: OWNER, subscriber: true, requestId: 'read-error' },
    headersSent: false,
    status: vi.fn(() => res),
    json: vi.fn(() => res),
    redirect: vi.fn(() => res),
    set: vi.fn(() => res),
    send: vi.fn(() => res),
    contentType: vi.fn(() => res),
    attachment: vi.fn(() => res),
  };
  return res as unknown as express.Response;
}

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
const originalSkip = process.env.SKIP_CREATE_DECK;
let workspaceBase: string;

beforeEach(() => {
  resetCreditMarkers();
  resetAiSpendClaims();
  resetInflightReservations();
  sdk.started = 0;
  jobReads.failing = false;
  storedBodies.length = 0;
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-read-error-'));
  process.env.WORKSPACE_BASE = workspaceBase;
  process.env.SPACES_ENDPOINT = 'https://cancel-storage.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'cancel-bucket';
  delete process.env.SKIP_CREATE_DECK;
  const noFlags: IFeatureFlagsRepository = {
    getAll: () => Promise.resolve([]),
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(null),
  };
  __setFeatureFlagDependencies({ repository: noFlags });
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  __resetFeatureFlagModuleForTests();
  jobsTable.current = null;
  process.env.WORKSPACE_BASE = originalWorkspaceBase;
  if (originalSkip == null) {
    delete process.env.SKIP_CREATE_DECK;
  } else {
    process.env.SKIP_CREATE_DECK = originalSkip;
  }
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

describe('a Claude job whose job row cannot be read while it converts', () => {
  it('stores every deck, counted as usual, and removes the job', async () => {
    const jobs = fakeJobsTable();
    const users = usersWith(CARDS_USED);
    const service = new UploadService(
      recordingUploads(),
      jobs as unknown as JobRepository,
      users as unknown as UsersRepository,
      ...fakeUploadServiceDeps(),
      undefined,
      noGift
    );
    const req = {
      files: [
        file('alpha.html', 'text/html', notionPage('alpha')),
        file('bulk.xml', 'application/xml', ankiAppXml(PARSER_CARDS)),
      ],
      body: { 'claude-ai-flashcards': 'true' },
      headers: {},
      cookies: {},
      path: '/api/upload/file',
    } as unknown as express.Request;

    await service.handleUpload(req, payingResponse());
    await vi.waitFor(() => expect(jobs.rows.size).toBe(0), { timeout: 15_000 });

    const cardsOfTheHalves = 2 * CARDS_PER_RESPONSE;
    expect(sdk.started).toBe(3);
    expect([...storedBodies].sort()).toEqual([
      `cards:${cardsOfTheHalves}`,
      `cards:${PARSER_CARDS}`,
    ]);
    expect(users.cardsUsed()).toBe(
      CARDS_USED + cardsOfTheHalves + PARSER_CARDS
    );
  }, 20_000);
});
