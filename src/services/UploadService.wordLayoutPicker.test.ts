import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import { zipSync } from 'fflate';

const storedKeys = vi.hoisted(() => [] as string[]);
const builtDecks = vi.hoisted(
  () => [] as { cards: number; blankBacks: number }[]
);
const builtFronts = vi.hoisted(() => [] as string[]);

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class RecordingS3Client {
    async send(command: { input?: { Key?: string } }) {
      if (command instanceof actual.PutObjectCommand) {
        storedKeys.push(command.input?.Key ?? '');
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

vi.mock('../lib/anki/CardGenerator', async () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      const deckInfo = JSON.parse(
        fs.readFileSync(
          path.join(this.currentDirectory, 'deck_info.json'),
          'utf8'
        )
      ) as { cards: { name: string; back?: string }[] }[];
      const cards = deckInfo.reduce((sum, deck) => sum + deck.cards.length, 0);
      builtFronts.push(
        ...deckInfo.flatMap((deck) => deck.cards.map((card) => card.name))
      );
      builtDecks.push({
        cards,
        blankBacks: deckInfo
          .flatMap((deck) => deck.cards)
          .filter((card) => (card.back ?? '').trim() === '').length,
      });
      const apkgPath = path.join(this.currentDirectory, 'deck.apkg');
      fs.writeFileSync(apkgPath, `cards:${cards}`);
      return fs.realpathSync(apkgPath);
    }
  },
}));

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
import { InMemoryHeldDeckRepository } from '../data_layer/HeldDeckRepository';
import type { UploadedFile } from '../lib/storage/types';
import { MONTHLY_CARD_LIMIT } from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  dashTermsDocx,
  lineBreakTermsDocx,
  wordLayouts,
} from '../test/fakes/wordQuestionAnswerDocx';
import {
  buildDocx,
  docxLineBreak,
  docxParagraph,
  docxRun,
} from '../test/fakes/buildDocx';
import type { UploadGiftModeDeps } from '../lib/claude/aiCredits/gift/uploadGiftMode';

const OWNER = 42;
const FREE = { owner: OWNER };
const PAYING = { owner: OWNER, subscriber: true };
const PASS_HOLDER = {
  owner: OWNER,
  subscriber: true,
  passKind: 'week',
  passExpiresAt: '2026-12-03T00:00:00.000Z',
};
const ASK = { 'ask-word-layout': 'true' };

function noFlagsSet(): IFeatureFlagsRepository {
  return {
    getAll: () => Promise.resolve([]),
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(null),
  };
}

