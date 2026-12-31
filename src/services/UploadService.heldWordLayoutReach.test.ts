import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';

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
      ) as { cards: unknown[] }[];
      const cards = deckInfo.reduce((sum, deck) => sum + deck.cards.length, 0);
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
import { lineBreakTermsDocx } from '../test/fakes/wordQuestionAnswerDocx';
import { buildDocx, docxParagraph, docxRun } from '../test/fakes/buildDocx';
import type { UploadGiftModeDeps } from '../lib/claude/aiCredits/gift/uploadGiftMode';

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

function uploadsRepository(): IUploadRepository {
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

function signedOutUsers() {
  return {
    getCardOptions: vi.fn().mockResolvedValue(null),
    latestAiToggleEventName: vi.fn().mockResolvedValue(null),
    getCardUsage: vi.fn(async () => ({
      cards_used: 0,
      month_started_at: new Date('2026-11-01T00:00:00Z'),
    })),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
    addCardUsageWithinLimit: vi.fn().mockResolvedValue(true),
  };
}

function signedOutResponse() {
  const res = {
    locals: { requestId: 'held-word-layout' },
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

const lineBreakTerms = () => lineBreakTermsDocx(30);

function nestedBulletQuestions() {
  const bullet = (text: string, level: number) =>
    docxParagraph(docxRun(text), { listId: '1', level });
  const pairs = Array.from(
    { length: 30 },
    (_unused, index) =>
      bullet(`Question ${index + 1}`, 0) + bullet(`Answer ${index + 1}`, 1)
  ).join('');
  return buildDocx({ body: pairs });
}

function wordFile(buffer: Buffer) {
  return {
    originalname: 'notes.docx',
    mimetype:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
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
  process.env.SPACES_ENDPOINT = 'https://held-word-layout.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'held-word-layout-bucket';
});

afterAll(() => {
  process.env.SKIP_CREATE_DECK = originalSkip;
  process.env.SPACES_ENDPOINT = originalEndpoint;
  process.env.SPACES_DEFAULT_BUCKET_NAME = originalBucket;
});

beforeEach(() => {
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'held-word-layout-'));
  process.env.WORKSPACE_BASE = workspaceBase;
  __setFeatureFlagDependencies({ repository: noFlagsSet() });
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
  recordedEvents.length = 0;
  process.env.WORKSPACE_BASE = originalWorkspaceBase;
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

async function heldUpload(buffer: Buffer, body: Record<string, string>) {
  const heldDeck = new InMemoryHeldDeckRepository();
  const service = new UploadService(
    uploadsRepository(),
    {
      create: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository,
    signedOutUsers() as unknown as UsersRepository,
    ...fakeUploadServiceDeps({ heldDeck }),
    undefined,
    noGift
  );
  const req = {
    files: [wordFile(buffer)],
    body: { 'claude-ai-flashcards': 'false', ...body },
    headers: {},
    cookies: { anon_id: 'visitor-held-word', cookie_consent: 'granted' },
    ip: '8.8.8.8',
    path: '/api/upload/file',
  } as unknown as express.Request;
  await service.handleUpload(req, signedOutResponse());
  const held = recordedEvents
    .filter((event) => event.name === 'conversion_succeeded')
    .map((event) => event.props);
  return { heldRows: heldDeck.rows.length, held };
}

describe('the held conversion of a signed-out Word upload', () => {
  it.each([
    [
      'the deck kept as it is',
      nestedBulletQuestions,
      { 'word-layout': 'as-is' },
      { word_layout: 'as-is', word_layout_source: 'picked' },
    ],
    [
      'a layout sent with the request',
      lineBreakTerms,
      { ...ASK, 'word-layout': 'line-break' },
      { word_layout: 'line-break', word_layout_source: 'saved' },
    ],
  ])(
    'records the Word layout for %s',
    async (_label, file, body, expected) => {
      const { heldRows, held } = await heldUpload(file(), body);
      expect(heldRows).toBe(1);
      expect(held).toEqual([
        expect.objectContaining({ held: true, ...expected }),
      ]);
    },
    30_000
  );

  it.each([
    ['no layout applied', nestedBulletQuestions, {}],
    [
      'an upload from the app',
      nestedBulletQuestions,
      { source: 'app', 'rescue-rule': 'line-break' },
    ],
  ])(
    'records no Word layout props for %s',
    async (_label, file, body) => {
      const { heldRows, held } = await heldUpload(file(), body);
      expect(heldRows).toBe(1);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ held: true });
      expect(held[0]).not.toHaveProperty('word_layout');
      expect(held[0]).not.toHaveProperty('word_layout_source');
      expect(held[0]).not.toHaveProperty('blank_backs_after');
    },
    30_000
  );
});
