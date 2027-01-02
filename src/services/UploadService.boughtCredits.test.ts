import { vi, type Mock } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import { zipSync } from 'fflate';

const storedKeys = vi.hoisted(() => [] as string[]);
const storedBodies = vi.hoisted(() => [] as string[]);
const deletedKeys = vi.hoisted(() => [] as string[]);
const storageFailure = vi.hoisted(() => ({ onPut: null as number | null }));
const builtCardCounts = vi.hoisted(() => [] as number[]);

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class RecordingS3Client {
    async send(command: { input?: { Key?: string; Body?: unknown } }) {
      if (command instanceof actual.PutObjectCommand) {
        if (storageFailure.onPut === storedKeys.length + 1) {
          throw new Error('storage refused the object');
        }
        storedKeys.push(command.input?.Key ?? '');
        storedBodies.push(String(command.input?.Body ?? ''));
      }
      if (command instanceof actual.DeleteObjectCommand) {
        deletedKeys.push(command.input?.Key ?? '');
      }
      return {};
    }
  }
  return { ...actual, S3Client: RecordingS3Client };
});

vi.mock('../lib/conversionPool', async (importActual) => {
  const actual = await importActual<typeof import('../lib/conversionPool')>();
  const worker = await import('../usecases/uploads/worker');
  return {
    ...actual,
    runUploadGeneration: worker.runUploadGenerationInWorker,
  };
});

vi.mock('../lib/anki/CardGenerator', async () => {
  const { PythonZeroCardsError } =
    await import('../lib/anki/PythonZeroCardsError');
  return {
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
        const cards = deckInfo.reduce(
          (sum, deck) => sum + deck.cards.length,
          0
        );
        if (cards === 0) throw new PythonZeroCardsError('no cards to write');
        builtCardCounts.push(cards);
        const deckName = (deckInfo[0]?.name ?? 'deck').replace(/[^\w-]/g, '_');
        const apkgPath = path.join(this.currentDirectory, `${deckName}.apkg`);
        fs.writeFileSync(apkgPath, `cards:${cards}`);
        return fs.realpathSync(apkgPath);
      }
    },
  };
});

const CLAUDE_CARDS_PER_FILE = vi.hoisted(() => 20);
const giftCalls = vi.hoisted(() => ({
  allowed: null as number | null,
  made: 0,
}));
const claudeCardsFor = vi.hoisted(() => (html: string) => {
  if (html.includes('HUGE-DECK')) return 150;
  if (html.includes('BIG-DECK')) return 100;
  return 20;
});

vi.mock('../lib/claude/ClaudeService', async (importActual) => {
  const actual =
    await importActual<typeof import('../lib/claude/ClaudeService')>();
  const guard = await import('../lib/claude/aiSpendGuard');
  const usage = await import('../lib/claude/recordClaudeUsage');
  const deckOf = (topic: string, cards: number) => ({
    name: topic,
    image: '',
    style: null,
    id: topic.length * 1000 + 7,
    settings: { template: 'specialstyle' },
    cards: Array.from({ length: cards }, (_, i) => ({
      name: `${topic} question ${i}`,
      back: `${topic} answer ${i}`,
      tags: [],
      cloze: false,
      number: i,
      enableInput: false,
      answer: '',
      media: [],
    })),
  });
  return {
    ...actual,
    generateDeckInfo: vi.fn(async (html: string, ...rest: unknown[]) => {
      if (html.includes('CREDITS-RAN-OUT')) {
        throw new guard.AiCreditsExhaustedError();
      }
      if (html.includes('PART-THEN-OUT')) {
        throw new actual.AiCreditsTrippedWithSalvage([deckOf('partial', 5)]);
      }
      if (html.includes('RECORDS-USAGE')) {
        const options = (rest[6] ?? {}) as {
          userId?: number | null;
          aiGift?: 'only' | 'fallback' | null;
          boughtCredits?: boolean;
        };
        await guard.withAiBudget(
          {
            userId: options.userId,
            aiGift: options.aiGift,
            boughtCredits: options.boughtCredits,
          },
          async () =>
            usage.recordClaudeUsage({
              surface: 'conversion',
              model: 'claude-sonnet-4-5',
              usage: { input_tokens: 10_000, output_tokens: 5_000 },
              userId: options.userId,
            })
        );
      }
      if (giftCalls.allowed != null && giftCalls.made >= giftCalls.allowed) {
        throw new guard.AiCreditsExhaustedError();
      }
      giftCalls.made += 1;
      const topic = /<title>(.*?)<\/title>/.exec(html)?.[1] ?? 'notes';
      return [
        {
          name: topic,
          image: '',
          style: null,
          id: topic.length * 1000 + 7,
          settings: { template: 'specialstyle' },
          cards: Array.from({ length: claudeCardsFor(html) }, (_, i) => ({
            name: `${topic} question ${i}`,
            back: `${topic} answer ${i}`,
            tags: [],
            cloze: false,
            number: i,
            enableInput: false,
            answer: '',
            media: [],
          })),
        },
      ];
    }),
  };
});

