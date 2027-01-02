import { vi, type MockInstance } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import type express from 'express';

// Cancel in My decks on a running Claude job, from the upload route to the
// stored deck: the real UploadService, worker, PrepareDeck, ClaudeService and
// spend guard, with S3, the deck writer, the Anthropic SDK, the jobs table and
// the database readers faked at the edge. The cancel goes through the real
// DeleteJobUseCase while the first Claude call is out.

const storedBodies = vi.hoisted(() => [] as string[]);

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

const deckWriter = vi.hoisted(() => ({ broken: false }));

vi.mock('../lib/anki/CardGenerator', async () => {
  const { PythonZeroCardsError } =
    await import('../lib/anki/PythonZeroCardsError');
  return {
    __esModule: true,
    default: class FakePythonCardGenerator {
      constructor(private readonly currentDirectory: string) {}
      async run(): Promise<string> {
        if (deckWriter.broken) throw new Error('the deck writer broke');
        const deckInfo = JSON.parse(
          fs.readFileSync(
            path.join(this.currentDirectory, 'deck_info.json'),
            'utf8'
          )
        ) as { name?: string; cards: unknown[] }[];
        const cards = deckInfo.reduce(
          (sum, deck) => sum + deck.cards.length,
          0
        );
        if (cards === 0) throw new PythonZeroCardsError('no cards to write');
        const deckName = (deckInfo[0]?.name ?? 'deck').replace(/[^\w-]/g, '_');
        const apkgPath = path.join(this.currentDirectory, `${deckName}.apkg`);
        fs.writeFileSync(apkgPath, `cards:${cards}`);
        return fs.realpathSync(apkgPath);
      }
    },
  };
});

// Every Claude response carries CARDS_PER_RESPONSE cards. The first comes back
// truncated, so it would be followed by two more calls for its halves.
const CARDS_PER_RESPONSE = vi.hoisted(() => 5);
const sdk = vi.hoisted(() => ({
  started: 0,
  emptyResponses: false,
  duringFirstCall: null as null | (() => Promise<void>),
}));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  const stream = () => {
    const index = sdk.started++;
    const during =
      index === 0 && sdk.duringFirstCall != null
        ? sdk.duringFirstCall()
        : Promise.resolve();
    const message = during.then(() => ({
      id: `msg_${index}`,
      content: [
        {
          type: 'text',
          text: sdk.emptyResponses
            ? 'no cards here'
            : JSON.stringify([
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
    }));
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

// Which credits a free account converts on: its bought pack, the gift, or the
// AI allowance of an Ankify comp with no pack.
const funding = vi.hoisted(() => ({ gift: false, ankifyComp: false }));
const hasPack = () => !funding.gift && !funding.ankifyComp;
const GIFT = vi.hoisted(() => ({
  id: 3,
  userId: 42,
  credits: 100,
  claimedAt: new Date('2026-12-16T10:00:00.000Z'),
  expiresAt: new Date('2099-01-01T00:00:00.000Z'),
  firstUsedAt: null,
}));

vi.mock('../data_layer/createAiCreditReaders', () => {
  const pack = [{ id: 1, expiresAt: new Date('2099-01-01'), creditsLeft: 250 }];
  return {
    createAiCreditReaders: () => ({
      getPlanInputs: async () => ({
        passes: [],
        subscriptions: [],
        patreon: false,
        ankifyAccess: funding.ankifyComp,
      }),
      sumActiveCredits: async () => (hasPack() ? 250 : 0),
      sumActivePurchasedCredits: async () => (hasPack() ? 250 : 0),
      activeGrantsLeft: async () => (hasPack() ? pack : []),
      activePurchasedGrantsLeft: async () => (hasPack() ? pack : []),
      activeGrantWindow: async () => ({
        windowStart: new Date('2026-11-20T00:00:00.000Z'),
        windowEnd: new Date('2027-02-18T00:00:00.000Z'),
      }),
      userCostSince: async () => 0,
      userCostSplitSince: async () => ({ costUsd: 0, boughtCredits: 0 }),
    }),
  };
});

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
      isEnabled: async () => funding.gift,
      findGrant: async () => (funding.gift ? GIFT : null),
      giftCostSince: async () => 0,
    }),
  };
});

