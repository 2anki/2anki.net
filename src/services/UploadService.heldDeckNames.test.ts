import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const builtDecks = vi.hoisted(
  () => [] as { name: string; cards: { name: string; back: string }[] }[]
);
const storedDecks = vi.hoisted(() => [] as string[]);

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class RecordingS3Client {
    async send(command: { input?: { Body?: unknown } }) {
      if (command instanceof actual.PutObjectCommand) {
        storedDecks.push(String(command.input?.Body));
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
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { dashTermsDocx } from '../test/fakes/wordQuestionAnswerDocx';
import type { UploadedFile } from '../lib/storage/types';

const OWNER = 42;
const PASS = 7;
const TERM_LAYOUT = { 'rescue-rule': 'term-definition' };

function heldWordFile(): UploadedFile {
  const buffer = dashTermsDocx(3);
  return {
    fieldname: 'file',
    originalname: 'Biology notes.docx',
    encoding: '7bit',
    mimetype:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    size: buffer.length,
    destination: '',
    filename: 'stored-held-file',
    path: '',
    key: 'held/word',
    buffer,
    stream: null as never,
  };
}

function cardsOf(payload: string) {
  const decks = JSON.parse(payload) as typeof builtDecks;
  return decks.flatMap((deck) =>
    deck.cards.map((card) => [card.name, card.back])
  );
}

const DOCUMENT_CARDS = [1, 2, 3].map((n) => [
  expect.stringContaining(`Term ${n}`),
  expect.stringContaining(`Definition ${n}`),
]);

describe('the name of a deck claimed from a held Word file', () => {
  const environment = { ...process.env };
  let workspaceBase: string;
  let updateUpload: ReturnType<typeof vi.fn>;
  let service: UploadService;

  beforeEach(() => {
    builtDecks.length = 0;
    storedDecks.length = 0;
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'held-names-'));
    delete process.env.SKIP_CREATE_DECK;
    process.env.WORKSPACE_BASE = workspaceBase;
    process.env.SPACES_ENDPOINT = 'https://held-names-storage.invalid';
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'held-names-bucket';
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    updateUpload = vi.fn().mockResolvedValue([]);
    service = new UploadService(
      { update: updateUpload } as unknown as IUploadRepository,
      {} as JobRepository,
      {
        getCardOptions: () => Promise.resolve(null),
        getCardUsage: () =>
          Promise.resolve({ cards_used: 0, month_started_at: new Date() }),
        incrementCardUsage: () => Promise.resolve(3),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps({})
    );
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    process.env = { ...environment };
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  it.each([
    ['a free account', false],
    ['a paying account', true],
  ])(
    'stores the deck under the document name for %s',
    async (_label, paying) => {
      const claimed = await service.convertHeldFileForOwner(
        String(OWNER),
        heldWordFile(),
        paying,
        null,
        'claim',
        TERM_LAYOUT
      );

      expect(claimed).toMatchObject({
        cardCount: 3,
        deckName: 'Biology notes.apkg',
      });
      expect(updateUpload.mock.calls.map((call) => call[1])).toEqual([
        'Biology notes.apkg',
      ]);
      expect(builtDecks.map((deck) => deck.name)).toEqual(['Biology notes']);
      expect(storedDecks.map(cardsOf)).toEqual([DOCUMENT_CARDS]);
    },
    20_000
  );

  it('delivers the deck under the document name for a pass holder', async () => {
    const claimed = await service.convertHeldFileForPass(
      PASS,
      heldWordFile(),
      TERM_LAYOUT,
      'claim'
    );

    expect(claimed).toMatchObject({
      cardCount: 3,
      deckName: 'Biology notes.apkg',
    });
    expect(builtDecks.map((deck) => deck.name)).toEqual(['Biology notes']);
    expect(cardsOf(claimed.apkg.toString())).toEqual(DOCUMENT_CARDS);
  }, 20_000);
});