const budgetGiftReaders = vi.hoisted(() => ({
  current: null as null | (() => unknown),
}));

const creditReaders = vi.hoisted(() => ({
  current: null as null | (() => unknown),
}));

vi.mock('../data_layer/createAiCreditReaders', async (importActual) => {
  const actual =
    await importActual<typeof import('../data_layer/createAiCreditReaders')>();
  return {
    ...actual,
    createAiCreditReaders: () => {
      if (creditReaders.current == null) {
        throw new Error('no credit readers for the budget read in this test');
      }
      return creditReaders.current();
    },
  };
});

vi.mock('../lib/claude/aiSpendGuard', async (importActual) => {
  const actual =
    await importActual<typeof import('../lib/claude/aiSpendGuard')>();
  return {
    ...actual,
    takeCreditPaidStop: vi.fn(actual.takeCreditPaidStop),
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
    createAiGiftReaders: () => {
      if (budgetGiftReaders.current == null) {
        return {
          isEnabled: async () => false,
          findGrant: async () => null,
          giftCostSince: async () => 0,
        };
      }
      return budgetGiftReaders.current();
    },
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
import type { UploadedFile } from '../lib/storage/types';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type Uploads from '../data_layer/public/Uploads';
import type { IFeatureFlagsRepository } from '../data_layer/FeatureFlagsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';
import { resolveSignedInWallArm } from '../lib/upload/signedInWallArm';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import {
  resetCreditMarkers,
  takeCreditMarker,
} from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';
import type { AiGiftGrant } from '../lib/claude/aiCredits/gift/giftBalance';
import type { UploadGiftModeDeps } from '../lib/claude/aiCredits/gift/uploadGiftMode';
import type { AiCreditBalanceReaders } from '../lib/claude/aiCredits/balance';
import type { PlanInputs } from '../lib/claude/aiCredits/allowance';
import {
  ANONYMOUS_CARD_CAP,
  MONTHLY_CARD_LIMIT,
} from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  readAiBudgetStatus,
  resetAiSpendClaims,
  takeCreditPaidStop,
} from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';
import { jobFailureReasonFromError } from '../usecases/jobs/jobFailureReason';
import { generateDeckInfo } from '../lib/claude/ClaudeService';

const OWNER = 42;
const NOW = new Date('2026-11-29T12:00:00.000Z');

const activeGrant: AiGiftGrant = {
  id: 3,
  userId: OWNER,
  credits: 100,
  claimedAt: new Date('2026-11-25T10:00:00.000Z'),
  expiresAt: new Date('2026-12-02T10:00:00.000Z'),
  firstUsedAt: new Date('2026-11-25T10:05:00.000Z'),
};

const SPENT_GIFT_USD = 100;

const NO_PLAN: PlanInputs = {
  passes: [],
  subscriptions: [],
  patreon: false,
  ankifyAccess: false,
};

const PACK_WINDOW = {
  windowStart: new Date('2026-11-20T00:00:00.000Z'),
  windowEnd: new Date('2027-02-18T00:00:00.000Z'),
};

// A 250-credit pack bought on the web or in the app: the balance reads the
// same unexpired ai_credit_grants rows either way.
function unspentGrant(credits: number) {
  return credits > 0
    ? [{ id: 1, expiresAt: new Date('2099-01-01'), creditsLeft: credits }]
    : [];
}

function packReaders(
  options: {
    grantCredits?: number;
    spendUsd?: number;
    plan?: PlanInputs;
    window?: typeof PACK_WINDOW | null;
    failing?: boolean;
    purchasedCredits?: number;
  } = {}
): () => AiCreditBalanceReaders {
  return () => ({
    getPlanInputs: async () => {
      if (options.failing === true) throw new Error('balance unreadable');
      return options.plan ?? NO_PLAN;
    },
    sumActiveCredits: async () => options.grantCredits ?? 250,
    sumActivePurchasedCredits: async () =>
      options.purchasedCredits ?? options.grantCredits ?? 250,
    activeGrantsLeft: async () => unspentGrant(options.grantCredits ?? 250),
    activePurchasedGrantsLeft: async () =>
      unspentGrant(options.purchasedCredits ?? options.grantCredits ?? 250),
    activeGrantWindow: async () =>
      options.window === undefined ? PACK_WINDOW : options.window,
    userCostSince: async () => (options.spendUsd ?? 0) + chargedUsd(),
    userCostSplitSince: async () => ({
      costUsd: (options.spendUsd ?? 0) + chargedUsd(),
      boughtCredits: 0,
    }),
  });
}

const NO_PACK = packReaders({ grantCredits: 0, window: null });

// What the charged-spend query sums from the usage events this test recorded:
// rows not marked unbillable and not stamped with a gift.
function chargedUsd(): number {
  return recordedEvents
    .filter((event) => event.name === 'ai_usage_recorded')
    .map((event) => event.props)
    .filter((props) => props.billable !== false && props.gift_id == null)
    .reduce((sum, props) => sum + Number(props.cost_usd), 0);
}

function giftReaders(
  options: {
    enabled?: boolean;
    grant?: AiGiftGrant | null;
    spendUsd?: number;
  } = {}
): () => UploadGiftModeDeps {
  return () => ({
    isEnabled: async () => options.enabled ?? true,
    findGrant: async () =>
      options.grant === undefined ? activeGrant : options.grant,
    giftCostSince: async () => options.spendUsd ?? 0,
    now: () => NOW,
    planSpent: async () => true,
    startGrant: async () => null,
  });
}

function noFlagsSet(): IFeatureFlagsRepository {
  return {
    getAll: () => Promise.resolve([]),
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(null),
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

function settlingJobs() {
  let settle!: (outcome: string) => void;
  const settled = new Promise<string>((resolve) => {
    settle = resolve;
  });
  const jobs = {
    create: vi.fn().mockResolvedValue({ id: 31 }),
    updateJobStatus: vi.fn(
      async (_id: string, _owner: string, status: string, reason?: string) => {
        if (status === 'failed') settle(`failed: ${reason ?? ''}`);
      }
    ),
    findJobById: vi
      .fn()
      .mockResolvedValue({ id: 7, object_id: 'job-ws', type: 'claude' }),
    restartJob: vi.fn().mockResolvedValue({ id: 7 }),
    deleteJob: vi.fn(async () => settle('delivered')),
  };
  return { jobs, settled };
}

function usersWith(cardsUsed: number, disposableEmail = false) {
  const month = { used: cardsUsed };
  return {
    getCardOptions: vi.fn().mockResolvedValue(null),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn(async () => ({
      cards_used: month.used,
      month_started_at: new Date('2026-11-01T00:00:00Z'),
      disposable_email: disposableEmail,
    })),
    incrementCardUsage: vi.fn(async (_owner: unknown, cards: number) => {
      month.used += Math.max(0, cards);
      return 1;
    }),
    addCardUsageWithinLimit(
      this: { incrementCardUsage: (owner: never, count: number) => unknown },
      owner: never,
      count: number
    ) {
      return Promise.resolve(this.incrementCardUsage(owner, count)).then(
        () => true
      );
    },
    cardsUsed: () => month.used,
  };
}

function responseWith(locals: Record<string, unknown>) {
  let status = 0;
  let body: unknown = null;
  let redirectedTo: string | null = null;
  const headers: Record<string, string> = {};
  const res = {
    locals: { ...locals, requestId: 'bought-credits' },
    headersSent: false,
    status: vi.fn((code: number) => {
      status = code;
      return res;
    }),
    json: vi.fn((payload: unknown) => {
      body = payload;
      return res;
    }),
    redirect: vi.fn((to: string) => {
      redirectedTo = to;
      return res;
    }),
    set: vi.fn((name: string, value: string) => {
      headers[name] = value;
      return res;
    }),
    send: vi.fn(() => res),
    contentType: vi.fn(() => res),
    attachment: vi.fn(() => res),
  };
  return {
    res: res as unknown as express.Response,
    status: () => status,
    body: () => body,
    redirectedTo: () => redirectedTo,
    headers,
  };
}

function notionPage(
  topic: string,
  marker = '',
  toggleCount = CLAUDE_CARDS_PER_FILE
): Buffer {
  const toggles = Array.from(
    { length: toggleCount },
    (_, i) =>
      `<ul class="toggle"><li><details open=""><summary>${topic} front ${i}</summary><p>${topic} back ${i}</p></details></li></ul>`
  ).join('');
  return Buffer.from(
    `<html><head><title>${topic}</title></head><body><article class="page sans"><header><h1 class="page-title">${topic}</h1></header><div class="page-body">${marker}${toggles}</div></article></body></html>`
  );
}

function htmlFile(
  topic: string,
  marker = '',
  toggleCount = CLAUDE_CARDS_PER_FILE
) {
  const buffer = notionPage(topic, marker, toggleCount);
  return {
    originalname: `${topic}.html`,
    mimetype: 'text/html',
    buffer,
    size: buffer.length,
  };
}

function csvFile(cards: number) {
  const buffer = Buffer.from(
    Array.from(
      { length: cards },
      (_, i) => `csv front ${i},csv back ${i}`
    ).join('\n')
  );
  return {
    originalname: 'extra.csv',
    mimetype: 'text/csv',
    buffer,
    size: buffer.length,
  };
}

function ankiAppXmlFile(cards: number, deckName = 'Bulk') {
  const body = Array.from(
    { length: cards },
    (_, i) =>
      `<card><field name="Front">bulk front ${i}</field><field name="Back">bulk back ${i}</field></card>`
  ).join('');
  const buffer = Buffer.from(
    `<deck name="${deckName}"><fields><text name="Front" sides="10"></text><text name="Back" sides="01"></text></fields><cards>${body}</cards></deck>`
  );
  return {
    originalname: 'bulk.xml',
    mimetype: 'application/xml',
    buffer,
    size: buffer.length,
  };
}

function zipFile(name: string, entries: Record<string, Buffer>) {
  const buffer = Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(entries).map(([entry, bytes]) => [
          entry,
          new Uint8Array(bytes),
        ])
      )
    )
  );
  return {
    originalname: name,
    mimetype: 'application/zip',
    buffer,
    size: buffer.length,
  };
}

function manyClaudeFiles(count: number, topic: (i: number) => string) {
  return Array.from({ length: count }, (_, i) => ({
    ...htmlFile(topic(i)),
    originalname: `notes-${i}.html`,
  }));
}

const TWO_CLAUDE_FILES = [htmlFile('alpha'), htmlFile('beta')];
const TWO_CLAUDE_CARDS = 2 * CLAUDE_CARDS_PER_FILE;
const CARDS_USED_LEAVING_25 = MONTHLY_CARD_LIMIT - 25;

const FREE = { owner: OWNER };
const PAYING = { owner: OWNER, subscriber: true };
const PASS_HOLDER = {
  owner: OWNER,
  subscriber: true,
  passKind: 'week',
  passExpiresAt: '2026-12-03T00:00:00.000Z',
};
const MCP_FREE = { owner: OWNER, mcp_auth: true };

const claudeOn = { 'claude-ai-flashcards': 'true' };

const ENV: Record<string, string | undefined> = {
  SKIP_CREATE_DECK: undefined,
  SPACES_ENDPOINT: 'https://gift-storage.invalid',
  SPACES_DEFAULT_BUCKET_NAME: 'gift-bucket',
};
const originalEnv = Object.fromEntries(
  Object.keys(ENV).map((key) => [key, process.env[key]])
);

function applyEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

const cardLimitWall = expect.stringMatching(/^\/limit\?kind=card_count&/);

function apkgsInWorkspaces(): string[] {
  return fs
    .readdirSync(workspaceBase, { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('.apkg'))
    .map((entry) => path.basename(entry))
    .sort((a, b) => a.localeCompare(b));
}

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
let workspaceBase: string;

beforeAll(() => applyEnv(ENV));

afterAll(() => applyEnv(originalEnv));

beforeEach(() => {
  resetCreditMarkers();
  resetAiSpendClaims();
  resetInflightReservations();
  creditReaders.current = packReaders();
  vi.mocked(generateDeckInfo).mockClear();
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'bought-credits-'));
  process.env.WORKSPACE_BASE = workspaceBase;
  __setFeatureFlagDependencies({ repository: noFlagsSet() });
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
  storedKeys.length = 0;
  storedBodies.length = 0;
  deletedKeys.length = 0;
  storageFailure.onPut = null;
  recordedEvents.length = 0;
  giftCalls.allowed = null;
  giftCalls.made = 0;
  creditReaders.current = null;
  budgetGiftReaders.current = null;
  process.env.WORKSPACE_BASE = originalWorkspaceBase;
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

async function upload(options: {
  files: ReturnType<typeof htmlFile>[];
  cardsUsed: number;
  locals: Record<string, unknown>;
  readers?: () => UploadGiftModeDeps;
  body?: Record<string, string>;
  credits?: () => AiCreditBalanceReaders;
  uploads?: IUploadRepository;
  users?: ReturnType<typeof usersWith>;
}) {
  if (options.credits != null) creditReaders.current = options.credits;
  const users = options.users ?? usersWith(options.cardsUsed);
  const { jobs, settled } = settlingJobs();
  const uploads = options.uploads ?? recordingUploads();
  const service = new UploadService(
    uploads,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps(),
    undefined,
    options.readers ?? giftReaders({ grant: null })
  );
  const req = {
    files: options.files,
    body: { ...(options.body ?? claudeOn) },
    headers: {},
    cookies: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
  const response = responseWith(options.locals);
  await service.handleUpload(req, response.res);
  return { ...response, jobs, settled, users, uploads };
}

function cardsInStoredDecks(): number {
  return storedBodies.reduce(
    (sum, body) => sum + Number(body.replace('cards:', '')),
    0
  );
}

function sortedStoredBodies(): string[] {
  return [...storedBodies].sort((a, b) => a.localeCompare(b));
}

function lastGenerateOptions(): Record<string, unknown> {
  const calls = vi.mocked(generateDeckInfo).mock.calls;
  return (calls[calls.length - 1]?.[7] ?? {}) as Record<string, unknown>;
}

describe('a non-paying account with bought credits and Claude on', () => {
  it.each([
    ['no cards used this month', 0],
    ['100 of 100 cards used', MONTHLY_CARD_LIMIT],
    ['more than 100 cards used', MONTHLY_CARD_LIMIT + 30],
  ])(
    'gets Claude cards with %s, stored whole and none counted',
    async (_month, cardsUsed) => {
      const { status, settled, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed,
        locals: FREE,
      });

      expect(status()).toBe(202);
      expect(await settled).toBe('delivered');
      expect(generateDeckInfo).toHaveBeenCalledTimes(2);
      expect(lastGenerateOptions()).toMatchObject({
        isPaying: false,
        userId: OWNER,
        boughtCredits: true,
      });
      expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
      expect(users.cardsUsed()).toBe(cardsUsed);
    },
    20_000
  );

  it.each([
    ['a Dropbox import', FREE, { ...claudeOn, source: 'dropbox' }],
    ['a Google Drive import', FREE, { ...claudeOn, source: 'google_drive' }],
    ['the app', FREE, { ...claudeOn, source: 'app' }],
    ['an MCP client', MCP_FREE, claudeOn],
  ])(
    'pays for Claude cards from %s that asks for Claude, at the monthly limit',
    async (_entry, locals, body) => {
      const { status, settled, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed: MONTHLY_CARD_LIMIT,
        locals,
        body,
      });

      expect(status()).toBe(202);
      expect(await settled).toBe('delivered');
      expect(lastGenerateOptions()).toMatchObject({ boughtCredits: true });
      expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
    },
    20_000
  );

  it('pays for the Claude cards of an uploaded Notion export zip at the monthly limit', async () => {
    const { status, settled, users } = await upload({
      files: [
        zipFile('export.zip', {
          'alpha.html': notionPage('alpha'),
          'beta.html': notionPage('beta'),
        }),
      ],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
    expect(lastGenerateOptions()).toMatchObject({ boughtCredits: true });
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('records the Claude call as billable bought-credit spend, which lowers the balance read afterwards', async () => {
    const before = await readAiBudgetStatus({
      userId: OWNER,
      boughtCredits: true,
    });

    const { settled } = await upload({
      files: [htmlFile('alpha', 'RECORDS-USAGE')],
      cardsUsed: 0,
      locals: FREE,
    });
    expect(await settled).toBe('delivered');

    const usageEvents = recordedEvents.filter(
      (event) => event.name === 'ai_usage_recorded'
    );
    expect(usageEvents).toHaveLength(1);
    expect(usageEvents[0].props).toMatchObject({
      paid_with: 'bought_credits',
    });
    expect(usageEvents[0].props).not.toHaveProperty('billable');
    expect(usageEvents[0].props).not.toHaveProperty('gift_id');
    const after = await readAiBudgetStatus({
      userId: OWNER,
      boughtCredits: true,
    });
    expect(before.balance?.rawCredits).toBe(250);
    expect(after.balance?.rawCredits).toBeCloseTo(
      250 - Number(usageEvents[0].props.cost_usd) / 0.01,
      6
    );
  }, 20_000);

  it('tells My decks the deck covers only part of a file when the credits ran out part-way', async () => {
    const uploads = recordingUploads();
    const { settled } = await upload({
      files: [htmlFile('alpha', 'PART-THEN-OUT')],
      cardsUsed: 0,
      locals: FREE,
      uploads,
    });

    expect(await settled).toBe('delivered');
    expect(uploads.update).toHaveBeenCalledWith(
      OWNER,
      expect.any(String),
      expect.any(String),
      expect.any(Number),
      null,
      {
        skippedAiFiles: [{ name: 'alpha.html', reason: 'credits_ran_out' }],
      }
    );
  }, 20_000);

  it('clears any credit-paid stop when the conversion job ends, so the next job is not told it stopped', async () => {
    vi.mocked(takeCreditPaidStop).mockClear();

    const { settled } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(vi.mocked(takeCreditPaidStop)).toHaveBeenCalledWith(OWNER);
  }, 20_000);

  it('logs the Claude cards bought credits paid for that the month did not count', async () => {
    const info = vi.spyOn(console, 'info');

    const { settled } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });
    await settled;

    expect(info).toHaveBeenCalledWith(
      '[ai-credits] cards made with bought credits left out of the monthly count',
      {
        job: 31,
        claudeCards: TWO_CLAUDE_CARDS,
        giftFirst: false,
      }
    );
    info.mockRestore();
  }, 20_000);

  it('keeps and counts an ordinary file beside the Claude file when it fits what is left of the month', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(25)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(CLAUDE_CARDS_PER_FILE + 25);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('leaves out an ordinary file that passes what is left of the month, delivering the Claude cards', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(26)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25);
    expect(apkgsInWorkspaces()).toEqual(['alpha.apkg']);
  }, 20_000);

  it('keeps an ordinary file within the per-deck cap of a throwaway-email account beside the Claude cards', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(ANONYMOUS_CARD_CAP)],
      cardsUsed: 30,
      locals: FREE,
      users: usersWith(30, true),
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(
      CLAUDE_CARDS_PER_FILE + ANONYMOUS_CARD_CAP
    );
    expect(users.cardsUsed()).toBe(30 + ANONYMOUS_CARD_CAP);
  }, 20_000);

  it('leaves out an ordinary file over the per-deck cap of a throwaway-email account, delivering the Claude cards', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(ANONYMOUS_CARD_CAP + 1)],
      cardsUsed: 30,
      locals: FREE,
      users: usersWith(30, true),
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(30);
    expect(apkgsInWorkspaces()).toEqual(['alpha.apkg']);
  }, 20_000);

  it('builds a file after the credits ran out mid-job with the parser and counts only it, as a gift job does', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), htmlFile('beta', 'CREDITS-RAN-OUT')],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
    expect(users.cardsUsed()).toBe(
      CARDS_USED_LEAVING_25 + CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it('builds without Claude and carries the busy notice while another conversion of the account runs on its credits', async () => {
    const first = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: 0,
      locals: FREE,
    });
    const second = await upload({
      files: [htmlFile('gamma')],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(first.status()).toBe(202);
    expect(second.status()).toBe(200);
    expect(second.headers['X-Warning-Code']).toBe('ai-credits-busy');
    expect(await first.settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
  }, 20_000);
});