function noGift(): UploadGiftModeDeps {
  return {
    isEnabled: async () => false,
    findGrant: async () => null,
    giftCostSince: async () => 0,
    now: () => new Date('2026-11-29T12:00:00.000Z'),
    planSpent: async () => true,
    startGrant: async () => null,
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

function usersWith(cardsUsed: number, cardOptions: unknown = null) {
  return {
    getCardOptions: vi.fn().mockResolvedValue(cardOptions),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn(async () => ({
      cards_used: cardsUsed,
      month_started_at: new Date('2026-11-01T00:00:00Z'),
    })),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
    addCardUsageWithinLimit(
      this: { incrementCardUsage: (owner: never, count: number) => unknown },
      owner: never,
      count: number
    ) {
      return Promise.resolve(this.incrementCardUsage(owner, count)).then(
        () => true
      );
    },
  };
}

function responseWith(locals: Record<string, unknown>) {
  let status = 0;
  let body: unknown = null;
  let redirectedTo: string | null = null;
  const headers = new Map<string, string>();
  const res = {
    locals: { ...locals, requestId: 'word-layout' },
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
      headers.set(name, value);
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
    header: (name: string) => headers.get(name),
  };
}

function docx(name: string, buffer: Buffer) {
  return {
    originalname: name,
    mimetype:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer,
    size: buffer.length,
  };
}

const lineBreakDoc = () =>
  docx('notes.docx', wordLayouts.termLineBreakDefinition());

function plainLinesHtml() {
  const buffer = Buffer.from(
    '<html><body><p>Frontal bone forms the forehead</p><p>Biceps brachii flexes the elbow</p><p>Phrenic nerve supplies the diaphragm</p></body></html>'
  );
  return {
    originalname: 'notes.html',
    mimetype: 'text/html',
    buffer,
    size: buffer.length,
  };
}

function zipOf(file: { originalname: string; buffer: Buffer }) {
  const buffer = Buffer.from(
    zipSync({ [file.originalname]: new Uint8Array(file.buffer) })
  );
  return {
    originalname: 'notes.zip',
    mimetype: 'application/zip',
    buffer,
    size: buffer.length,
  };
}

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
const originalSkip = process.env.SKIP_CREATE_DECK;
const originalEndpoint = process.env.SPACES_ENDPOINT;
const originalBucket = process.env.SPACES_DEFAULT_BUCKET_NAME;
let workspaceBase: string;

beforeAll(() => {
  delete process.env.SKIP_CREATE_DECK;
  process.env.SPACES_ENDPOINT = 'https://word-layout-storage.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'word-layout-bucket';
});

afterAll(() => {
  process.env.SKIP_CREATE_DECK = originalSkip;
  process.env.SPACES_ENDPOINT = originalEndpoint;
  process.env.SPACES_DEFAULT_BUCKET_NAME = originalBucket;
});

beforeEach(() => {
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'word-layout-'));
  process.env.WORKSPACE_BASE = workspaceBase;
  __setFeatureFlagDependencies({ repository: noFlagsSet() });
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
  storedKeys.length = 0;
  builtDecks.length = 0;
  builtFronts.length = 0;
  recordedEvents.length = 0;
  process.env.WORKSPACE_BASE = originalWorkspaceBase;
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

async function upload(options: {
  files: ReturnType<typeof docx>[];
  locals?: Record<string, unknown>;
  body?: Record<string, string>;
  cardsUsed?: number;
  cardOptions?: unknown;
  path?: string;
  cookies?: Record<string, string>;
  heldDeck?: InMemoryHeldDeckRepository;
}) {
  const users = usersWith(options.cardsUsed ?? 0, options.cardOptions);
  const uploads = recordingUploads();
  const stats = {
    record: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
    distribution: vi.fn().mockResolvedValue([]),
  };
  const service = new UploadService(
    uploads,
    {
      create: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository,
    users as unknown as UsersRepository,
    ...fakeUploadServiceDeps({
      outputStats: stats,
      ruleScores: stats,
      ...(options.heldDeck == null ? {} : { heldDeck: options.heldDeck }),
    }),
    undefined,
    noGift
  );
  const req = {
    files: options.files,
    body: { 'claude-ai-flashcards': 'false', ...options.body },
    headers: {},
    cookies: options.cookies ?? {},
    ip: '8.8.8.8',
    path: options.path ?? '/api/upload/file',
  } as unknown as express.Request;
  const response = responseWith(options.locals ?? FREE);
  await service.handleUpload(req, response.res);
  return { ...response, users, uploads, stats, service };
}

function eventsNamed(name: string) {
  return recordedEvents.filter((event) => event.name === name);
}

describe('a Word upload with bullets nested under bullets', () => {
  const bullet = (text: string, level: number) =>
    docxParagraph(docxRun(text), { listId: '1', level });
  const nestedBulletDoc = () =>
    docx(
      'notes.docx',
      buildDocx({
        body:
          docxParagraph(docxRun('Capitals'), { style: 'Heading1' }) +
          bullet('What is the capital of Norway?', 0) +
          bullet('Oslo', 1) +
          bullet('What is the capital of Japan?', 0) +
          bullet('Tokyo', 1),
      })
    );

  it.each([
    ['the connector', { locals: { ...FREE, mcp_auth: true } }],
    ['the app', { body: { source: 'app' } }],
  ])('puts each question on the front from %s', async (_name, request) => {
    const { status } = await upload({
      files: [nestedBulletDoc()],
      ...request,
    });

    expect(status()).toBe(200);
    expect(builtFronts).toEqual([
      "<div class='toggle'>What is the capital of Norway?</div>",
      "<div class='toggle'>What is the capital of Japan?</div>",
    ]);
  });
});

describe('a single Word upload that is mostly blank', () => {
  it('answers 409 with the layouts that fit, before storing or counting anything', async () => {
    const { status, body, users, uploads, stats } = await upload({
      files: [lineBreakDoc()],
      body: ASK,
    });

    expect(status()).toBe(409);
    expect(body()).toEqual({
      code: 'choose_word_layout',
      card_count: 3,
      blank_count: 3,
      layouts: [
        {
          layout: 'line-break',
          cards: 3,
          filled: 3,
          sample: { front: 'Frontal bone', back: 'Forms the forehead' },
        },
      ],
      best: 'line-break',
      saved_layout: null,
      saved_missed: false,
    });
    expect(storedKeys).toEqual([]);
    expect(uploads.update).not.toHaveBeenCalled();
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
    expect(stats.record).not.toHaveBeenCalled();
    expect(eventsNamed('conversion_succeeded')).toEqual([]);
    expect(eventsNamed('word_layout_asked').map((e) => e.props)).toEqual([
      expect.objectContaining({
        blank_share_bucket: '100',
        offered_count: 1,
        saved_missed: false,
      }),
    ]);
  }, 20_000);

  it.each([
    ['signed out', {}],
    ['paying', PAYING],
    ['a pass holder', PASS_HOLDER],
  ])(
    'asks %s too',
    async (_label, locals) => {
      const { status, body } = await upload({
        files: [lineBreakDoc()],
        body: ASK,
        locals,
      });
      expect(status()).toBe(409);
      expect(body()).toMatchObject({
        code: 'choose_word_layout',
        best: 'line-break',
      });
    },
    20_000
  );

  it('says so when no layout fits', async () => {
    const { status, body } = await upload({
      files: [docx('notes.docx', wordLayouts.letteredOptions())],
      body: ASK,
    });
    expect(status()).toBe(409);
    expect(body()).toMatchObject({ layouts: [], best: null });
  }, 20_000);

  it('builds the picked layout on the second attempt, counting it once', async () => {
    const first = await upload({ files: [lineBreakDoc()], body: ASK });
    const offered = (first.body() as { layouts: { cards: number }[] })
      .layouts[0].cards;

    const second = await upload({
      files: [lineBreakDoc()],
      body: { 'rescue-rule': 'line-break' },
    });

    expect(second.status()).toBe(200);
    expect(second.header('X-Card-Count')).toBe(String(offered));
    expect(second.header('X-Blank-Back-Count')).toBeUndefined();
    expect(first.users.incrementCardUsage).not.toHaveBeenCalled();
    expect(second.users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 3);
    expect(storedKeys).toHaveLength(1);
    expect(
      eventsNamed('conversion_succeeded').map((event) => event.props)
    ).toEqual([
      expect.objectContaining({
        word_layout: 'line-break',
        word_layout_source: 'picked',
        blank_backs_after: false,
      }),
    ]);
  }, 30_000);

  it('delivers the deck as it is, with the notice, counted as normal', async () => {
    const { status, header, users } = await upload({
      files: [lineBreakDoc()],
      body: { 'word-layout': 'as-is' },
    });
    expect(status()).toBe(200);
    expect(header('X-Blank-Back-Count')).toBe('3');
    expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 3);
    expect(eventsNamed('conversion_succeeded')[0]?.props).toMatchObject({
      word_layout: 'as-is',
      blank_backs_after: true,
    });
  }, 20_000);

  it('delivers a picked layout that is still mostly blank without asking again', async () => {
    const { status, header } = await upload({
      files: [lineBreakDoc()],
      body: { 'rescue-rule': 'labels' },
    });
    expect(status()).toBe(200);
    expect(header('X-Blank-Back-Count')).toBe('3');
    expect(eventsNamed('word_layout_asked')).toEqual([]);
  }, 20_000);

  it('ships with the saved layout when it fits, with no question', async () => {
    const { status, header } = await upload({
      files: [lineBreakDoc()],
      body: ASK,
      cardOptions: { 'word-layout': 'line-break' },
    });
    expect(status()).toBe(200);
    expect(header('X-Blank-Back-Count')).toBeUndefined();
    expect(eventsNamed('conversion_succeeded')[0]?.props).toMatchObject({
      word_layout: 'line-break',
      word_layout_source: 'saved',
      blank_backs_after: false,
    });
  }, 20_000);

  it('ships a glossary with a saved term and definition layout, with no question', async () => {
    const { status, header } = await upload({
      files: [docx('glossary.docx', wordLayouts.termDashDefinition())],
      body: ASK,
      cardOptions: { 'word-layout': 'term-definition' },
    });
    expect(status()).toBe(200);
    expect(header('X-Card-Count')).toBe('3');
    expect(header('X-Blank-Back-Count')).toBeUndefined();
    expect(eventsNamed('conversion_succeeded')[0]?.props).toMatchObject({
      word_layout: 'term-definition',
      word_layout_source: 'saved',
      blank_backs_after: false,
    });
  }, 20_000);

  it('still asks when the account holds as-is, which only a request may send', async () => {
    const { status, body } = await upload({
      files: [lineBreakDoc()],
      body: ASK,
      cardOptions: { 'word-layout': 'as-is' },
    });
    expect(status()).toBe(409);
    expect(body()).toMatchObject({ saved_layout: null });
    expect(eventsNamed('conversion_succeeded')).toEqual([]);
  }, 20_000);

  it('asks with the saved layout named when it does not fit', async () => {
    const { status, body } = await upload({
      files: [lineBreakDoc()],
      body: ASK,
      cardOptions: { 'word-layout': 'labels' },
    });
    expect(status()).toBe(409);
    expect(body()).toMatchObject({
      saved_layout: 'labels',
      saved_missed: true,
    });
    expect(eventsNamed('word_layout_asked')[0]?.props).toMatchObject({
      saved_missed: true,
    });
  }, 20_000);

  it('asks about a labels document although a term and definition layout is saved', async () => {
    const { status, body, users, uploads } = await upload({
      files: [docx('notes.docx', wordLayouts.customLabelLines())],
      body: ASK,
      cardOptions: { 'word-layout': 'term-definition' },
    });
    expect(status()).toBe(409);
    expect(body()).toMatchObject({
      saved_layout: 'term-definition',
      saved_missed: true,
      best: 'labels',
    });
    expect(storedKeys).toEqual([]);
    expect(uploads.update).not.toHaveBeenCalled();
    expect(users.incrementCardUsage).not.toHaveBeenCalled();
  }, 20_000);
});

describe('caps on the forced conversion', () => {
  it('sends a free account at the card cap to the limit wall, not the question', async () => {
    const { status, redirectedTo } = await upload({
      files: [lineBreakDoc()],
      body: ASK,
      cardsUsed: MONTHLY_CARD_LIMIT,
    });
    expect(status()).not.toBe(409);
    expect(redirectedTo()).toMatch(/^\/limit\?kind=card_count&/);
  }, 20_000);

  it('delivers only the cards left this month on the forced conversion', async () => {
    const { status, header, users } = await upload({
      files: [docx('notes.docx', lineBreakTermsDocx(10))],
      body: { 'rescue-rule': 'line-break' },
      cardsUsed: MONTHLY_CARD_LIMIT - 4,
    });
    expect(status()).toBe(200);
    expect(header('X-Card-Count')).toBe('4');
    expect(users.incrementCardUsage).toHaveBeenCalledWith(OWNER, 4);
  }, 20_000);
});

describe('uploads that never get the question', () => {
  async function asToday(
    options: Parameters<typeof upload>[0]
  ): Promise<[unknown, unknown]> {
    const asked = await upload({
      ...options,
      body: { ...options.body, ...ASK },
    });
    storedKeys.length = 0;
    const today = await upload(options);
    return [
      [
        asked.status(),
        asked.header('X-Card-Count'),
        asked.header('X-Blank-Back-Count'),
      ],
      [
        today.status(),
        today.header('X-Card-Count'),
        today.header('X-Blank-Back-Count'),
      ],
    ];
  }

  it.each<[string, Parameters<typeof upload>[0]]>([
    [
      'a Dropbox import',
      { files: [lineBreakDoc()], path: '/api/upload/dropbox' },
    ],
    [
      'a Google Drive import',
      { files: [lineBreakDoc()], path: '/api/upload/google_drive' },
    ],
    ['a zip', { files: [zipOf(lineBreakDoc())] }],
    [
      'several files',
      {
        files: [
          lineBreakDoc(),
          { ...lineBreakDoc(), originalname: 'more.docx' },
        ],
      },
    ],
    [
      'an MCP client',
      { files: [lineBreakDoc()], locals: { owner: OWNER, mcp_auth: true } },
    ],
    ['the app', { files: [lineBreakDoc()], body: { source: 'app' } }],
    ['a mostly blank file that is not Word', { files: [plainLinesHtml()] }],
  ])(
    'converts %s exactly as without the field',
    async (_label, options) => {
      const [asked, today] = await asToday(options);
      expect(asked).toEqual(today);
      expect(eventsNamed('word_layout_asked')).toEqual([]);
    },
    30_000
  );

  it('converts a Word upload without the field as today, saved choice or not', async () => {
    const plain = await upload({ files: [lineBreakDoc()] });
    const saved = await upload({
      files: [lineBreakDoc()],
      cardOptions: { 'word-layout': 'line-break' },
    });
    expect(plain.status()).toBe(200);
    expect(saved.header('X-Card-Count')).toBe(plain.header('X-Card-Count'));
    expect(saved.header('X-Blank-Back-Count')).toBe('3');
  }, 30_000);

  it('never asks about a Word file that converts fine', async () => {
    const { status, header } = await upload({
      files: [docx('notes.docx', wordLayouts.questionThenAnswerParagraphs())],
      body: ASK,
    });
    expect(status()).toBe(200);
    expect(header('X-Blank-Back-Count')).toBeUndefined();
    expect(eventsNamed('conversion_succeeded')[0]?.props).not.toHaveProperty(
      'word_layout'
    );
  }, 20_000);
});

describe('a signed-out visitor over the 21-card cap', () => {
  it('holds 21 complete cards of the picked layout, and the claim replays it for the rest', async () => {
    const heldDeck = new InMemoryHeldDeckRepository();
    const file = docx('terms.docx', lineBreakTermsDocx(30));
    const visitor = {
      locals: {},
      cookies: { anon_id: 'visitor-word', cookie_consent: 'granted' },
      heldDeck,
    };

    const asked = await upload({ ...visitor, files: [file], body: ASK });
    expect(asked.status()).toBe(409);
    expect(asked.body()).toMatchObject({
      best: 'line-break',
      layouts: expect.arrayContaining([
        expect.objectContaining({
          layout: 'line-break',
          cards: 21,
          filled: 21,
        }),
      ]),
    });

    await upload({
      ...visitor,
      files: [file],
      body: { 'rescue-rule': 'line-break' },
    });
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      card_count: 21,
      cards_held_back: 9,
      card_options: { 'rescue-rule': 'line-break' },
    });

    builtDecks.length = 0;
    const claim = await upload({ files: [], locals: FREE });
    const claimed = await claim.service.convertHeldFileForOwner(
      String(OWNER),
      { ...file, key: 'held/word' } as unknown as UploadedFile,
      false,
      null,
      'claim',
      heldDeck.rows[0].card_options
    );
    expect(claimed.cardCount).toBe(30);
    expect(builtDecks).toEqual([{ cards: 30, blankBacks: 0 }]);
  }, 30_000);

  it('holds a picked term and definition layout, and the claim replays it for the rest', async () => {
    const heldDeck = new InMemoryHeldDeckRepository();
    const file = docx('glossary.docx', dashTermsDocx(30));
    const visitor = {
      locals: {},
      cookies: { anon_id: 'visitor-glossary', cookie_consent: 'granted' },
      heldDeck,
    };

    const asked = await upload({ ...visitor, files: [file], body: ASK });
    expect(asked.body()).toMatchObject({
      best: 'term-definition',
      layouts: [
        expect.objectContaining({ layout: 'next-line' }),
        {
          layout: 'term-definition',
          cards: 21,
          filled: 21,
          sample: { front: 'Term 1', back: 'Definition 1' },
        },
      ],
    });

    await upload({
      ...visitor,
      files: [file],
      body: { 'rescue-rule': 'term-definition' },
    });
    expect(heldDeck.rows[0]).toMatchObject({
      card_count: 21,
      cards_held_back: 9,
      card_options: { 'rescue-rule': 'term-definition' },
    });

    builtDecks.length = 0;
    const claim = await upload({ files: [], locals: FREE });
    const claimed = await claim.service.convertHeldFileForOwner(
      String(OWNER),
      { ...file, key: 'held/glossary' } as unknown as UploadedFile,
      false,
      null,
      'claim',
      heldDeck.rows[0].card_options
    );
    expect(claimed.cardCount).toBe(30);
    expect(builtDecks).toEqual([{ cards: 30, blankBacks: 0 }]);
  }, 30_000);

  const loneLinesThenLineBreakTerms = () => {
    const terms = Array.from({ length: 25 }, (_unused, index) =>
      docxParagraph(
        docxRun(`Term ${index + 1}`) +
          docxLineBreak() +
          docxRun(`Definition ${index + 1}`)
      )
    ).join('');
    const loneLines = Array.from({ length: 15 }, (_unused, index) =>
      docxParagraph(docxRun(`Lone line ${index + 1}`))
    ).join('');
    return docx('notes.docx', buildDocx({ body: loneLines + terms }));
  };

  it.each([
    [
      'a picked layout',
      docx('terms.docx', lineBreakTermsDocx(30)),
      { 'rescue-rule': 'line-break' },
      {
        word_layout: 'line-break',
        word_layout_source: 'picked',
        blank_backs_after: false,
      },
    ],
    [
      'a picked layout that leaves blank backs',
      loneLinesThenLineBreakTerms(),
      { 'rescue-rule': 'line-break' },
      {
        word_layout: 'line-break',
        word_layout_source: 'picked',
        blank_backs_after: true,
      },
    ],
  ])(
    'records the Word layout on the held conversion for %s',
    async (_label, file, body, expected) => {
      const heldDeck = new InMemoryHeldDeckRepository();
      await upload({
        locals: {},
        cookies: { anon_id: 'visitor-word', cookie_consent: 'granted' },
        heldDeck,
        files: [file],
        body,
      });
      expect(heldDeck.rows).toHaveLength(1);
      expect(
        eventsNamed('conversion_succeeded').map((event) => event.props)
      ).toEqual([expect.objectContaining({ held: true, ...expected })]);
    },
    30_000
  );

  it('keeps a signed-out hold of any other upload without card options, as before', async () => {
    const heldDeck = new InMemoryHeldDeckRepository();
    const toggles = Array.from(
      { length: 30 },
      (_unused, index) =>
        `<details><summary>Front ${index}</summary><p>Back ${index}</p></details>`
    ).join('');
    const buffer = Buffer.from(`<html><body>${toggles}</body></html>`);
    await upload({
      locals: {},
      cookies: { anon_id: 'visitor-html', cookie_consent: 'granted' },
      heldDeck,
      files: [
        {
          originalname: 'notes.html',
          mimetype: 'text/html',
          buffer,
          size: buffer.length,
        },
      ],
      body: ASK,
    });
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0].card_options).toBeNull();
    const [held] = eventsNamed('conversion_succeeded');
    expect(held?.props).toMatchObject({ held: true });
    expect(held?.props).not.toHaveProperty('word_layout');
    expect(held?.props).not.toHaveProperty('word_layout_source');
    expect(held?.props).not.toHaveProperty('blank_backs_after');
  }, 30_000);
});

describe('Word uploads with overlapping cloze on', () => {
  it('never get the question, as the pairing pass never runs for them', async () => {
    const { status } = await upload({
      files: [lineBreakDoc()],
      body: { ...ASK, 'overlapping-cloze': 'show-all' },
    });
    expect(status()).toBe(200);
    expect(eventsNamed('word_layout_asked')).toEqual([]);
  }, 20_000);
});