const recordedEvents = vi.hoisted(
  () => [] as { name: string; props: Record<string, unknown> }[]
);

vi.mock('./events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: (event: { name: string; props: Record<string, unknown> }) => {
      recordedEvents.push(event);
    },
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import UploadService from './UploadService';
import JobService from './JobService';
import DeleteJobUseCase from '../usecases/jobs/DeleteJobUseCase';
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
import { MONTHLY_CARD_LIMIT } from '../usecases/users/CheckMonthlyCardLimitUseCase';
import { resetAiSpendClaims } from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';

const OWNER = 42;
const FREE = { owner: OWNER };
const PAYING = { owner: OWNER, subscriber: true };
const claudeOn = { 'claude-ai-flashcards': 'true' };
const KEPT_LOG = '[UploadService] cancelled job kept the cards Claude made';
const NOTHING_KEPT_LOG =
  '[UploadService] cancelled job ended with nothing kept';

interface JobRow {
  id: number;
  object_id: string;
  owner: string;
  type: string;
  status: string;
  download_key: string | null;
}

function fakeJobsTable() {
  const rows = new Map<string, JobRow>();
  let nextId = 7;
  const find = (objectId: string, owner: string) => {
    const row = rows.get(objectId);
    return row != null && row.owner === owner ? row : undefined;
  };
  const jobs = {
    rows,
    seed(objectId: string, status: string) {
      rows.set(objectId, {
        id: nextId++,
        object_id: objectId,
        owner: String(OWNER),
        type: 'claude',
        status,
        download_key: null,
      });
    },
    create: vi.fn(async (objectId: string, owner: string) => {
      const row = {
        id: nextId++,
        object_id: objectId,
        owner,
        type: 'claude',
        status: 'started',
        download_key: null,
      };
      rows.set(objectId, row);
      return row;
    }),
    updateJobStatus: vi.fn(
      async (objectId: string, owner: string, status: string) => {
        const row = find(objectId, owner);
        if (row != null) row.status = status;
      }
    ),
    findJobById: vi.fn(async (objectId: string, owner: string) =>
      find(objectId, owner)
    ),
    getJobsByOwner: vi.fn(async (owner: string) =>
      [...rows.values()].filter((row) => row.owner === owner)
    ),
    findJobWithDownloadKey: vi.fn(async (id: number, owner: string) =>
      [...rows.values()].find((row) => row.id === id && row.owner === owner)
    ),
    deleteJob: vi.fn(async (id: string, owner: string) => {
      for (const [objectId, row] of rows) {
        if (String(row.id) === String(id) && row.owner === owner) {
          rows.delete(objectId);
        }
      }
      return 1;
    }),
    restartJob: vi.fn(async (objectId: string, owner: string) => {
      const row = find(objectId, owner);
      if (row == null) return undefined;
      row.status = 'started';
      return row;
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
    update: vi.fn().mockResolvedValue([] as Uploads[]),
    getLastUploadForUser: () => Promise.resolve(null),
    getLastReconvertibleUpload: () => Promise.resolve(null),
    findByOwnerAndDedupeKey: () => Promise.resolve(null),
    insertNativeDeck: unsupported,
    insertNotionDeck: unsupported,
    insertConvertedDeck: unsupported,
  };
}

function giftDeps(): UploadGiftModeDeps {
  return {
    isEnabled: async () => funding.gift,
    findGrant: async () => (funding.gift ? GIFT : null),
    giftCostSince: async () => 0,
    now: () => new Date('2026-12-17T12:00:00.000Z'),
    planSpent: async () => true,
    startGrant: async () => null,
  };
}

function responseWith(locals: Record<string, unknown>) {
  let status = 0;
  let body: unknown = null;
  const res = {
    locals: { ...locals, requestId: 'cancel-ai-job' },
    headersSent: false,
    status: vi.fn((code: number) => {
      status = code;
      return res;
    }),
    json: vi.fn((payload: unknown) => {
      body = payload;
      return res;
    }),
    redirect: vi.fn(() => res),
    set: vi.fn(() => res),
    send: vi.fn(() => res),
    contentType: vi.fn(() => res),
    attachment: vi.fn(() => res),
  };
  return {
    res: res as unknown as express.Response,
    status: () => status,
    body: () => body,
  };
}

function notionPage(topic: string, toggleCount = 20): Buffer {
  const toggles = Array.from(
    { length: toggleCount },
    (_, i) =>
      `<ul class="toggle"><li><details open=""><summary>${topic} front ${i}</summary><p>${topic} back ${i}</p></details></li></ul>`
  ).join('');
  return Buffer.from(
    `<html><head><title>${topic}</title></head><body><article class="page sans"><header><h1 class="page-title">${topic}</h1></header><div class="page-body">${toggles}</div></article></body></html>`
  );
}

function htmlFile(topic: string) {
  const buffer = notionPage(topic);
  return {
    originalname: `${topic}.html`,
    mimetype: 'text/html',
    buffer,
    size: buffer.length,
  };
}

function ankiAppXmlFile(cards: number) {
  const body = Array.from(
    { length: cards },
    (_, i) =>
      `<card><field name="Front">bulk front ${i}</field><field name="Back">bulk back ${i}</field></card>`
  ).join('');
  const buffer = Buffer.from(
    `<deck name="Bulk"><fields><text name="Front" sides="10"></text><text name="Back" sides="01"></text></fields><cards>${body}</cards></deck>`
  );
  return {
    originalname: 'bulk.xml',
    mimetype: 'application/xml',
    buffer,
    size: buffer.length,
  };
}

function serviceWith(
  jobs: ReturnType<typeof fakeJobsTable>,
  users: ReturnType<typeof usersWith>,
  uploads: IUploadRepository
) {
  return new UploadService(
    uploads,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps(),
    undefined,
    giftDeps
  );
}

// What My decks does: DELETE /api/upload/jobs/:id with the job's numeric id.
function cancelFromMyDecks(
  jobs: ReturnType<typeof fakeJobsTable>,
  service: UploadService
) {
  return async () => {
    const [row] = [...jobs.rows.values()];
    await new DeleteJobUseCase(
      new JobService(jobs as unknown as JobRepository),
      service
    ).execute(String(row.id), String(OWNER));
  };
}

function cardsInStoredDecks(): number {
  return storedBodies.reduce(
    (sum, body) => sum + Number(body.replace('cards:', '')),
    0
  );
}

function billedCalls(): Record<string, unknown>[] {
  return recordedEvents
    .filter((event) => event.name === 'ai_usage_recorded')
    .map((event) => event.props);
}

let info: MockInstance<typeof console.info>;

function cancelledJobSettled() {
  return vi.waitFor(
    () =>
      expect(
        info.mock.calls.some(
          ([line]) => line === KEPT_LOG || line === NOTHING_KEPT_LOG
        )
      ).toBe(true),
    { timeout: 15_000 }
  );
}

async function upload(options: {
  files: ReturnType<typeof htmlFile>[];
  cardsUsed: number;
  locals: Record<string, unknown>;
  cancel: boolean;
}) {
  const jobs = fakeJobsTable();
  const users = usersWith(options.cardsUsed);
  const uploads = recordingUploads();
  const service = serviceWith(jobs, users, uploads);
  if (options.cancel) sdk.duringFirstCall = cancelFromMyDecks(jobs, service);
  const req = {
    files: options.files,
    body: { ...claudeOn },
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  const response = responseWith(options.locals);
  await service.handleUpload(req, response.res);
  return { ...response, jobs, users, uploads };
}

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
const originalSkip = process.env.SKIP_CREATE_DECK;
let workspaceBase: string;

beforeEach(() => {
  resetCreditMarkers();
  resetAiSpendClaims();
  resetInflightReservations();
  sdk.started = 0;
  sdk.emptyResponses = false;
  sdk.duringFirstCall = null;
  funding.gift = false;
  funding.ankifyComp = false;
  deckWriter.broken = false;
  storedBodies.length = 0;
  recordedEvents.length = 0;
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-ai-job-'));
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
  info = vi.spyOn(console, 'info');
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

describe.each([
  [
    'a free account at the monthly limit on bought credits',
    FREE,
    MONTHLY_CARD_LIMIT,
    false,
    { paid_with: 'bought_credits' },
  ],
  [
    'a free account at the monthly limit on the gift',
    FREE,
    MONTHLY_CARD_LIMIT,
    true,
    { gift_id: 3 },
  ],
  ['a paying account', PAYING, 40, false, { surface: 'conversion' }],
])(
  'Cancel on the running Claude job of %s',
  (_who, locals, cardsUsed, onGift, billedTo) => {
    beforeEach(() => {
      funding.gift = onGift;
    });

    it('makes no Claude call after the cancel and bills only the one made', async () => {
      const { status } = await upload({
        files: [htmlFile('alpha')],
        cardsUsed,
        locals,
        cancel: true,
      });
      expect(status()).toBe(202);
      await cancelledJobSettled();

      expect(sdk.started).toBe(1);
      expect(billedCalls()).toEqual([expect.objectContaining(billedTo)]);
    }, 20_000);

    it('keeps the deck of what Claude made, counted as an uncancelled job counts it', async () => {
      const { users } = await upload({
        files: [htmlFile('alpha')],
        cardsUsed,
        locals,
        cancel: true,
      });
      await cancelledJobSettled();

      const countedLikeAnUncancelledJob =
        locals === PAYING ? CARDS_PER_RESPONSE : 0;
      expect(cardsInStoredDecks()).toBe(CARDS_PER_RESPONSE);
      expect(users.cardsUsed()).toBe(cardsUsed + countedLikeAnUncancelledJob);
      expect(info).toHaveBeenCalledWith(KEPT_LOG, {
        job: expect.any(Number),
        decks: 1,
        cards: CARDS_PER_RESPONSE,
      });
    }, 20_000);
  }
);

describe('Cancel on a free account on bought credits, cards left this month', () => {
  it('drops a file the parser built beside the Claude file, so cancel ships no uncounted parser cards', async () => {
    const leaving25 = MONTHLY_CARD_LIMIT - 25;
    const { users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(25)],
      cardsUsed: leaving25,
      locals: FREE,
      cancel: true,
    });
    await cancelledJobSettled();

    expect(storedBodies).toEqual([`cards:${CARDS_PER_RESPONSE}`]);
    expect(users.cardsUsed()).toBe(leaving25);
  }, 20_000);

  it('ships nothing and starts no AI retry when Claude had made no cards, not the parser deck of the page', async () => {
    sdk.emptyResponses = true;
    const { uploads, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: FREE,
      cancel: true,
    });
    await cancelledJobSettled();

    expect(info).toHaveBeenCalledWith(NOTHING_KEPT_LOG, {
      job: expect.any(Number),
    });
    expect(sdk.started).toBe(1);
    expect(storedBodies).toEqual([]);
    expect(uploads.update).not.toHaveBeenCalled();
    expect(users.cardsUsed()).toBe(0);
  }, 20_000);
});

describe('a conversion that fails after Cancel', () => {
  it('writes no failed status and starts no AI retry', async () => {
    deckWriter.broken = true;
    const { jobs } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 40,
      locals: PAYING,
      cancel: true,
    });
    await cancelledJobSettled();

    expect(info).toHaveBeenCalledWith(NOTHING_KEPT_LOG, {
      job: expect.any(Number),
      kind: expect.any(String),
    });
    expect(jobs.updateJobStatus).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'failed',
      expect.anything()
    );
    expect(jobs.create).toHaveBeenCalledTimes(1);
    expect(sdk.started).toBe(1);
  }, 20_000);
});