describe('bought credits that cannot pay fall back as a free upload', () => {
  it.each([
    ['fewer credits left than one hold', packReaders({ spendUsd: 2.01 })],
    ['an expired pack', NO_PACK],
    ['a balance that cannot be read', packReaders({ failing: true })],
    ['a grant that is not a purchase', packReaders({ purchasedCredits: 0 })],
    [
      'an Ankify comp with a pack and no subscription',
      packReaders({ plan: { ...NO_PLAN, ankifyAccess: true } }),
    ],
  ])(
    'sends %s to the limit wall with no Claude call',
    async (_case, credits) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { redirectedTo, jobs, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed: MONTHLY_CARD_LIMIT - 5,
        locals: FREE,
        credits,
      });

      expect(jobs.create).not.toHaveBeenCalled();
      expect(generateDeckInfo).not.toHaveBeenCalled();
      expect(redirectedTo()).toEqual(cardLimitWall);
      expect(users.incrementCardUsage).not.toHaveBeenCalled();
    },
    20_000
  );

  it.each([
    [true, '&deck_cap=21'],
    [false, ''],
  ])(
    'gives an account on an Ankify comp with no plan, throwaway address %s, the free terms for a 30-card deck',
    async (disposableEmail, capQuery) => {
      const { redirectedTo, users } = await upload({
        files: [ankiAppXmlFile(ANONYMOUS_CARD_CAP + 9)],
        cardsUsed: disposableEmail ? 0 : MONTHLY_CARD_LIMIT - 5,
        locals: FREE,
        body: { 'claude-ai-flashcards': 'false' },
        credits: packReaders({ plan: { ...NO_PLAN, ankifyAccess: true } }),
        users: usersWith(
          disposableEmail ? 0 : MONTHLY_CARD_LIMIT - 5,
          disposableEmail
        ),
      });

      expect(redirectedTo()).toMatch(
        new RegExp(`^/limit\\?kind=card_count&.*reset_on=[^&]+${capQuery}$`)
      );
      expect(users.incrementCardUsage).not.toHaveBeenCalled();
    },
    20_000
  );

  it('builds and counts the parser deck under the limit when the pack is spent', async () => {
    const { status, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: FREE,
      credits: packReaders({ spendUsd: 2.5 }),
    });

    expect(status()).toBe(200);
    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it('leaves an upload with Claude off on the parser whatever the pack', async () => {
    const { redirectedTo } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
      locals: FREE,
      body: { 'claude-ai-flashcards': 'false' },
    });

    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(redirectedTo()).toEqual(cardLimitWall);
  }, 20_000);
});

