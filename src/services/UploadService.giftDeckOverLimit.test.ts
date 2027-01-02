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
  return {
    ...actual,
    generateDeckInfo: vi.fn(async (html: string) => {
      if (html.includes('GIFT-RAN-OUT')) {
        throw new guard.AiCreditsExhaustedError();
      }
      if (html.includes('CLAUDE-DECLINES')) {
        throw new actual.ClaudeRefusalError();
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

vi.mock('../lib/claude/aiSpendGuard', async (importActual) => {
  const actual =
    await importActual<typeof import('../lib/claude/aiSpendGuard')>();
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

const budgetGiftReaders = vi.hoisted(() => ({
  current: null as null | (() => unknown),
}));

vi.mock('../data_layer/createAiGiftReaders', async (importActual) => {
  const actual =
    await importActual<typeof import('../data_layer/createAiGiftReaders')>();
  return {
    ...actual,
    createAiGiftReaders: () => {
      if (budgetGiftReaders.current == null) {
        throw new Error('no gift readers for the budget read in this test');
      }
      return budgetGiftReaders.current();
    },
  };
});

const purchasedCredits = vi.hoisted(() => ({ current: 0 }));

vi.mock('../data_layer/createAiCreditReaders', async (importActual) => {
  const actual =
    await importActual<typeof import('../data_layer/createAiCreditReaders')>();
  return {
    ...actual,
    createAiCreditReaders: () => ({
      sumActivePurchasedCredits: async () => purchasedCredits.current,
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
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';
import { resolveSignedInWallArm } from '../lib/upload/signedInWallArm';
import {
  resetCreditMarkers,
  takeCreditMarker,
} from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';
import { AI_GIFT_BUSY_WARNING_CODE } from '../lib/claude/aiCredits/uploadWarning';
import type { AiGiftGrant } from '../lib/claude/aiCredits/gift/giftBalance';
import type { UploadGiftModeDeps } from '../lib/claude/aiCredits/gift/uploadGiftMode';
import { MONTHLY_CARD_LIMIT } from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  AiCreditsExhaustedError,
  getAiBudgetStatus,
} from '../lib/claude/aiSpendGuard';
import { jobFailureReasonFromError } from '../usecases/jobs/jobFailureReason';
import { generateDeckInfo } from '../lib/claude/ClaudeService';
import { runUploadGenerationInWorker } from '../usecases/uploads/worker';
import Workspace from '../lib/parser/WorkSpace';
import CardOption from '../lib/parser/Settings/CardOption';

const OWNER = 42;
const NOW = new Date('2026-11-26T12:00:00.000Z');

const activeGrant: AiGiftGrant = {
  id: 3,
  userId: OWNER,
  credits: 100,
  claimedAt: new Date('2026-11-25T10:00:00.000Z'),
  expiresAt: new Date('2026-12-02T10:00:00.000Z'),
  firstUsedAt: new Date('2026-11-25T10:05:00.000Z'),
};

const expiredGrant: AiGiftGrant = {
  ...activeGrant,
  expiresAt: new Date('2026-11-26T10:00:00.000Z'),
};

const SPENT_GIFT_USD = 100;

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

function usersWith(cardsUsed: number) {
  const month = { used: cardsUsed };
  return {
    getCardOptions: vi.fn().mockResolvedValue(null),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn(async () => ({
      cards_used: month.used,
      month_started_at: new Date('2026-11-01T00:00:00Z'),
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
    locals: { ...locals, requestId: 'gift-over-limit' },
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
    headers,
    status: () => status,
    body: () => body,
    redirectedTo: () => redirectedTo,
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
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'gift-over-limit-'));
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
  purchasedCredits.current = 0;
  giftCalls.allowed = null;
  giftCalls.made = 0;
  process.env.WORKSPACE_BASE = originalWorkspaceBase;
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

async function upload(options: {
  files: ReturnType<typeof htmlFile>[];
  cardsUsed: number;
  locals: Record<string, unknown>;
  readers?: () => UploadGiftModeDeps;
  body?: Record<string, string>;
  uploads?: IUploadRepository;
  users?: ReturnType<typeof usersWith>;
}) {
  const users = options.users ?? usersWith(options.cardsUsed);
  const { jobs, settled } = settlingJobs();
  const uploads = options.uploads ?? recordingUploads();
  const service = new UploadService(
    uploads,
    jobs as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps(),
    undefined,
    options.readers ?? giftReaders()
  );
  const req = {
    files: options.files,
    body: options.body ?? claudeOn,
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

function wallSplitExposures() {
  return recordedEvents
    .filter((event) => event.name === 'signed_in_wall_split_exposed')
    .map((event) => event.props);
}

function eventsWithAnArm() {
  return recordedEvents.filter((event) => 'wall_split_arm' in event.props);
}

function wallSplitOn() {
  expect(resolveSignedInWallArm(OWNER, true)).toBe('wall');
  __setFeatureFlagDependencies({
    repository: {
      ...noFlagsSet(),
      get: (key: string) =>
        Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG ? true : null),
    },
  });
}

describe('a Claude deck the free AI credits gift paid for, whatever the month', () => {
  it.each([
    ['on the web', FREE, claudeOn],
    ['from an MCP client', MCP_FREE, claudeOn],
    ['from the app', FREE, { ...claudeOn, source: 'app' }],
    ['from a Dropbox import', FREE, { ...claudeOn, source: 'dropbox' }],
    [
      'from a Google Drive import',
      FREE,
      { ...claudeOn, source: 'google_drive' },
    ],
  ])(
    'is stored in My decks %s with 100 of 100 cards used, adding none of its cards to the month',
    async (_entry, locals, body) => {
      const { status, settled, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed: MONTHLY_CARD_LIMIT,
        locals,
        body,
      });

      expect(status()).toBe(202);
      expect(await settled).toBe('delivered');
      expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
      expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
    },
    20_000
  );

  it('reaches Claude as readable text for a UTF-16 text file with 100 of 100 cards used', async () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('Straße 1\tstreet one\r\nWasser 2\twater two\r\n', 'utf16le'),
    ]);
    vi.mocked(generateDeckInfo).mockClear();
    const { status, settled } = await upload({
      files: [
        {
          originalname: 'cells.txt',
          mimetype: 'text/plain',
          buffer: utf16,
          size: utf16.length,
        },
      ],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    const inputs = vi
      .mocked(generateDeckInfo)
      .mock.calls.map(([html]) => String(html));
    expect(inputs.some((html) => html.includes('Straße 1'))).toBe(true);
    expect(inputs.filter((html) => html.includes('\u0000'))).toEqual([]);
  }, 20_000);

  it('delivers a Claude deck of more than 100 cards whole with no cards left this month', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha', 'HUGE-DECK')],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual(['cards:150']);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('delivers a single-file Claude deck whole to an account in the wall arm of the signed-in wall split', async () => {
    wallSplitOn();

    const { status, settled, users } = await upload({
      files: [htmlFile('alpha', 'HUGE-DECK')],
      cardsUsed: MONTHLY_CARD_LIMIT - 10,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual(['cards:150']);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT - 10);
    expect(
      recordedEvents.filter(
        (event) => event.name === 'signed_in_wall_split_exposed'
      )
    ).toEqual([]);
  }, 20_000);

  it('logs the cards made with credits that the month did not count', async () => {
    const info = vi.spyOn(console, 'info');

    const { settled } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });
    await settled;

    expect(info).toHaveBeenCalledWith(
      '[ai-gift] cards made with gift credits left out of the monthly count',
      { job: 31, claudeCards: TWO_CLAUDE_CARDS }
    );
    info.mockRestore();
  }, 20_000);

  it('leaves a later ordinary upload the same cards left as before the gift job', async () => {
    const users = usersWith(CARDS_USED_LEAVING_25);
    const gift = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
      users,
    });
    expect(await gift.settled).toBe('delivered');

    const fits = await upload({
      files: [csvFile(25)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
      body: { 'claude-ai-flashcards': 'false' },
      users,
    });
    expect(fits.status()).toBe(200);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);

    const over = await upload({
      files: [csvFile(1)],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
      body: { 'claude-ai-flashcards': 'false' },
      users,
    });
    expect(over.redirectedTo()).toEqual(cardLimitWall);
  }, 30_000);

  it('counts only the parser file when the gift ran out after Claude made one file and the parser made the other within what is left', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), htmlFile('beta', 'GIFT-RAN-OUT')],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
    expect(users.cardsUsed()).toBe(
      CARDS_USED_LEAVING_25 + CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it.each([
    ['with 25 cards left', CARDS_USED_LEAVING_25],
    ['with 100 of 100 cards used', MONTHLY_CARD_LIMIT],
  ])(
    'leaves out a 5000-card file its own converter made beside a small Claude file %s, delivering the Claude cards and counting none',
    async (_month, cardsUsed) => {
      const { settled, users } = await upload({
        files: [htmlFile('alpha'), ankiAppXmlFile(5000)],
        cardsUsed,
        locals: FREE,
      });

      expect(await settled).toBe('delivered');
      expect(users.cardsUsed()).toBe(cardsUsed);
      expect(apkgsInWorkspaces()).toEqual(['alpha.apkg']);
      expect(storedBodies).toEqual([`cards:${CLAUDE_CARDS_PER_FILE}`]);
    },
    30_000
  );

  it('keeps and counts a file whose cards Claude did not make when they fill exactly what is left of the month', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(25)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(CLAUDE_CARDS_PER_FILE + 25);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('holds a parser-read CSV back to the cards left in the month, counting only those', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), csvFile(30)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(CLAUDE_CARDS_PER_FILE + 25);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('leaves out a parser-read CSV with 100 of 100 cards used instead of writing an empty deck, delivering the Claude cards alone', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), csvFile(30)],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual([`cards:${CLAUDE_CARDS_PER_FILE}`]);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('leaves out a file whose cards Claude did not make pass what is left by one, delivering the Claude cards', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(26)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25);
    expect(apkgsInWorkspaces()).toEqual(['alpha.apkg']);
  }, 20_000);

  it('keeps a later file that still fits after leaving out one that does not', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(30), csvFile(10)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25 + 10);
    expect(apkgsInWorkspaces()).not.toContain('Bulk.apkg');
  }, 20_000);

  it('is delivered under the limit without counting its Claude cards', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(CLAUDE_CARDS_PER_FILE);
    expect(users.cardsUsed()).toBe(0);
  }, 20_000);
});

describe('a first gift upload that makes its grant at the monthly limit', () => {
  const originalSecret = process.env.THE_HASHING_SECRET;

  beforeEach(() => {
    process.env.THE_HASHING_SECRET = 'gift-over-limit-secret';
  });

  afterEach(() => {
    process.env.THE_HASHING_SECRET = originalSecret;
  });

  function firstGrantReaders() {
    let held: AiGiftGrant | null = null;
    const startGrant = vi.fn(async () => {
      held = { ...activeGrant, firstUsedAt: null };
      return { grant: held, created: true };
    });
    const readers = (): UploadGiftModeDeps => ({
      isEnabled: async () => true,
      findGrant: async () => held,
      giftCostSince: async () => 0,
      now: () => NOW,
      planSpent: async () => true,
      startGrant,
    });
    return { readers, startGrant };
  }

  it.each([
    ['100 of 100', MONTHLY_CARD_LIMIT],
    ['more than 100', MONTHLY_CARD_LIMIT + 40],
  ])(
    'stores every Claude card with %s cards used, makes one grant and leaves the month unchanged',
    async (_month, cardsUsed) => {
      const { readers, startGrant } = firstGrantReaders();

      const { status, settled, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed,
        locals: FREE,
        readers,
        body: { ...claudeOn, 'ai-gift-switch': 'true' },
      });

      expect(status()).toBe(202);
      expect(await settled).toBe('delivered');
      expect(startGrant).toHaveBeenCalledTimes(1);
      expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
      expect(users.cardsUsed()).toBe(cardsUsed);
    },
    20_000
  );
});

describe('every Claude card of one gift-paid job', () => {
  it('delivers 21 Claude files totalling far more than 100 cards, a Claude call for each', async () => {
    vi.mocked(generateDeckInfo).mockClear();
    const { settled, users } = await upload({
      files: manyClaudeFiles(21, (i) => `topic${i}`),
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(21);
    expect(cardsInStoredDecks()).toBe(21 * CLAUDE_CARDS_PER_FILE);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 30_000);

  it('makes a Claude call for a file after a 100-card file and delivers both', async () => {
    vi.mocked(generateDeckInfo).mockClear();
    const { settled, users } = await upload({
      files: [
        zipFile('big.zip', { 'big.html': notionPage('big', 'BIG-DECK') }),
        htmlFile('beta'),
      ],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
    expect(cardsInStoredDecks()).toBe(100 + CLAUDE_CARDS_PER_FILE);
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25);
  }, 20_000);

  it('builds a file Claude never reads after a 100-card file with the parser, counting only its cards', async () => {
    const { settled, users } = await upload({
      files: [
        zipFile('big.zip', { 'big.html': notionPage('big', 'BIG-DECK') }),
        csvFile(10),
      ],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(cardsInStoredDecks()).toBe(100 + 10);
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25 + 10);
  }, 20_000);
});

describe('an uploaded Notion export zip the gift pays for', () => {
  const twoPageExport = () =>
    zipFile('export.zip', {
      'alpha.html': notionPage('alpha'),
      'beta.html': notionPage('beta'),
    });

  it('is delivered with no cards left, Claude making its cards and none counted', async () => {
    vi.mocked(generateDeckInfo).mockClear();

    const { status, settled, users } = await upload({
      files: [twoPageExport()],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
    expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('is delivered under the limit without counting its cards', async () => {
    const { settled, users } = await upload({
      files: [twoPageExport()],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(0);
  }, 20_000);

  it('leaves out a large non-Claude file beside it and delivers the Claude cards', async () => {
    const { settled, users } = await upload({
      files: [twoPageExport(), ankiAppXmlFile(5000)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25);
    expect(apkgsInWorkspaces()).not.toContain('Bulk.apkg');
  }, 30_000);
});

describe('a deck the gift did not pay for keeps the monthly card limit', () => {
  it.each([
    [
      'the gift is used up',
      giftReaders({ spendUsd: SPENT_GIFT_USD }),
      claudeOn,
    ],
    ['the gift expired', giftReaders({ grant: expiredGrant }), claudeOn],
    [
      'Claude is off',
      giftReaders(),
      { ...claudeOn, 'claude-ai-flashcards': 'false' },
    ],
  ])(
    'keeps the cards that fit for a gift holder in the wall arm of the signed-in wall split, outside the test, when %s',
    async (_case, readers, body) => {
      wallSplitOn();

      const { status, headers, redirectedTo, users } = await upload({
        files: [htmlFile('alpha')],
        cardsUsed: MONTHLY_CARD_LIMIT - 5,
        locals: FREE,
        readers,
        body,
      });

      expect(redirectedTo()).toBeNull();
      expect(status()).toBe(200);
      expect(headers['X-Cards-Held-Back']).toBe(
        String(CLAUDE_CARDS_PER_FILE - 5)
      );
      expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
      expect(wallSplitExposures()).toEqual([]);
      expect(eventsWithAnArm()).toEqual([]);
    },
    20_000
  );

  it('gives a gift holder whose credits are busy the busy notice and the cards that fit, not the wall', async () => {
    wallSplitOn();
    expect(takeCreditMarker(OWNER)).not.toBeNull();

    const { status, headers, redirectedTo } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
      locals: FREE,
      readers: giftReaders(),
    });

    expect(redirectedTo()).toBeNull();
    expect(status()).toBe(200);
    expect(headers['X-Warning-Code']).toBe(AI_GIFT_BUSY_WARNING_CODE);
    expect(headers['X-Cards-Held-Back']).toBe(
      String(CLAUDE_CARDS_PER_FILE - 5)
    );
    expect(wallSplitExposures()).toEqual([]);
  }, 20_000);

  it('keeps the cards that fit for a pack holder with no gift in the wall arm, outside the test', async () => {
    wallSplitOn();
    purchasedCredits.current = 250;

    const { status, redirectedTo } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
      locals: FREE,
      readers: giftReaders({ grant: null }),
      body: { ...claudeOn, 'claude-ai-flashcards': 'false' },
    });

    expect(redirectedTo()).toBeNull();
    expect(status()).toBe(200);
    expect(wallSplitExposures()).toEqual([]);
  }, 20_000);

  it('still walls a free account with no gift and no pack in the wall arm', async () => {
    wallSplitOn();

    const { redirectedTo, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
      locals: FREE,
      readers: giftReaders({ grant: null }),
      body: claudeOn,
    });

    expect(redirectedTo()).toEqual(cardLimitWall);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT - 5);
    expect(wallSplitExposures()).toEqual([
      expect.objectContaining({
        wall_split_arm: 'wall',
        outcome: 'wall',
        source: 'upload',
      }),
    ]);
  }, 20_000);

  it('fails at the limit when the gift ran out before Claude made any card and the parser made them all', async () => {
    const { status, settled, users } = await upload({
      files: [
        htmlFile('alpha', 'GIFT-RAN-OUT'),
        htmlFile('beta', 'GIFT-RAN-OUT'),
      ],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(status()).toBe(202);
    expect(await settled).toMatch(/^failed: \{"code":"monthly_limit"/);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);

  it('records the monthly limit as the reason the conversion failed', async () => {
    const { settled } = await upload({
      files: [
        htmlFile('alpha', 'GIFT-RAN-OUT'),
        htmlFile('beta', 'GIFT-RAN-OUT'),
      ],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });
    await settled;

    expect(
      recordedEvents
        .filter((event) => event.name === 'conversion_failed')
        .map((event) => event.props.reason)
    ).toEqual(['monthly_limit']);
  }, 20_000);

  it('fails at the limit when the gift ran out before Claude made any card with 100 of 100 cards used', async () => {
    const { settled, users } = await upload({
      files: [
        htmlFile('alpha', 'GIFT-RAN-OUT'),
        htmlFile('beta', 'GIFT-RAN-OUT'),
      ],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: FREE,
    });

    expect(await settled).toMatch(/^failed: \{"code":"monthly_limit"/);
    expect(storedKeys).toEqual([]);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it.each([
    ['a free account with no gift', giftReaders({ grant: null }), claudeOn],
    [
      'a gift holder whose credits are used up',
      giftReaders({ spendUsd: SPENT_GIFT_USD }),
      claudeOn,
    ],
    [
      'a gift holder whose gift expired',
      giftReaders({ grant: expiredGrant }),
      claudeOn,
    ],
    [
      'an account while the gift is off',
      giftReaders({ enabled: false }),
      claudeOn,
    ],
    [
      'a request that sends the gift switch when no gift pays',
      giftReaders({ grant: null }),
      { ...claudeOn, 'ai-gift-switch': 'true' },
    ],
    [
      "a gift holder's upload with Claude off",
      giftReaders(),
      { 'claude-ai-flashcards': 'false' },
    ],
  ])(
    'sends %s to the limit wall',
    async (_label, readers, body) => {
      const { redirectedTo, jobs, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed: MONTHLY_CARD_LIMIT - 5,
        locals: FREE,
        readers,
        body,
      });

      expect(jobs.create).not.toHaveBeenCalled();
      expect(redirectedTo()).toEqual(cardLimitWall);
      expect(users.incrementCardUsage).not.toHaveBeenCalled();
    },
    20_000
  );

  it.each([
    ['a paying account', PAYING],
    ['a pass holder', PASS_HOLDER],
  ])(
    'delivers %s past 100 cards on its own rules, as before',
    async (_label, locals) => {
      const { status, settled, users } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed: MONTHLY_CARD_LIMIT,
        locals,
        readers: giftReaders(),
      });

      expect(status()).toBe(202);
      expect(await settled).toBe('delivered');
      expect(users.incrementCardUsage).toHaveBeenCalledWith(
        OWNER,
        TWO_CLAUDE_CARDS
      );
    },
    20_000
  );
});

describe('a restarted Claude job past the monthly card limit', () => {
  function restartService(
    readers: () => UploadGiftModeDeps,
    cardsUsed: number,
    pages: number
  ) {
    const users = usersWith(cardsUsed);
    const { jobs, settled } = settlingJobs();
    const service = new UploadService(
      recordingUploads(),
      jobs as unknown as JobRepository,
      users as unknown as UsersRepository,
      ...fakeUploadServiceDeps(),
      undefined,
      readers
    );
    const workspaceDir = path.join(workspaceBase, 'job-ws');
    fs.mkdirSync(workspaceDir, { recursive: true });
    for (let page = 0; page < pages; page++) {
      fs.writeFileSync(
        path.join(workspaceDir, `page-${page}.html`),
        notionPage(`gamma${page}`)
      );
    }
    return { service, users, jobs, settled };
  }

  async function restart(
    readers: () => UploadGiftModeDeps,
    {
      cardsUsed = MONTHLY_CARD_LIMIT - 5,
      pages = 1,
      locals = FREE,
    }: {
      cardsUsed?: number;
      pages?: number;
      locals?: Record<string, unknown>;
    } = {}
  ) {
    const { service, users, jobs, settled } = restartService(
      readers,
      cardsUsed,
      pages
    );
    const response = responseWith(locals);
    await service.restartClaudeJob(
      { params: { jobId: 'job-ws' } } as unknown as express.Request,
      response.res
    );
    return { status: response.status(), users, jobs, settled };
  }

  it.each([
    ['with no cards left', MONTHLY_CARD_LIMIT],
    ['in a month far past the limit', 4 * MONTHLY_CARD_LIMIT],
    ['under the limit', 0],
  ])(
    'is delivered when the gift pays for the restart %s, adding none of its cards to the month',
    async (_month, cardsUsed) => {
      const { status, settled, users } = await restart(giftReaders(), {
        cardsUsed,
        pages: 2,
      });

      expect(status).toBe(202);
      expect(await settled).toBe('delivered');
      expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
      expect(users.cardsUsed()).toBe(cardsUsed);
    },
    20_000
  );

  it('delivers every card of an interrupted six-page gift job restarted with no cards left', async () => {
    vi.mocked(generateDeckInfo).mockClear();
    const { settled, users } = await restart(giftReaders(), {
      cardsUsed: MONTHLY_CARD_LIMIT,
      pages: 6,
    });

    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(6);
    expect(cardsInStoredDecks()).toBe(6 * CLAUDE_CARDS_PER_FILE);
    expect(users.cardsUsed()).toBe(MONTHLY_CARD_LIMIT);
  }, 20_000);

  it('still fails at the limit while the gift is off', async () => {
    const { settled, users, jobs } = await restart(
      giftReaders({ enabled: false })
    );

    expect(await settled).toMatch(/^failed: \{"code":"monthly_limit"/);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
    expect(jobs.deleteJob as Mock).not.toHaveBeenCalled();
  }, 20_000);

  it.each([
    ['used up', giftReaders({ spendUsd: SPENT_GIFT_USD })],
    ['expired', giftReaders({ grant: expiredGrant })],
  ])(
    'stops on a gift that is %s before any delivery, the real budget read refusing',
    async (_state, readers) => {
      const actualGuard = await vi.importActual<
        typeof import('../lib/claude/aiSpendGuard')
      >('../lib/claude/aiSpendGuard');
      budgetGiftReaders.current = readers;
      vi.mocked(getAiBudgetStatus).mockImplementationOnce(
        actualGuard.getAiBudgetStatus
      );

      const { settled, users, jobs } = await restart(readers, {
        cardsUsed: 0,
      });

      expect(await settled).toBe(
        `failed: ${jobFailureReasonFromError(new AiCreditsExhaustedError(), 'job-ws')}`
      );
      expect(users.incrementCardUsage).not.toHaveBeenCalled();
      expect(jobs.deleteJob as Mock).not.toHaveBeenCalled();
      budgetGiftReaders.current = null;
    },
    20_000
  );

  it.each([
    ['a paying account on its plan', PAYING, giftReaders({ grant: null })],
    ['a paying account drawing on the gift', PAYING, giftReaders()],
    ['a pass holder', PASS_HOLDER, giftReaders({ grant: null })],
  ])(
    'delivers the restart of %s past the limit and counts it, as before',
    async (_label, locals, readers) => {
      const { settled, users } = await restart(readers, {
        cardsUsed: 2 * MONTHLY_CARD_LIMIT,
        pages: 6,
        locals,
      });

      expect(await settled).toBe('delivered');
      expect(users.incrementCardUsage).toHaveBeenCalledWith(
        OWNER,
        6 * CLAUDE_CARDS_PER_FILE
      );
    },
    20_000
  );

  it('refuses the restart of a free account with no gift past the limit, as before', async () => {
    const { settled, users } = await restart(giftReaders({ grant: null }), {
      cardsUsed: MONTHLY_CARD_LIMIT - 5,
    });

    expect(await settled).toMatch(/^failed: \{"code":"monthly_limit"/);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);

  it.each([
    ['a free account with no gift', FREE],
    ['a paying account', PAYING],
  ])(
    'delivers the restart of %s under the limit and counts it, as before',
    async (_label, locals) => {
      const { settled, users } = await restart(giftReaders({ grant: null }), {
        cardsUsed: 0,
        locals,
      });

      expect(await settled).toBe('delivered');
      expect(users.incrementCardUsage).toHaveBeenCalledWith(
        OWNER,
        CLAUDE_CARDS_PER_FILE
      );
    },
    20_000
  );
});

describe('a pass with no account and no gift, Claude on', () => {
  const PASS_LOCALS = {
    subscriber: true,
    passKind: 'day',
    passExpiresAt: '2026-11-28T00:00:00.000Z',
    anonymousPassId: 7,
  };

  it('converts a signed-out Day Pass upload of two files with every Claude card, no cap', async () => {
    vi.mocked(generateDeckInfo).mockClear();
    builtCardCounts.length = 0;
    const { status } = await upload({
      files: [htmlFile('alpha', 'HUGE-DECK'), htmlFile('beta', 'HUGE-DECK')],
      cardsUsed: 0,
      locals: PASS_LOCALS,
    });

    expect(status()).toBe(200);
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
    expect(builtCardCounts.reduce((sum, n) => sum + n, 0)).toBe(300);
  }, 20_000);

  it('resumes a signed-out AI preview on the pass with every Claude card, no cap', async () => {
    vi.mocked(generateDeckInfo).mockClear();
    const service = new UploadService(
      recordingUploads(),
      settlingJobs().jobs as unknown as JobRepository,
      usersWith(0) as unknown as UsersRepository,
      ...fakeUploadServiceDeps(),
      undefined,
      giftReaders()
    );

    const conversion = await service.convertStoredFileWithAiForPass(
      7,
      htmlFile('alpha', 'HUGE-DECK') as unknown as UploadedFile,
      'preview-resume'
    );

    expect(generateDeckInfo).toHaveBeenCalledTimes(1);
    expect(conversion.cardCount).toBe(150);
  }, 20_000);
});

describe('uploads the gift does not pay for run the same worker with no allowance', () => {
  it("delivers a paying account's Claude zip in full, uncapped, as one package", async () => {
    vi.mocked(generateDeckInfo).mockClear();
    const { settled, users } = await upload({
      files: [
        zipFile('export.zip', {
          'one.html': notionPage('one', 'BIG-DECK'),
          'two.html': notionPage('two', 'BIG-DECK'),
        }),
      ],
      cardsUsed: MONTHLY_CARD_LIMIT,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
    expect(storedKeys).toHaveLength(1);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 200);
  }, 20_000);

  it('makes every Claude call for a paying account past 100 cards', async () => {
    vi.mocked(generateDeckInfo).mockClear();
    const { settled, users } = await upload({
      files: [
        zipFile('big.zip', { 'big.html': notionPage('big', 'BIG-DECK') }),
        htmlFile('beta'),
      ],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(generateDeckInfo).toHaveBeenCalledTimes(2);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      100 + CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it.each([
    ['a free single file', FREE, () => [htmlFile('alpha')], 20],
    [
      'a free zip',
      FREE,
      () => [
        zipFile('export.zip', {
          'alpha.html': notionPage('alpha'),
          'beta.html': notionPage('beta'),
        }),
      ],
      40,
    ],
    ['a free multi-file upload', FREE, () => TWO_CLAUDE_FILES, 40],
    ['a synchronous MCP upload', MCP_FREE, () => [htmlFile('alpha')], 20],
  ])(
    'converts %s without Claude with every parser card, counted as before',
    async (_label, locals, files, cards) => {
      vi.mocked(generateDeckInfo).mockClear();
      const { status, jobs, users } = await upload({
        files: files(),
        cardsUsed: 0,
        locals,
        body: { 'claude-ai-flashcards': 'false' },
      });

      expect(status()).toBe(200);
      expect(jobs.create).not.toHaveBeenCalled();
      expect(generateDeckInfo).not.toHaveBeenCalled();
      expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, cards);
    },
    20_000
  );

  it('converts a synchronous app upload without Claude, counted as before', async () => {
    const { status, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: FREE,
      body: { 'claude-ai-flashcards': 'false', source: 'app' },
    });

    expect(status()).toBe(200);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it('converts a signed-out upload without Claude and counts nothing', async () => {
    const { status, users } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: {},
      body: { 'claude-ai-flashcards': 'false' },
    });

    expect(status()).toBe(200);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);
});

describe('a gift-paid job whose files the gift could not pay for pass the month together', () => {
  const PARSER_CARDS_PER_FILE = 80;

  it('delivers the Claude cards and the parser files that fit, when the gift paid for one file of three', async () => {
    const { settled, users } = await upload({
      files: [
        htmlFile('alpha'),
        htmlFile('beta', 'GIFT-RAN-OUT', PARSER_CARDS_PER_FILE),
        htmlFile('gamma', 'GIFT-RAN-OUT', PARSER_CARDS_PER_FILE),
      ],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(PARSER_CARDS_PER_FILE);
    expect(apkgsInWorkspaces()).toEqual(['alpha.apkg', 'beta.apkg']);
  }, 30_000);

  it('delivers the Claude cards when two Claude calls ran for the first file and the gift refused the rest', async () => {
    giftCalls.allowed = 2;
    vi.mocked(generateDeckInfo).mockClear();

    const { settled, users } = await upload({
      files: [
        zipFile('lecture.zip', {
          'alpha.html': notionPage('alpha'),
          'beta.html': notionPage('beta'),
        }),
        htmlFile('gamma', '', PARSER_CARDS_PER_FILE),
        htmlFile('delta', '', PARSER_CARDS_PER_FILE),
      ],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(giftCalls.made).toBe(2);
    expect(users.cardsUsed()).toBe(PARSER_CARDS_PER_FILE);
    expect(apkgsInWorkspaces()).not.toContain('delta.apkg');
  }, 30_000);
});

describe('a job with a card limit and no gift mode', () => {
  it.each([
    ['paying', true, OWNER, 'claude'],
    ['signed out with no pass', false, null, 'parser'],
  ])(
    'leaves no file out when %s, even beside cards past the limit',
    async (_label, paying, userId, engine) => {
      const result = await runUploadGenerationInWorker({
        paying: paying as boolean,
        files: [
          htmlFile('alpha'),
          ankiAppXmlFile(5000),
        ] as unknown as UploadedFile[],
        settings: new CardOption(claudeOn),
        workspace: new Workspace(true, 'fs'),
        enqueuedAt: Date.now(),
        userId: userId as number | null,
        cardLimit: 25,
      });

      expect(result.ok).toBe(true);
      expect(
        result.ok ? result.packages.map((p) => [p.engine, p.cardCount]) : []
      ).toEqual([
        [engine, CLAUDE_CARDS_PER_FILE],
        [undefined, 5000],
      ]);
      expect(apkgsInWorkspaces()).toContain('Bulk.apkg');
    },
    30_000
  );
});

describe('a gift-paid job in sequence whose decks share a name', () => {
  const claudeZip = () =>
    zipFile('lecture.zip', { 'alpha.html': notionPage('alpha') });

  it.each([
    ['after', () => [claudeZip(), ankiAppXmlFile(500, 'alpha')]],
    ['before', () => [ankiAppXmlFile(500, 'alpha'), claudeZip()]],
  ])(
    'stores the Claude deck with its own cards when a left-out file of the same name comes %s it',
    async (_order, files) => {
      const { settled, users } = await upload({
        files: files(),
        cardsUsed: CARDS_USED_LEAVING_25,
        locals: FREE,
      });

      expect(await settled).toBe('delivered');
      expect(storedBodies).toEqual([`cards:${CLAUDE_CARDS_PER_FILE}`]);
      expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25);
      expect(apkgsInWorkspaces()).toHaveLength(1);
    },
    30_000
  );

  it('keeps and stores both decks of the same name when both fit, under distinct names, counting the non-Claude one', async () => {
    const { settled, users } = await upload({
      files: [claudeZip(), ankiAppXmlFile(30, 'alpha')],
      cardsUsed: 0,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(users.cardsUsed()).toBe(30);
    expect(apkgsInWorkspaces()).toEqual(['alpha (2).apkg', 'alpha.apkg']);
    expect(sortedStoredBodies()).toEqual([
      `cards:${CLAUDE_CARDS_PER_FILE}`,
      'cards:30',
    ]);
  }, 30_000);
});

describe('a job in sequence the gift does not pay for', () => {
  it('converts a free zip and another file without Claude, every deck kept and counted as before', async () => {
    const { status, users } = await upload({
      files: [
        zipFile('export.zip', { 'alpha.html': notionPage('alpha') }),
        htmlFile('beta'),
      ],
      cardsUsed: 0,
      locals: FREE,
      body: { 'claude-ai-flashcards': 'false' },
    });

    expect(status()).toBe(200);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      TWO_CLAUDE_CARDS
    );
    expect(apkgsInWorkspaces()).toEqual(['alpha.apkg', 'beta.apkg']);
  }, 30_000);
});

describe('an async job of several Claude files', () => {
  it.each([
    ['a paying account', PAYING, 0, TWO_CLAUDE_CARDS],
    ['a pass holder', PASS_HOLDER, 0, TWO_CLAUDE_CARDS],
    ['a gift holder', FREE, 0, 0],
    ['a gift holder past the monthly limit', FREE, CARDS_USED_LEAVING_25, 0],
  ])(
    'stores every deck of two files for %s and counts exactly the cards its month takes',
    async (_label, locals, cardsUsed, counted) => {
      const { settled, users, uploads } = await upload({
        files: TWO_CLAUDE_FILES,
        cardsUsed,
        locals,
      });

      expect(await settled).toBe('delivered');
      expect(sortedStoredBodies()).toEqual([
        `cards:${CLAUDE_CARDS_PER_FILE}`,
        `cards:${CLAUDE_CARDS_PER_FILE}`,
      ]);
      expect(new Set(storedKeys).size).toBe(2);
      expect(
        vi.mocked(uploads.update).mock.calls.map((call) => call[1])
      ).toEqual(['alpha.apkg', 'beta.apkg']);
      expect(users.incrementCardUsage).toHaveBeenCalledTimes(1);
      expect(cardsInStoredDecks()).toBe(TWO_CLAUDE_CARDS);
      expect(users.cardsUsed()).toBe(cardsUsed + counted);
    },
    20_000
  );

  it('stores all three decks of three files under three keys', async () => {
    const { settled, users, uploads } = await upload({
      files: [htmlFile('alpha'), htmlFile('beta'), htmlFile('gamma')],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toHaveLength(3);
    expect(new Set(storedKeys).size).toBe(3);
    expect(
      vi.mocked(uploads.update).mock.calls.map((call) => [call[1], call[2]])
    ).toEqual([
      ['alpha.apkg', storedKeys[0]],
      ['beta.apkg', storedKeys[1]],
      ['gamma.apkg', storedKeys[2]],
    ]);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      3 * CLAUDE_CARDS_PER_FILE
    );
    expect(cardsInStoredDecks()).toBe(3 * CLAUDE_CARDS_PER_FILE);
  }, 20_000);

  it('keeps a single-file job on one key named after the job, one row and its own cards', async () => {
    const { settled, users, uploads, body } = await upload({
      files: [htmlFile('alpha')],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    const { jobId } = body() as { jobId: string };
    expect(storedKeys).toEqual([
      expect.stringMatching(new RegExp(`^${OWNER}-\\d+-${jobId}\\.apkg$`)),
    ]);
    expect(uploads.update).toHaveBeenCalledTimes(1);
    expect(uploads.update).toHaveBeenCalledWith(
      OWNER,
      'alpha.apkg',
      storedKeys[0],
      expect.any(Number),
      null,
      { skippedAiFiles: [] }
    );
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it('notes a file Claude made nothing from on the first deck only, not on every deck', async () => {
    const { settled, uploads } = await upload({
      files: [
        htmlFile('alpha'),
        htmlFile('beta'),
        htmlFile('gamma', 'CLAUDE-DECLINES'),
      ],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(
      vi
        .mocked(uploads.update)
        .mock.calls.map((call) => [call[1], call[5]?.skippedAiFiles])
    ).toEqual([
      ['alpha.apkg', [{ name: 'gamma.html', reason: 'declined' }]],
      ['beta.apkg', []],
    ]);
  }, 20_000);

  it('stores only the decks a gift job kept when a file is left out of the month', async () => {
    const { settled, users } = await upload({
      files: [htmlFile('alpha'), ankiAppXmlFile(30), csvFile(10)],
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(sortedStoredBodies()).toEqual([
      'cards:10',
      `cards:${CLAUDE_CARDS_PER_FILE}`,
    ]);
    expect(users.cardsUsed()).toBe(CARDS_USED_LEAVING_25 + 10);
  }, 30_000);
});

describe('an async job stores only the decks its own conversions wrote', () => {
  const SMUGGLED = Buffer.from('bytes nobody converted');
  const notesWithSmuggledDeck = () =>
    zipFile('notes.zip', {
      'alpha.html': notionPage('alpha'),
      'smuggled.apkg': SMUGGLED,
    });

  it.each([
    ['a paying account', PAYING, 0, CLAUDE_CARDS_PER_FILE],
    ['a gift account past the month', FREE, CARDS_USED_LEAVING_25, 0],
  ])(
    'leaves a deck-named file from the zip out of My decks for %s',
    async (_label, locals, cardsUsed, counted) => {
      const { settled, users, uploads } = await upload({
        files: [notesWithSmuggledDeck()],
        cardsUsed,
        locals,
      });

      expect(await settled).toBe('delivered');
      expect(storedBodies).toEqual([`cards:${CLAUDE_CARDS_PER_FILE}`]);
      expect(
        vi.mocked(uploads.update).mock.calls.map((call) => call[1])
      ).toEqual(['alpha.apkg']);
      expect(users.cardsUsed()).toBe(cardsUsed + counted);
    },
    20_000
  );

  it('converts a zip holding a folder named like a deck and stores the real deck', async () => {
    const { settled, users } = await upload({
      files: [
        zipFile('notes.zip', {
          'alpha.html': notionPage('alpha'),
          'pictures.apkg/photo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        }),
      ],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual([`cards:${CLAUDE_CARDS_PER_FILE}`]);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      CLAUDE_CARDS_PER_FILE
    );
  }, 20_000);

  it('leaves a stray deck-named file out of a job of several files', async () => {
    const { settled, users } = await upload({
      files: [
        htmlFile('alpha'),
        zipFile('more.zip', {
          'beta.html': notionPage('beta'),
          'stray.apkg': SMUGGLED,
        }),
      ],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(sortedStoredBodies()).toEqual([
      `cards:${CLAUDE_CARDS_PER_FILE}`,
      `cards:${CLAUDE_CARDS_PER_FILE}`,
    ]);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      TWO_CLAUDE_CARDS
    );
  }, 20_000);

  it.each([
    ['a paying account', PAYING],
    ['a pass holder', PASS_HOLDER],
    ['a gift account', FREE],
  ])(
    'stores every deck of one zip that holds several decks for %s, one row each, and counts them exactly',
    async (_label, locals) => {
      const { settled, users, uploads } = await upload({
        files: [
          zipFile('decks.zip', {
            'one.xml': ankiAppXmlFile(12, 'First').buffer,
            'two.xml': ankiAppXmlFile(8, 'Second').buffer,
          }),
        ],
        cardsUsed: 0,
        locals,
      });

      expect(await settled).toBe('delivered');
      expect(sortedStoredBodies()).toEqual(['cards:12', 'cards:8']);
      expect(uploads.update).toHaveBeenCalledTimes(2);
      expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 20);
    },
    20_000
  );

  it('stores and counts both same-named decks of a job, each under its own name', async () => {
    const { settled, users, uploads } = await upload({
      files: [
        zipFile('lecture.zip', { 'alpha.html': notionPage('alpha') }),
        ankiAppXmlFile(30, 'alpha'),
      ],
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual([
      `cards:${CLAUDE_CARDS_PER_FILE}`,
      'cards:30',
    ]);
    expect(new Set(storedKeys).size).toBe(2);
    expect(
      vi.mocked(uploads.update).mock.calls.map((call) => [call[1], call[2]])
    ).toEqual([
      ['alpha.apkg', storedKeys[0]],
      ['alpha (2).apkg', storedKeys[1]],
    ]);
    expect(users.incrementCardUsage).toHaveBeenCalledTimes(1);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 50);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      cardsInStoredDecks()
    );
    await vi.waitFor(() =>
      expect(
        recordedEvents
          .filter((event) => event.name === 'conversion_succeeded')
          .map((event) => event.props.card_count_bucket)
      ).toEqual(['50-499'])
    );
  }, 20_000);

  it('removes the decks it already stored when storing a later one fails, adding no row and no cards', async () => {
    storageFailure.onPut = 2;

    const { settled, users, uploads } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: 0,
      locals: PAYING,
    });

    expect(await settled).toMatch(/^failed: /);
    expect(storedKeys).toHaveLength(1);
    expect(deletedKeys).toEqual(storedKeys);
    expect(uploads.update).not.toHaveBeenCalled();
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);

  it('keeps the object of a row it could not remove, so My decks never points at nothing', async () => {
    const uploads: IUploadRepository = {
      ...recordingUploads(),
      update: vi
        .fn()
        .mockResolvedValueOnce([] as Uploads[])
        .mockRejectedValueOnce(new Error('row refused')),
      deleteUpload: vi.fn().mockRejectedValue(new Error('row stuck')),
    };

    const { settled, users } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: 0,
      locals: PAYING,
      uploads,
    });

    expect(await settled).toMatch(/^failed: /);
    expect(storedKeys).toHaveLength(2);
    expect(uploads.deleteUpload).toHaveBeenCalledWith(OWNER, storedKeys[0]);
    expect(deletedKeys).toEqual([storedKeys[1]]);
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);
});

describe('an async job whose workspace base sits under a symlink', () => {
  let linkedBase: string;

  beforeEach(() => {
    const realBase = fs.realpathSync(workspaceBase);
    linkedBase = `${realBase}-linked`;
    fs.symlinkSync(realBase, linkedBase);
    process.env.WORKSPACE_BASE = linkedBase;
  });

  afterEach(() => {
    fs.rmSync(linkedBase, { force: true });
  });

  it.each([
    ['one file', [htmlFile('alpha')], [`cards:${CLAUDE_CARDS_PER_FILE}`]],
    [
      'two files',
      TWO_CLAUDE_FILES,
      [`cards:${CLAUDE_CARDS_PER_FILE}`, `cards:${CLAUDE_CARDS_PER_FILE}`],
    ],
  ])(
    'stores the decks of %s the writer reported by their real paths',
    async (_label, files, bodies) => {
      const { settled, users } = await upload({
        files,
        cardsUsed: 0,
        locals: PAYING,
      });

      expect(await settled).toBe('delivered');
      expect(sortedStoredBodies()).toEqual(bodies);
      expect(users.incrementCardUsage).toHaveBeenCalledWith(
        OWNER,
        cardsInStoredDecks()
      );
    },
    20_000
  );

  it('stores the deck of a gift job, built in its own folder and lifted up', async () => {
    const { settled } = await upload({
      files: TWO_CLAUDE_FILES,
      cardsUsed: CARDS_USED_LEAVING_25,
      locals: FREE,
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toHaveLength(2);
  }, 20_000);
});

describe('a restarted Claude job of several files', () => {
  async function restartWith(staleDecks: Record<string, string>) {
    const users = usersWith(0);
    const { jobs, settled } = settlingJobs();
    const uploads = recordingUploads();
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
    fs.writeFileSync(path.join(workspaceDir, 'one.html'), notionPage('alpha'));
    fs.writeFileSync(path.join(workspaceDir, 'two.html'), notionPage('beta'));
    for (const [name, content] of Object.entries(staleDecks)) {
      fs.writeFileSync(path.join(workspaceDir, name), content);
    }
    const response = responseWith(PAYING);
    await service.restartClaudeJob(
      { params: { jobId: 'job-ws' } } as unknown as express.Request,
      response.res
    );
    return { settled, users, uploads };
  }

  it('stores the one package it builds with every file and counts its cards', async () => {
    const { settled, users } = await restartWith({});

    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual([`cards:${TWO_CLAUDE_CARDS}`]);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      TWO_CLAUDE_CARDS
    );
  }, 20_000);

  it('stores only what the restart built, never a deck an earlier run left in the workspace', async () => {
    const { settled, users } = await restartWith({
      'aaa-earlier-run.apkg': 'cards:7',
      'beta.apkg': 'cards:9',
    });

    expect(await settled).toBe('delivered');
    expect(storedBodies).toEqual([`cards:${TWO_CLAUDE_CARDS}`]);
    expect(users.incrementCardUsage).toHaveBeenCalledWith(
      OWNER,
      cardsInStoredDecks()
    );
  }, 20_000);
});