describe('a job that fails after its own promotion removed the job row', () => {
  it('is reported as a failure, not as a cancel', async () => {
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const jobs = fakeJobsTable();
    const removeRow = jobs.deleteJob.getMockImplementation()!;
    jobs.deleteJob.mockImplementation(async (id: string, owner: string) => {
      await removeRow(id, owner);
      throw new Error('the jobs table dropped the connection');
    });
    const service = serviceWith(jobs, usersWith(40), recordingUploads());
    const req = {
      files: [htmlFile('alpha')],
      body: { ...claudeOn },
      headers: {},
      cookies: {},
      path: '/api/upload/file',
    } as unknown as express.Request;
    await service.handleUpload(req, responseWith(PAYING).res);
    await vi.waitFor(
      () =>
        expect(error).toHaveBeenCalledWith(
          '[UploadService] async job failed',
          expect.anything()
        ),
      { timeout: 15_000 }
    );

    expect(jobs.rows.size).toBe(0);
    expect(info).not.toHaveBeenCalledWith(NOTHING_KEPT_LOG, expect.anything());
  }, 20_000);
});

function everyLoggedLine(): string {
  const methods = ['log', 'info', 'warn', 'error'] as const;
  return methods
    .flatMap((method) => vi.mocked(console[method]).mock.calls)
    .map((call) => inspect(call, { depth: 10 }))
    .join('\n');
}