describe('bought credits in the wall arm of the signed-in wall split', () => {
  function exposures() {
    return recordedEvents
      .filter((event) => event.name === 'signed_in_wall_split_exposed')
      .map((event) => event.props);
  }

  beforeEach(() => {
    expect(resolveSignedInWallArm(OWNER, true)).toBe('wall');
    __setFeatureFlagDependencies({
      repository: {
        ...noFlagsSet(),
        get: (key: string) =>
          Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG ? true : null),
      },
    });
  });

  it('delivers a single Claude file whole when the credits pay for it', async () => {
    const { status, settled, users } = await upload({
      files: [htmlFile('alpha', 'HUGE-DECK')],
      cardsUsed: MONTHLY_CARD_LIMIT - 10,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual(['cards:150']);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT - 10);
    expect(exposures()).toEqual([]);
  }, 20_000);

  function eventsWithAnArm() {
    return recordedEvents.filter((event) => 'wall_split_arm' in event.props);
  }

  it.each([
    ['Claude off', { 'claude-ai-flashcards': 'false' }, packReaders()],
    ['a spent pack', claudeOn, packReaders({ spendUsd: 2.5 })],
    [
      'an Auto Sync comp with no subscription',
      claudeOn,
      packReaders({ plan: { ...NO_PLAN, ankifyAccess: true } }),
    ],
  ])(
    'keeps the cards that fit for a pack holder with %s, outside the test',
    async (_case, body, credits) => {
      const { status, headers, redirectedTo, users } = await upload({
        files: [htmlFile('alpha')],
        cardsUsed: MONTHLY_CARD_LIMIT - 5,
        locals: FREE,
        body,
        credits,
      });

      expect(generateDeckInfo).not.toHaveBeenCalled();
      expect(redirectedTo()).toBeNull();
      expect(status()).toBe(200);
      expect(headers['X-Cards-Held-Back']).toBe(
        String(CLAUDE_CARDS_PER_FILE - 5)
      );
      expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 5);
      expect(exposures()).toEqual([]);
      expect(eventsWithAnArm()).toEqual([]);
    },
    20_000
  );

  it('gives a pack holder whose credits are busy the busy notice and the cards that fit, not the wall', async () => {
    const otherConversion = takeCreditMarker(OWNER);
    expect(otherConversion).not.toBeNull();

    const { status, headers, redirectedTo } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
      locals: FREE,
    });

    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(redirectedTo()).toBeNull();
    expect(status()).toBe(200);
    expect(headers['X-Warning-Code']).toBe('ai-credits-busy');
    expect(headers['X-Cards-Held-Back']).toBe(
      String(CLAUDE_CARDS_PER_FILE - 5)
    );
    expect(exposures()).toEqual([]);
  }, 20_000);

  it('still splits a free account with no pack', async () => {
    const { redirectedTo, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
      locals: FREE,
      body: { 'claude-ai-flashcards': 'false' },
      credits: NO_PACK,
    });

    expect(redirectedTo()).toEqual(cardLimitWall);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
    expect(exposures()).toEqual([
      expect.objectContaining({
        wall_split_arm: 'wall',
        outcome: 'wall',
        source: 'upload',
      }),
    ]);
  }, 20_000);
});

describe('a pack beside the free AI credits gift', () => {
  it('converts with the gift first and the pack behind it, counting none of the Claude cards', async () => {
    budgetGiftReaders.current = giftReaders();
    const { status, settled, users } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
      readers: giftReaders(),
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(lastGenerateOptions()).toMatchObject({
      aiGift: 'only',
      boughtCredits: true,
    });
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('converts on the pack alone once the gift is used up', async () => {
    const spent = giftReaders({ spendUsd: SPENT_GIFT_USD });
    budgetGiftReaders.current = spent;
    const { settled, headers } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
      readers: spent,
    });

    expect(await settled).toBe('delivered');
    expect(headers['X-Warning-Code']).toBeUndefined();
    expect(lastGenerateOptions()).toMatchObject({
      aiGift: null,
      boughtCredits: true,
    });
  }, 20_000);
});

describe('a paying account with a pack', () => {
  it.each([
    ['a subscriber', PAYING],
    ['a pass holder', PASS_HOLDER],
  ])(
    'converts %s on its plan and counts every card, as before',
    async (_label, locals) => {
      const { settled, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed: MONTHLY_CARD_LIMIT,
        locals,
      });

      expect(await settled).toBe('delivered');
      expect(lastGenerateOptions()).not.toHaveProperty('boughtCredits', true);
      expect(users.incrementCardUsage).toHaveBeenCalledWith(
        OWNER,
        TWO_CLAUDE_CARDS
      );
    },
    20_000
  );
});