describe('the log lines of a cancelled Claude job', () => {
  it('name an upload by its job number, never by its workspace id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { jobs } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 40,
      locals: PAYING,
      cancel: true,
    });
    await cancelledJobSettled();

    const workspaceId = jobs.create.mock.calls[0][0];
    expect(info).toHaveBeenCalledWith(KEPT_LOG, {
      job: 7,
      decks: 1,
      cards: CARDS_PER_RESPONSE,
    });
    expect(info).toHaveBeenCalledWith(
      '[conversion-cancel] job cancelled, no further AI calls',
      { job: 7 }
    );
    expect(everyLoggedLine()).not.toContain(workspaceId);
  }, 20_000);
});

describe('a Claude job nobody cancels', () => {
  it('sends the halves of the truncated response and delivers their cards, counted for a paying account as before', async () => {
    const { jobs, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 40,
      locals: PAYING,
      cancel: false,
    });
    await vi.waitFor(() => expect(jobs.rows.size).toBe(0), { timeout: 15_000 });

    const cardsOfTheHalves = 2 * CARDS_PER_RESPONSE;
    expect(sdk.started).toBe(3);
    expect(cardsInStoredDecks()).toBe(cardsOfTheHalves);
    expect(users.cardsUsed()).toBe(40 + cardsOfTheHalves);
    expect(info).not.toHaveBeenCalledWith(KEPT_LOG, expect.anything());
  }, 20_000);
});