describe('a restarted Claude job of a non-paying account with bought credits', () => {
  async function restart(
    cardsUsed: number,
    credits: () => AiCreditBalanceReaders = packReaders(),
    marker = '',
    uploads: IUploadRepository = recordingUploads()
  ) {
    creditReaders.current = credits;
    const users = usersWith(cardsUsed);
    const { jobs, settled } = settlingJobs();
    const service = new UploadService(
      uploads,
      jobs as unknown as JobRepository,
      users as unknown as UsersRepository,
      ...fakeUploadServiceDeps(),
      undefined,
      giftReaders({ grant: null })
    );
    const workspaceDir = path.join(workspaceBase, 'job-ws');
    fs.mkdirSync(workspaceDir, { recursive: true });
    for (let page = 0; page < 2; page++) {
      fs.writeFileSync(
        path.join(workspaceDir, `page-${page}.html`),
        notionPage(`gamma${page}`, marker)
      );
    }
    const response = responseWith(FREE);
    await service.restartClaudeJob(
      { params: { jobId: 'job-ws' } } as unknown as express.Request,
      response.res
    );
    return { status: response.status(), body: response.body(), users, settled };
  }

  it('tells My decks a restart that stopped at the wait ceiling took too long', async () => {
    vi.mocked(takeCreditPaidStop).mockReturnValueOnce('took_too_long');
    const uploads = recordingUploads();
    const { settled } = await restart(
      0,
      packReaders(),
      'PART-THEN-OUT',
      uploads
    );

    expect(await settled).toBe('delivered');
    expect(uploads.update).toHaveBeenCalledWith(
      OWNER,
      expect.any(String),
      expect.any(String),
      expect.any(Number),
      null,
      {
        skippedAiFiles: [{ name: 'partial', reason: 'took_too_long' }],
      }
    );
  }, 20_000);

  it('clears the stop flag when a restart builds nothing, so the next restart is not told it took too long', async () => {
    vi.mocked(takeCreditPaidStop).mockClear();
    const { settled } = await restart(0, packReaders(), 'CREDITS-RAN-OUT');

    expect(await settled).toMatch(/^failed:/);
    await vi.waitFor(() =>
      expect(vi.mocked(takeCreditPaidStop)).toHaveBeenCalledWith(OWNER)
    );
  }, 20_000);

  it('is delivered past the monthly limit on the pack, adding none of its cards', async () => {
    const { status, settled, users } = await restart(MONTHLY_CARD_LIMIT);

    expect(status).toBe(202);
    expect(await settled).toBe('delivered');
    expect(lastGenerateOptions()).toMatchObject({ boughtCredits: true });
    expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('is refused with the busy notice while another conversion of the account runs on its credits', async () => {
    const first = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: 0,
      locals: FREE,
    });
    const { status, body } = await restart(0);

    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'ai-credits-busy' });
    await first.settled;
  }, 20_000);

  it('refuses a restart past the limit with no usable pack, as before', async () => {
    const { settled, users } = await restart(MONTHLY_CARD_LIMIT - 5, NO_PACK);

    expect(await settled).toMatch(/^failed: \{"code":"monthly_limit"/);
    expect(lastGenerateOptions()).not.toHaveProperty('boughtCredits', true);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);
});

describe('a UTF-16 text file converted on credits', () => {
  const text = 'Straße 1\tstreet one\r\nWasser 2\twater two\r\n';
  const utf16 = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(text, 'utf16le'),
  ]);
  function utf16File(originalname: string) {
    return {
      originalname,
      mimetype: 'text/plain',
      buffer: utf16,
      size: utf16.length,
    };
  }

  function claudeReadTheText(): boolean {
    const inputs = vi
      .mocked(generateDeckInfo)
      .mock.calls.map(([html]) => String(html));
    return (
      inputs.some((html) => html.includes('Straße 1')) &&
      inputs.every((html) => !html.includes('\u0000'))
    );
  }

  it('reaches Claude as readable text on bought credits at the monthly limit', async () => {
    const { status, settled } = await upload({
      files: [utf16File('cells.txt')],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(lastGenerateOptions()).toMatchObject({ boughtCredits: true });
    expect(claudeReadTheText()).toBe(true);
  }, 20_000);

  it('reaches Claude as readable text again when the job restarts', async () => {
    const first = await upload({
      files: [utf16File('cells.md')],
      cardsUsed: 0,
      locals: FREE,
    });
    expect(await first.settled).toBe('delivered');
    const { jobId } = first.body() as { jobId: string };
    fs.renameSync(
      path.join(workspaceBase, jobId),
      path.join(workspaceBase, 'job-ws')
    );
    vi.mocked(generateDeckInfo).mockClear();

    const { jobs, settled } = settlingJobs();
    const service = new UploadService(
      recordingUploads(),
      jobs as unknown as JobRepository,
      usersWith(0) as unknown as UsersRepository,
      ...fakeUploadServiceDeps(),
      undefined,
      giftReaders({ grant: null })
    );
    const response = responseWith(FREE);
    await service.restartClaudeJob(
      { params: { jobId: 'job-ws' } } as unknown as express.Request,
      response.res
    );

    expect(response.status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(claudeReadTheText()).toBe(true);
  }, 20_000);
});