describe('Cancel on a restarted Claude job', () => {
  async function restartThenCancel(cardsUsed = MONTHLY_CARD_LIMIT) {
    const jobs = fakeJobsTable();
    jobs.seed('job-ws', 'failed');
    const users = usersWith(cardsUsed);
    const uploads = recordingUploads();
    const service = serviceWith(jobs, users, uploads);
    sdk.duringFirstCall = cancelFromMyDecks(jobs, service);
    const workspaceDir = path.join(workspaceBase, 'job-ws');
    fs.mkdirSync(workspaceDir, { recursive: true });
    for (let page = 0; page < 2; page++) {
      fs.writeFileSync(
        path.join(workspaceDir, `page-${page}.html`),
        notionPage(`gamma${page}`)
      );
    }
    const response = responseWith(FREE);
    await service.restartClaudeJob(
      { params: { jobId: 'job-ws' } } as unknown as express.Request,
      response.res
    );
    return { status: response.status(), users, uploads, jobs };
  }

  it('reads the next page with no Claude call and keeps the first page uncounted', async () => {
    const { status, users } = await restartThenCancel();
    expect(status).toBe(202);
    await cancelledJobSettled();

    expect(sdk.started).toBe(1);
    expect(cardsInStoredDecks()).toBe(CARDS_PER_RESPONSE);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('names the restarted job in its log lines by its job number, not its workspace id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await restartThenCancel();
    await cancelledJobSettled();

    expect(info).toHaveBeenCalledWith(KEPT_LOG, {
      job: 7,
      decks: 1,
      cards: CARDS_PER_RESPONSE,
    });
    expect(info).toHaveBeenCalledWith(
      '[conversion-cancel] job cancelled, no further AI calls',
      { job: 7 }
    );
    expect(everyLoggedLine()).not.toContain('job-ws');
  }, 20_000);

  describe('of a free account converting on an AI allowance, not credits', () => {
    beforeEach(() => {
      funding.ankifyComp = true;
    });

    it('stores no cards past the monthly limit', async () => {
      const { status, users, uploads, jobs } = await restartThenCancel();
      expect(status).toBe(202);
      await vi.waitFor(
        () =>
          expect(jobs.updateJobStatus).toHaveBeenCalledWith(
            'job-ws',
            String(OWNER),
            'failed',
            expect.anything()
          ),
        { timeout: 15_000 }
      );

      expect(storedBodies).toEqual([]);
      expect(uploads.update).not.toHaveBeenCalled();
      expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
    }, 20_000);

    it('counts the cards it keeps below the limit', async () => {
      const { users } = await restartThenCancel(0);
      await cancelledJobSettled();

      expect(cardsInStoredDecks()).toBe(CARDS_PER_RESPONSE);
      expect(users.cardsUsed()).toBe(CARDS_PER_RESPONSE);
    }, 20_000);
  });
});

describe('conversion settings a workspace cannot keep', () => {
  const SETTINGS_FILE = 'conversion-settings.json';

  function warnLines(line: string) {
    return vi
      .mocked(console.warn)
      .mock.calls.filter(([logged]) => logged === line);
  }

  it('logs a settings write that fails without the workspace id', async () => {
    const write = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith(SETTINGS_FILE)) {
        throw Object.assign(
          new Error(`EACCES: permission denied, open '${String(file)}'`),
          { code: 'EACCES', path: String(file) }
        );
      }
      return write(file, ...rest);
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { jobs } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 40,
      locals: PAYING,
      cancel: true,
    });
    await cancelledJobSettled();

    const workspaceId = jobs.create.mock.calls[0][0];
    expect(
      warnLines('[UploadService] failed to persist conversion settings')
    ).toHaveLength(1);
    expect(everyLoggedLine()).not.toContain(workspaceId);
  }, 20_000);

  it('logs a settings read that fails on restart without the workspace id', async () => {
    const workspaceId = '5e4d3c2b-1a09-4f8e-9d7c-6b5a4f3e2d1c';
    const jobs = fakeJobsTable();
    jobs.seed(workspaceId, 'failed');
    const service = serviceWith(
      jobs,
      usersWith(MONTHLY_CARD_LIMIT),
      recordingUploads()
    );
    sdk.duringFirstCall = cancelFromMyDecks(jobs, service);
    const workspaceDir = path.join(workspaceBase, workspaceId);
    fs.mkdirSync(path.join(workspaceDir, SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'page-0.html'),
      notionPage('gamma0')
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = responseWith(FREE);
    await service.restartClaudeJob(
      { params: { jobId: workspaceId } } as unknown as express.Request,
      response.res
    );
    expect(response.status()).toBe(202);
    await cancelledJobSettled();

    expect(
      warnLines('[UploadService] ignoring unreadable conversion settings')
    ).toHaveLength(1);
    expect(everyLoggedLine()).not.toContain(workspaceId);
  }, 20_000);
});
