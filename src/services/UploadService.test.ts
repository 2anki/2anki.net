import {
  onTestFinished,
  vi,
  type Mock,
  type MockedClass,
  type MockInstance,
} from 'vitest';
import os from 'os';
import fs from 'node:fs';
import path from 'path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import multer from 'multer';
import knex, { Knex } from 'knex';

const debugEmailSendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: debugEmailSendMail }) },
}));

vi.mock('../usecases/uploads/GeneratePackagesUseCase', () => {
  return {
    __esModule: true,
    default: vi.fn(),
  };
});

const mockGenerateDeckInfo = vi.fn();
const mockVisionCreate = vi.fn();
vi.mock('../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../lib/claude/ClaudeService')
  >('../lib/claude/ClaudeService');
  return {
    ...actual,
    generateDeckInfo: (...args: unknown[]) => mockGenerateDeckInfo(...args),
    getAnthropicClient: () =>
      mockVisionCreate.getMockImplementation() == null
        ? actual.getAnthropicClient()
        : { messages: { create: mockVisionCreate } },
  };
});

const creditLedger = vi.hoisted(() => ({
  faked: false,
  purchasedCredits: null as number | null,
}));
vi.mock('../data_layer/createAiCreditReaders', async (importActual) => {
  const actual =
    await importActual<typeof import('../data_layer/createAiCreditReaders')>();
  const fake = (
    await import('../test/fakes/aiBudgetEdge')
  ).fakeAiCreditReadersModule();
  return {
    createAiCreditReaders: (
      ...args: Parameters<typeof actual.createAiCreditReaders>
    ) => {
      const readers = creditLedger.faked
        ? fake.createAiCreditReaders()
        : actual.createAiCreditReaders(...args);
      const purchased = creditLedger.purchasedCredits;
      return purchased == null
        ? readers
        : { ...readers, sumActivePurchasedCredits: async () => purchased };
    },
  };
});

const mockGenerateAiPreview = vi.fn();
vi.mock('../lib/claude/aiPreview', async () => ({
  ...(await vi.importActual<typeof import('../lib/claude/aiPreview')>(
    '../lib/claude/aiPreview'
  )),
  generateAiPreview: (...args: unknown[]) => mockGenerateAiPreview(...args),
}));

vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn().mockResolvedValue([]) },
}));

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../data_layer/createAiGiftReaders', async (importActual) => ({
  ...(await importActual<typeof import('../data_layer/createAiGiftReaders')>()),
  getAiGiftReaders: () => ({
    isEnabled: async () => false,
    findGrant: async () => null,
    giftCostSince: async () => 0,
    now: () => new Date(),
    planSpent: async () => false,
    startGrant: async () => null,
  }),
}));

const mockGetFeatureFlag = vi.fn().mockResolvedValue(false);
vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: (...args: unknown[]) => mockGetFeatureFlag(...args),
}));

function everyFlagOnButThePassFirstTest() {
  mockGetFeatureFlag.mockImplementation((key: unknown) =>
    Promise.resolve(key !== LIMIT_WALL_PASS_FIRST_FLAG)
  );
}

// Owner 42 is in the wall arm of the signed-in wall split, which passes no
// cardLimit, so a test of today's cut to the allowance keeps the split off.
function everyFlagOnButTheSignedInWallSplit() {
  mockGetFeatureFlag.mockImplementation((key: unknown) =>
    Promise.resolve(key !== SIGNED_IN_WALL_SPLIT_FLAG)
  );
}

// A blank location resolves to the working directory, so a conversion that
// writes into its workspace would drop files into the repo root.
let mockWorkspaceLocation = fs.mkdtempSync(
  path.join(os.tmpdir(), 'upload-service-ws-')
);
const repoRootEntriesBefore = new Set(fs.readdirSync(process.cwd()));

afterAll(() => {
  const added = fs
    .readdirSync(process.cwd())
    .filter((entry) => !repoRootEntriesBefore.has(entry));
  expect(added).toEqual([]);
});
let mockWorkspaceId = 'test-ws-id';
let mockFirstApkg: Buffer | null = null;
vi.mock('../lib/parser/WorkSpace', () => {
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return {
        get id() {
          return mockWorkspaceId;
        },
        get location() {
          return mockWorkspaceLocation;
        },
        getFirstAPKG: () => Promise.resolve(mockFirstApkg),
      };
    }),
  };
});

vi.mock('../lib/parser/exporters/CustomExporter', async () => {
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function (
      _deckName: string,
      workspace: string
    ) {
      const exporter = {
        savedApkgPath: null as string | null,
        configure: vi.fn(),
        save: vi.fn(async () => {
          exporter.savedApkgPath = nodePath.join(workspace, 'deck.apkg');
          nodeFs.writeFileSync(exporter.savedApkgPath, Buffer.from('apkg'));
        }),
      };
      return exporter;
    }),
  };
});

const mockStorageDelete = vi.fn().mockResolvedValue(true);
const mockStorageUploadFile = vi.fn().mockResolvedValue(undefined);
const mockStorageUniqify = vi.fn().mockReturnValue('test-key.apkg');
vi.mock('../lib/storage/StorageHandler', () => {
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return {
        delete: mockStorageDelete,
        uploadFile: mockStorageUploadFile,
        uniqify: mockStorageUniqify,
      };
    }),
  };
});

import GeneratePackagesUseCase from '../usecases/uploads/GeneratePackagesUseCase';
import { writePdfImageFallbackMarker } from '../infrastracture/adapters/fileConversion/pdfImageFallbackMarker';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from '../infrastracture/adapters/fileConversion/convertPDFToImages';
import {
  makeNoCardsGeneratedError,
  PhotoToFlashcardsUseCase,
} from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import type { IEventsRepository } from '../data_layer/EventsRepository';
import { EmptyDeckError } from '../usecases/jobs/EmptyDeckError';
import { UploadFileUnavailableError } from '../usecases/uploads/UploadFileUnavailableError';
import { ANKI_PACKAGE_ZIP_MESSAGE } from '../usecases/uploads/isAnkiPackageZip';
import { buildPdfFallbackChoiceSentinel } from '../lib/pdf/pdfFallbackChoice';
import { buildPdfPasswordSentinel } from '../lib/pdf/pdfPasswordSentinel';
import {
  ConversionChildCrashedError,
  createWorkerTerminationError,
  ConversionTimedOutError,
  WORKER_INTERRUPTED_REASON,
} from '../lib/workerTermination';
import {
  CONVERSION_OUT_OF_MEMORY_REASON,
  HTML_NESTED_TOO_DEEPLY_REASON,
  CONVERSION_PROCESS_CRASHED_REASON,
} from '../usecases/jobs/jobFailureReason';
import { AiCreditsExhaustedError } from '../lib/claude/aiSpendGuard';
import { pageNestedTooDeeply } from '../test/fakes/nestedHtml';
import { HtmlNestedTooDeeplyError } from '../lib/parser/htmlTooLargeToParse';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../test/fakes/aiBudgetEdge';
import { jobFailureReasonFromError } from '../usecases/jobs/jobFailureReason';
import { DeckTooLargeError } from '../lib/parser/exporters/DeckTooLargeError';
import CustomExporter from '../lib/parser/exporters/CustomExporter';
import UploadService, {
  resolveUploadWarning,
  walkMediaFiles,
} from './UploadService';
import { anonRecoveryKey } from '../lib/upload/anonymousRecovery';
import { LIMIT_WALL_PASS_FIRST_FLAG } from '../lib/featureFlags/limitWallPassFirst';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';
import type { UploadedFile } from '../lib/storage/types';
import { removeUnclaimedUploads } from '../routes/middleware/removeUnclaimedUploads';
import { resolveSignedInWallArm } from '../lib/upload/signedInWallArm';
import { resolvePassFirstArm } from '../lib/upload/passFirstArm';
import { previewHoldKey } from '../lib/upload/anonymousAiPreview';
import { AiPreviewRateLimiter } from '../lib/upload/aiPreviewRateLimiter';
import { ASYNC_PDF_MIN_BYTES } from '../lib/upload/asyncSlowUploads';
import {
  AiCreditsTrippedWithSalvage,
  CLAUDE_REFUSAL_USER_MESSAGE,
  ClaudeRefusalError,
  DeckInfo,
  EMPTY_CONTENT_UPLOAD_MESSAGE,
  EmptyContentError,
  ImageOnlyContentError,
} from '../lib/claude/ClaudeService';
import { track } from './events/track';
import { setMintedAnonId } from '../lib/User/getOwner';
import { toCardCountBucket } from '../lib/analytics/cardCountBucket';
import { mcpOptionsToCardSettings } from './mcp/mcpOptionsToCardSettings';
import { McpToolsService, type ConvertResult } from './mcp/McpToolsService';
import instrumentedAxios from './observability/instrumentedAxios';
import { handleDropbox } from '../controllers/Upload/helpers/handleDropbox';
import { handleGoogleDrive } from '../controllers/Upload/helpers/handleGoogleDrive';
import type { DeckPersistence } from './mcp/McpDeckPersistence';
import type ApkgPreviewService from './ApkgPreviewService/ApkgPreviewService';
import type DownloadService from './DownloadService';
import type StorageHandler from '../lib/storage/StorageHandler';

const trackMock = track as Mock;
import { IUploadRepository } from '../data_layer/UploadRespository';
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
} from '../test/fakes/jobCompletionDatabase';
import { eachVisitor } from '../test/visitorStates';
import { isPaying } from '../lib/isPaying';
import JobRepository from '../data_layer/JobRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { ISettingsRepository } from '../data_layer/SettingsRepository';
import Uploads from '../data_layer/public/Uploads';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import mammoth from 'mammoth';
import { CENSUS_MAX_DOCX_TEXT_BYTES } from '../infrastracture/adapters/fileConversion/documentStructureCensus';
import {
  wordDocumentInflatingPastItsDeclaredSize,
  wordDocumentWithText,
} from '../test/fakes/chatWordDocuments';
import {
  conversionChildInProcess,
  crashedConversionChild,
  gate,
} from '../test/fakes/conversionChildInProcess';
import { convertDocxToHTMLWithoutImages } from '../infrastracture/adapters/fileConversion/convertDocxToHTML';
import { combineSlidesIntoHTML } from '../lib/pdf/combineSlidesIntoHTML';
import type { SlideUnit } from '../lib/parser/sourceUnits/extractPptxSourceUnits';
import type { IssuedCardGuid } from '../lib/anki/guidLedgerTypes';
import { InMemoryHeldDeckRepository } from '../data_layer/HeldDeckRepository';
import { planHoldKey } from '../usecases/uploads/ClaimHeldDeckUseCase';
import { InMemoryRateLimiter } from '../lib/rateLimit/InMemoryRateLimiter';
import { PythonExitError } from '../lib/anki/buildPythonExitError';
import {
  ANONYMOUS_CARD_CAP,
  MONTHLY_CARD_LIMIT,
  MonthlyLimitError,
} from '../usecases/users/CheckMonthlyCardLimitUseCase';
import { processCardHolds } from '../lib/User/CardHoldLedger';
import { readAiProviderChoicesFromMemory } from '../test/fakes/aiProviderChoices';
import {
  DAMAGED_ZIP_MESSAGE,
  ZIP_PARTLY_RECOVERED_WARNING,
  ZIP_PARTLY_RECOVERED_WARNING_TEXT,
} from '../lib/zip/damagedZipMessage';
import { zipPhotoReadsCappedWarningText } from '../lib/zip/zipPhotoReadsCappedWarning';

const MockGeneratePackagesUseCase = GeneratePackagesUseCase as MockedClass<
  typeof GeneratePackagesUseCase
>;

const cardLimitWall = (used: number) =>
  expect.stringMatching(
    new RegExp(
      `^/limit\\?kind=card_count&used=${used}&limit=100&reset_on=\\d{4}-\\d{2}-01T00%3A00%3A00\\.000Z$`
    )
  );

beforeEach(() => {
  mockGetFeatureFlag.mockClear();
  mockGetFeatureFlag.mockResolvedValue(false);
});

function buildRepository(): IUploadRepository {
  return {
    deleteUpload: (_owner: number, _key: string) => Promise.resolve(1),
    getUploadsByOwner: (_owner: number) => Promise.resolve([] as Uploads[]),
    findByIdAndOwner: (_id: number, _owner: number) => Promise.resolve(null),
    findConnectorDeckByObjectId: (_objectId: string) => Promise.resolve(null),
    findByKey: (_owner: number, _key: string) => Promise.resolve(null),
    findAllByObjectIdAndOwner: (_objectId: string, _owner: number) =>
      Promise.resolve([] as Uploads[]),
    update: (
      _owner: number,
      _filename: string,
      _key: string,
      _size_mb: number,
      _source?: string | null
    ) => Promise.resolve([] as Uploads[]),
    getLastUploadForUser: (_userId: number) => Promise.resolve(null),
    getLastReconvertibleUpload: (_userId: number) => Promise.resolve(null),
    findByOwnerAndDedupeKey: (_owner: number, _dedupeKey: string) =>
      Promise.resolve(null),
    insertNativeDeck: () =>
      Promise.reject(new Error('not implemented')) as Promise<Uploads>,
    insertNotionDeck: vi.fn(),
    insertConvertedDeck: () =>
      Promise.reject(new Error('not implemented')) as Promise<Uploads>,
  };
}

function buildUsersRepo(
  overrides: Partial<UsersRepository> = {}
): UsersRepository {
  return {
    getCardUsage: vi
      .fn()
      .mockResolvedValue({ cards_used: 0, month_started_at: new Date() }),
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
    getCardOptions: vi.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as UsersRepository;
}

function buildRequest(
  overrides: Partial<express.Request> = {}
): express.Request {
  return {
    files: [
      {
        originalname: 'study-notes.zip',
        mimetype: 'application/zip',
        size: 1024,
        path: '/tmp/study-notes.zip',
      },
    ],
    body: {},
    path: '/api/upload/file',
    ...overrides,
  } as unknown as express.Request;
}

function buildResponse(): {
  res: express.Response;
  capturedStatus: () => number;
  capturedJson: () => unknown;
  capturedSend: () => unknown;
} {
  let status = 0;
  let json: unknown = null;
  let sent: unknown = null;

  const jsonFn = vi.fn((body: unknown) => {
    json = body;
    return res; // eslint-disable-line @typescript-eslint/no-use-before-define
  });
  const statusFn = vi.fn((code: number) => {
    status = code;
    return res; // eslint-disable-line @typescript-eslint/no-use-before-define
  });
  const setFn = vi.fn(() => res); // eslint-disable-line @typescript-eslint/no-use-before-define
  const sendFn = vi.fn((body: unknown) => {
    sent = body;
    return res; // eslint-disable-line @typescript-eslint/no-use-before-define
  });
  const contentTypeFn = vi.fn(() => res); // eslint-disable-line @typescript-eslint/no-use-before-define
  const attachmentFn = vi.fn(() => res); // eslint-disable-line @typescript-eslint/no-use-before-define
  const redirectFn = vi.fn(() => res); // eslint-disable-line @typescript-eslint/no-use-before-define

  const res = {
    status: statusFn,
    json: jsonFn,
    set: setFn,
    send: sendFn,
    contentType: contentTypeFn,
    attachment: attachmentFn,
    redirect: redirectFn,
    locals: {},
    headersSent: false,
  } as unknown as express.Response;

  return {
    res,
    capturedStatus: () => status,
    capturedJson: () => json,
    capturedSend: () => sent,
  };
}

async function waitForRestartToSettle(
  db: Knex,
  objectId: string
): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const row = await db('jobs').where({ object_id: objectId }).first();
    if (row == null || JobRepository.TERMINAL_STATUSES.includes(row.status)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`restart of ${objectId} never settled`);
}

describe('UploadService.handleUpload — error paths', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockGenerateAiPreview.mockReset();
    mockGetFeatureFlag.mockResolvedValue(false);
  });

  function anonAiMarkdownRequest(anonId: string): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'notes.md',
          mimetype: 'text/markdown',
          size: 20,
          buffer: Buffer.from('# Heading\n\nSome notes to study'),
        },
      ],
      body: { 'claude-ai-flashcards': 'true' },
      cookies: { anon_id: anonId },
    } as unknown as Partial<express.Request>);
  }

  it('returns an AI preview for an anonymous AI upload with every flag row off', async () => {
    const executeMock = vi.fn().mockResolvedValue({ packages: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute: executeMock } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    mockGetFeatureFlag.mockResolvedValue(false);
    mockGenerateAiPreview.mockResolvedValue([{ front: 'q', back: 'a' }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(anonAiMarkdownRequest('visitor-on'), res);

    expect(mockGenerateAiPreview).toHaveBeenCalledTimes(1);
    expect(capturedJson()).toMatchObject({
      kind: 'ai_preview',
      cards: [{ front: 'q', back: 'a' }],
    });
    // The preview short-circuits the sync/parser path.
    expect(executeMock).not.toHaveBeenCalled();
  });

  it.each([
    ['granted consent', 'granted', 'visitor-ai'],
    ['declined', 'denied', null],
  ])(
    'limits and holds the AI preview under the raw anon id for a visitor who %s, recording ai_preview_shown with the analytics id',
    async (_label, consent, expectedAnonymousId) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      mockGetFeatureFlag.mockResolvedValue(true);
      mockGenerateAiPreview.mockResolvedValue([{ front: 'q', back: 'a' }]);
      const allowSpy = vi.spyOn(AiPreviewRateLimiter.prototype, 'allow');
      const heldDeck = new InMemoryHeldDeckRepository();
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps({ heldDeck })
      );
      const req = anonAiMarkdownRequest('visitor-ai');
      Object.assign(req.cookies, { cookie_consent: consent });
      const { res, capturedJson } = buildResponse();

      await service.handleUpload(req, res);

      expect(capturedJson()).toMatchObject({ kind: 'ai_preview' });
      expect(allowSpy).toHaveBeenCalledWith('visitor-ai', expect.any(String));
      expect(heldDeck.rows[0]).toMatchObject({
        anon_id: previewHoldKey('visitor-ai'),
      });
      expect(trackMock).toHaveBeenCalledWith(
        'ai_preview_shown',
        expect.objectContaining({ anonymousId: expectedAnonymousId })
      );
      allowSpy.mockRestore();
    }
  );

  it('answers a deck-writer crash with its fixed message when the AI preview flag is on but no preview came back', async () => {
    const crash = new PythonExitError('The deck writer stopped.', {
      kind: 'unknown',
      rawOutput: 'Wrote /tmp/ws/Organic Chemistry Week 3.txt',
      code: 0,
    });
    const executeMock = vi.fn().mockRejectedValue(crash);
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute: executeMock } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    mockGetFeatureFlag.mockResolvedValue(true);
    mockGenerateAiPreview.mockResolvedValue([]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(
      anonAiMarkdownRequest('visitor-no-preview'),
      res
    );

    expect(mockGenerateAiPreview).toHaveBeenCalledTimes(1);
    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(capturedStatus()).toBe(500);
    expect(capturedJson()).toEqual({
      code: 'deck_builder_crash',
      message: 'The deck writer stopped.',
    });
    errorSpy.mockRestore();
  });

  it('converts an HTML page nested too deeply to preview the ordinary way', async () => {
    const executeMock = vi.fn().mockResolvedValue({ packages: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute: executeMock } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    mockGetFeatureFlag.mockResolvedValue(true);
    mockGenerateAiPreview.mockResolvedValue([{ front: 'q', back: 'a' }]);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const page = Buffer.from(pageNestedTooDeeply());
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(
      buildRequest({
        files: [
          {
            originalname: 'notes.html',
            mimetype: 'text/html',
            size: page.length,
            buffer: page,
          },
        ],
        body: { 'claude-ai-flashcards': 'true' },
        cookies: { anon_id: 'visitor-nested' },
      } as unknown as Partial<express.Request>),
      res
    );

    expect(mockGenerateAiPreview).not.toHaveBeenCalled();
    expect(capturedJson()).not.toMatchObject({ kind: 'ai_preview' });
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  it('does not run the AI preview when the request carries a pass token that did not validate', async () => {
    const executeMock = vi.fn().mockResolvedValue({ packages: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute: executeMock } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    mockGetFeatureFlag.mockResolvedValue(true);
    mockGenerateAiPreview.mockResolvedValue([{ front: 'q', back: 'a' }]);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = anonAiMarkdownRequest('visitor-stale-pass');
    (req as unknown as { headers: Record<string, string> }).headers = {
      'x-pass-token': 'cs_expired',
    };
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(mockGenerateAiPreview).not.toHaveBeenCalled();
    expect(capturedJson()).not.toMatchObject({ kind: 'ai_preview' });
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'a visitor who granted consent',
      { cookies: { anon_id: 'anon-upload-1', cookie_consent: 'granted' } },
      'anon-upload-1',
    ],
    [
      'a visitor outside the EEA with no choice stored',
      { cookies: { anon_id: 'anon-upload-1' }, ip: '8.8.8.8' },
      'anon-upload-1',
    ],
    [
      'an EEA visitor with no choice stored',
      { cookies: { anon_id: 'anon-upload-1' }, ip: '193.99.144.80' },
      null,
    ],
    [
      'a visitor who declined',
      {
        cookies: { anon_id: 'anon-upload-1', cookie_consent: 'denied' },
        ip: '8.8.8.8',
      },
      null,
    ],
  ])(
    'emits upload_started and conversion_failed with the analytics id allowed for %s',
    async (_label, overrides, expectedAnonymousId) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest(overrides as Partial<express.Request>);
      const { res } = buildResponse();

      await service.handleUpload(req, res);

      expect(trackMock).toHaveBeenCalledWith(
        'upload_started',
        expect.objectContaining({
          anonymousId: expectedAnonymousId,
          userId: null,
        })
      );
      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          anonymousId: expectedAnonymousId,
          props: expect.objectContaining({ reason: 'empty_deck' }),
        })
      );
    }
  );

  it('hands the request id to the package generator so Claude spend lines can be joined back', async () => {
    const executeMock = vi.fn().mockResolvedValue({ packages: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute: executeMock } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();
    res.locals.owner = 42;
    res.locals.requestId = '0f1e2d3c-4b5a-4697-8877-665544332211';

    await service.handleUpload(req, res);

    expect(executeMock).toHaveBeenCalledTimes(1);
    const [, , , , , ownerId, context] = executeMock.mock.calls[0];
    expect(ownerId).toBe(42);
    expect(context).toMatchObject({
      requestId: '0f1e2d3c-4b5a-4697-8877-665544332211',
    });
  });

  it('attaches the saved custom templates for a signed-in upload before generating packages', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({
        settings: { attachCustomTemplates } as unknown as ISettingsRepository,
      })
    );
    const req = buildRequest({
      body: { template: 'custom' },
    } as Partial<express.Request>);
    const { res } = buildResponse();
    res.locals.owner = 42;

    await service.handleUpload(req, res);

    expect(attachCustomTemplates).toHaveBeenCalledWith(
      '42',
      expect.objectContaining({ template: 'custom' })
    );
  });

  it('does not look up templates for anonymous uploads', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({
        settings: { attachCustomTemplates } as unknown as ISettingsRepository,
      })
    );
    const req = buildRequest({
      body: { template: 'custom' },
    } as Partial<express.Request>);
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(attachCustomTemplates).not.toHaveBeenCalled();
  });

  it('attributes source=dropbox when the request lands on the dropbox path with no explicit source', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      path: '/api/upload/dropbox',
    } as Partial<express.Request>);
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'upload_started',
      expect.objectContaining({
        props: expect.objectContaining({ source: 'dropbox' }),
      })
    );
  });

  it.each([
    [
      'a file dragged onto the home page',
      { upload_page: 'home', file_input: 'drag' },
      { upload_page: 'home', file_input: 'drag' },
    ],
    [
      'a file chosen on /upload',
      { upload_page: 'upload', file_input: 'choose' },
      { upload_page: 'upload', file_input: 'choose' },
    ],
  ])(
    'records the page and how the file arrived on upload_started for %s',
    async (_label, body, expected) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({ body } as Partial<express.Request>);
      const { res } = buildResponse();

      await service.handleUpload(req, res);

      const started = trackMock.mock.calls.find(
        (call) => call[0] === 'upload_started'
      );
      expect(started?.[1].props).toMatchObject(expected);
    }
  );

  it('leaves the page and file input off upload_started when an app or connector upload sends neither', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      body: { source: 'app' },
    } as Partial<express.Request>);
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    const started = trackMock.mock.calls.find(
      (call) => call[0] === 'upload_started'
    );
    expect(started?.[1].props).toMatchObject({ source: 'app' });
    expect(started?.[1].props).not.toHaveProperty('upload_page');
    expect(started?.[1].props).not.toHaveProperty('file_input');
  });

  it('returns 400 JSON with empty_export code, spec copy and docs link when no packages are produced', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as {
      code: string;
      message: string;
      filename: string;
      docsLink: string;
    };
    expect(body.code).toBe('empty_export');
    expect(typeof body.message).toBe('string');
    expect(body.message).not.toMatch(/rules/i);
    expect(body.message).not.toMatch(/valid toggle/i);
    expect(body.message).not.toMatch(/<[a-z]/i);
    expect(body.message).toBe(
      'No cards were found in this file. Most files need a toggle-list (Notion) or a question/answer pair to become cards. See common problems for the formats that work.'
    );
    expect(body.filename).toBe('study-notes.zip');
    expect(body.docsLink).toBe('/documentation/help/common-problems');
  });

  it('carries the worker empty_reason onto conversion_failed and the 400 body', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ packages: [], emptyReason: 'all_filtered' }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { anon_id: 'anon-filtered' },
    } as Partial<express.Request>);
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'empty_deck',
          empty_reason: 'all_filtered',
        }),
      })
    );
    const body = capturedJson() as { empty_reason: string };
    expect(body.empty_reason).toBe('all_filtered');
  });

  it('records a build of zero-card packages as one empty-deck failure', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ packages: [], emptyReason: 'no_toggles' }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { anon_id: 'anon-once' },
    } as Partial<express.Request>);
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'conversion_failed')
    ).toEqual([
      [
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({
            reason: 'empty_deck',
            empty_reason: 'no_toggles',
            rescue_offered: [],
          }),
        }),
      ],
    ]);
  });

  it('falls back to unknown empty_reason when the worker classified nothing', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'empty_deck',
          empty_reason: 'unknown',
        }),
      })
    );
    const body = capturedJson() as { empty_reason: string };
    expect(body.empty_reason).toBe('unknown');
  });

  it('returns image_only_no_text with a Photo to Deck link when an image-only upload yields 0 cards', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'lecture-page.png',
          mimetype: 'image/png',
          size: 2048,
          path: '/tmp/lecture-page.png',
        } as unknown as Express.Multer.File,
      ],
      cookies: { anon_id: 'anon-image-only', cookie_consent: 'granted' },
    } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as {
      code: string;
      message: string;
      filename: string;
      photoToDeckUrl: string;
    };
    expect(body.code).toBe('image_only_no_text');
    expect(body.photoToDeckUrl).toBe('/photo-to-deck');
    expect(body.filename).toBe('lecture-page.png');
    expect(body.message).toMatch(/Photo to Deck/);
    expect(trackMock).toHaveBeenCalledWith(
      'image_only_no_text_shown',
      expect.objectContaining({
        anonymousId: 'anon-image-only',
        props: expect.objectContaining({ source: 'upload' }),
      })
    );
  });

  it('keeps the plain empty_export state for a non-image file that yields 0 cards', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as { code: string };
    expect(body.code).toBe('empty_export');
    expect(trackMock).not.toHaveBeenCalledWith(
      'image_only_no_text_shown',
      expect.anything()
    );
  });

  it('tells the user what it read when a text document yields 0 cards', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const html =
      '<h1>Cell biology</h1><p>The nucleus holds DNA.</p><ul><li>one</li><li>two</li></ul>';
    const req = buildRequest({
      files: [
        {
          originalname: 'notes.html',
          mimetype: 'text/html',
          size: html.length,
          buffer: Buffer.from(html, 'utf8'),
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toMatchObject({
      code: 'empty_export',
      reading: {
        kind: 'document',
        words: 8,
        headings: 1,
        listItems: 2,
        tables: 0,
        toggles: 0,
        images: 0,
      },
    });
  });

  it('offers the rescue candidates the worker found on the empty response', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [],
          emptyReason: 'no_toggles',
          rescueCandidates: [
            { rule: 'heading', cards: 14 },
            { rule: 'bullets', cards: 40 },
          ],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toMatchObject({
      code: 'empty_export',
      empty_reason: 'no_toggles',
      rescue: [
        { rule: 'heading', cards: 14 },
        { rule: 'bullets', cards: 40 },
      ],
    });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          rescue_offered: ['heading', 'bullets'],
        }),
      })
    );
  });

  it('offers no rescue for a multi-file submit, whose offer would describe one file', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [],
          emptyReason: 'no_toggles',
          rescueCandidates: [{ rule: 'heading', cards: 2 }],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        { originalname: 'a.html', mimetype: 'text/html', size: 10 },
        { originalname: 'b.html', mimetype: 'text/html', size: 10 },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedJson()).toMatchObject({ code: 'empty_export', rescue: [] });
  });

  it('routes a zip of nothing but images to Photo to Deck', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const { zipSync, strToU8 } = await import('fflate');
    const zip = Buffer.from(
      zipSync({ 'a.png': strToU8('png'), 'b.jpg': strToU8('jpg') })
    );

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'photos.zip',
          mimetype: 'application/zip',
          size: zip.length,
          buffer: zip,
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toMatchObject({
      code: 'image_only_no_text',
      photoToDeckUrl: '/photo-to-deck',
    });
    expect(trackMock).toHaveBeenCalledWith(
      'image_only_no_text_shown',
      expect.objectContaining({
        props: expect.objectContaining({ container: 'zip' }),
      })
    );
  });

  it.each([
    ['a readable page', { 'a.png': 'png', 'Page abc.html': '<html></html>' }],
    ['a nested zip', { 'a.png': 'png', 'inner.zip': 'PK' }],
    ['an unknown file', { 'a.png': 'png', 'deck.colpkg': 'x' }],
  ])(
    'keeps the plain empty state for a zip of images plus %s',
    async (_label, entries) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const { zipSync, strToU8 } = await import('fflate');
      const zip = Buffer.from(
        zipSync(
          Object.fromEntries(
            Object.entries(entries).map(([name, text]) => [name, strToU8(text)])
          )
        )
      );

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({
        files: [
          {
            originalname: 'mixed.zip',
            mimetype: 'application/zip',
            size: zip.length,
            buffer: zip,
          },
        ],
      } as unknown as Partial<express.Request>);
      const { res, capturedJson } = buildResponse();

      await service.handleUpload(req, res);

      expect(capturedJson()).toMatchObject({
        code: 'empty_export',
        reading: { kind: 'zip', imageFiles: 1 },
      });
    }
  );

  describe('an empty Word upload', () => {
    function emptyWordUpload(docx: Buffer) {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({
        files: [
          {
            originalname: 'notes.docx',
            mimetype:
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: docx.length,
            buffer: docx,
          },
        ],
      } as unknown as Partial<express.Request>);
      return { service, req };
    }

    it('answers empty_export without reading a crafted Word document with mammoth on the server process', async () => {
      crashedConversionChild();
      const convert = vi.spyOn(mammoth, 'convertToHtml');
      onTestFinished(() => convert.mockRestore());
      const { service, req } = emptyWordUpload(
        wordDocumentInflatingPastItsDeclaredSize(CENSUS_MAX_DOCX_TEXT_BYTES + 1)
      );
      const { res, capturedStatus, capturedJson } = buildResponse();

      await service.handleUpload(req, res);

      expect(capturedStatus()).toBe(400);
      expect(capturedJson()).toMatchObject({
        code: 'empty_export',
        reading: null,
      });
      expect(convert).not.toHaveBeenCalled();
    });

    it('reads a normal Word document once, in the conversion child, for the reading and no log census', async () => {
      const { childTasks } = conversionChildInProcess();
      const convert = vi.spyOn(mammoth, 'convertToHtml');
      onTestFinished(() => convert.mockRestore());
      const { service, req } = emptyWordUpload(
        wordDocumentWithText('The nephron filters blood.')
      );
      const { res, capturedJson } = buildResponse();

      await service.handleUpload(req, res);

      expect(capturedJson()).toMatchObject({
        code: 'empty_export',
        reading: { kind: 'document', words: 4 },
      });
      expect(convert).toHaveBeenCalledTimes(1);
      expect(childTasks).toHaveBeenCalledTimes(1);
    });

    it('logs the census of a Word document from a background job that found no cards, in the conversion child', async () => {
      const { childTasks } = conversionChildInProcess();
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      onTestFinished(() => info.mockRestore());
      let jobFailed!: () => void;
      const failed = new Promise<void>((resolve) => {
        jobFailed = resolve;
      });
      const jobRepository = {
        create: vi.fn().mockResolvedValue(undefined),
        updateJobStatus: vi.fn(
          async (_id: string, _owner: unknown, status: string) => {
            if (status === 'failed') jobFailed();
          }
        ),
        findJobById: vi.fn().mockResolvedValue({ id: 7 }),
        deleteJob: vi.fn().mockResolvedValue(undefined),
      } as unknown as JobRepository;
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const docx = wordDocumentWithText('The nephron filters blood.');
      const service = new UploadService(
        { ...buildRepository(), update: vi.fn().mockResolvedValue([]) },
        jobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({
        body: { 'claude-ai-flashcards': 'true' },
        files: [
          {
            originalname: 'notes.docx',
            mimetype:
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: docx.length,
            buffer: docx,
          },
        ],
      } as unknown as Partial<express.Request>);
      const { res } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;
      (res.locals as Record<string, unknown>).subscriber = true;

      await service.handleUpload(req, res);
      await failed;

      await vi.waitFor(() =>
        expect(info).toHaveBeenCalledWith(
          expect.stringMatching(/^ {2}census=\{.*"words":4,.*"paragraphs":1,/)
        )
      );
      expect(childTasks).toHaveBeenCalledTimes(1);
    });

    it('answers a second account with reading null at once, while the first one census holds the Word child, and still reads the first', async () => {
      const firstCensusRunning = gate();
      const { childTasks } = conversionChildInProcess(async (data) => {
        await firstCensusRunning.opened;
        return convertDocxToHTMLWithoutImages(data);
      });
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      onTestFinished(() => info.mockRestore());
      const first = emptyWordUpload(
        wordDocumentWithText('The nephron filters blood.')
      );
      const firstRes = buildResponse();
      (firstRes.res.locals as Record<string, unknown>).owner = 1;
      const firstDone = first.service.handleUpload(first.req, firstRes.res);
      await vi.waitFor(() => expect(childTasks).toHaveBeenCalledTimes(1));

      const second = emptyWordUpload(wordDocumentWithText('Another page.'));
      const secondRes = buildResponse();
      (secondRes.res.locals as Record<string, unknown>).owner = 2;
      await second.service.handleUpload(second.req, secondRes.res);

      expect(secondRes.capturedJson()).toMatchObject({
        code: 'empty_export',
        reading: null,
      });
      expect(info).toHaveBeenCalledWith('[census] skipped a Word document', {
        reason: 'lane_busy',
      });
      firstCensusRunning.open();
      await firstDone;
      expect(firstRes.capturedJson()).toMatchObject({
        code: 'empty_export',
        reading: { kind: 'document', words: 4 },
      });
      expect(childTasks).toHaveBeenCalledTimes(1);
    });
  });

  it('sends reading null when the empty file cannot be read back', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(capturedJson()).toMatchObject({
      code: 'empty_export',
      reading: null,
    });
  });

  it('EmptyDeckError response body contains no HTML tags', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    const body = capturedJson() as { message: string };
    expect(body.message).not.toMatch(/<[a-z]/i);
  });

  it('uses in-memory uploaded file contents for empty-deck diagnostics when no disk path exists', async () => {
    const infoSpy = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({ packages: [] }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({
        files: [
          {
            fieldname: 'files',
            originalname: 'memory-upload.html',
            encoding: '7bit',
            mimetype: 'text/html',
            size: 36,
            buffer: Buffer.from('<details><summary>Q</summary>A</details>'),
          } as Express.Multer.File,
        ],
      });
      const { res, capturedStatus } = buildResponse();

      await service.handleUpload(req, res);

      expect(capturedStatus()).toBe(400);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledWith(
        expect.stringContaining('<details=true')
      );
    } finally {
      infoSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('returns 400 JSON when deck serialization overflows (DeckTooLargeError path)', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new DeckTooLargeError()),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as { message: string };
    expect(typeof body.message).toBe('string');
    expect(body.message).not.toMatch(/<[a-z]/i);
    expect(body.message).not.toMatch(/Invalid string length/i);
    expect(body.message).toMatch(/split/i);
  });

  it('DeckTooLargeError response body contains no stack trace or V8 internals', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new DeckTooLargeError()),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    const body = capturedJson() as { message: string };
    expect(body.message).not.toMatch(/at .*\(/);
    expect(body.message).not.toMatch(/RangeError/);
  });

  it('returns 400 with code docx_processing_failed when convertDocxToHTML throws a docx_parse_failed error', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(
            new Error(
              'docx_parse_failed: Could not find the body element: are you sure this is a docx file?'
            )
          ),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          fieldname: 'files',
          originalname: 'notes.docx',
          mimetype:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 1024,
          path: '/tmp/notes.docx',
          encoding: '7bit',
          destination: '/tmp',
          filename: 'notes.docx',
          buffer: Buffer.alloc(0),
          stream: null,
        } as unknown as Express.Multer.File,
      ],
    });
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as { code: string; message: string };
    expect(body.code).toBe('docx_processing_failed');
    expect(typeof body.message).toBe('string');
    expect(body.message).not.toMatch(/docx_parse_failed/);
  });

  it('answers a sync upload whose worker crashed with the generic 500, never the worker stack', async () => {
    const crash = Object.assign(
      new Error("Cannot read properties of undefined (reading '0')"),
      { name: 'TypeError' }
    );
    crash.stack =
      "TypeError: Cannot read properties of undefined (reading '0')\n" +
      '    at firstCell (/app/src/lib/parser/tables.ts:12:3)';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(crash),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(capturedStatus()).toBe(500);
    expect(capturedJson()).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
    errorSpy.mockRestore();
  });

  const crashCallers: Array<
    [string, Record<string, unknown>, Partial<UsersRepository>, object]
  > = [
    ['a signed-out visitor', {}, {}, {}],
    ['a signed-in free user', { owner: 42 }, {}, {}],
    [
      'a free user over the monthly limit',
      { owner: 42 },
      {
        getCardUsage: vi.fn().mockResolvedValue({
          cards_used: MONTHLY_CARD_LIMIT,
          month_started_at: new Date(),
        }),
      },
      {},
    ],
    ['a paying subscriber', { owner: 42, subscriber: true }, {}, {}],
    [
      'a signed-in pass holder',
      { owner: 42, subscriber: true, passKind: '24h' },
      {},
      {},
    ],
    [
      'a signed-out pass holder',
      { anonymousPassId: 7, subscriber: true, passKind: '24h' },
      {},
      {},
    ],
    ['the iOS app', { owner: 42, subscriber: true }, {}, { source: 'app' }],
    ['the MCP connector', { owner: 42, mcp_auth: true }, {}, {}],
  ];

  it.each(
    crashCallers.flatMap(([who, locals, usage, body]) =>
      (
        [
          ['too-large', 'too_large', 400],
          ['invalid-markup', 'invalid_markup', 400],
          ['unsupported-data-source', 'malformed_notion', 400],
          ['unknown', 'deck_builder_crash', 500],
        ] as const
      ).map(
        ([kind, code, status]) =>
          [who, kind, code, status, locals, usage, body] as const
      )
    )
  )(
    'answers a sync upload from %s whose deck writer crashed with kind %s as code %s, status %s and its own message',
    async (_who, kind, code, status, locals, usage, body) => {
      const crash = new PythonExitError('The deck writer stopped.', {
        kind,
        rawOutput: 'Killed',
        code: 137,
      });
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockRejectedValue(crash),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(usage),
        ...fakeUploadServiceDeps()
      );
      const { res, capturedStatus, capturedJson } = buildResponse();
      Object.assign(res.locals, locals);

      await service.handleUpload(
        buildRequest({ body } as unknown as Partial<express.Request>),
        res
      );

      expect(capturedStatus()).toBe(status);
      expect(capturedJson()).toEqual({
        code,
        message: 'The deck writer stopped.',
      });
      errorSpy.mockRestore();
    }
  );

  it('logs the worker stack when a sync upload fails unexpectedly', async () => {
    const crash = Object.assign(
      new Error("Cannot read properties of undefined (reading '0')"),
      { name: 'TypeError' }
    );
    crash.stack =
      "TypeError: Cannot read properties of undefined (reading '0')\n" +
      '    at firstCell (/app/src/lib/parser/tables.ts:12:3)';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(crash),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    const logged = errorSpy.mock.calls.map((call) => String(call[0]));
    errorSpy.mockRestore();
    expect(logged).toEqual([
      expect.stringContaining(
        'at firstCell (/app/src/lib/parser/tables.ts:12:3)'
      ),
    ]);
  });

  function rejectWithAnkiPackageZip(): void {
    const workerError = new Error(ANKI_PACKAGE_ZIP_MESSAGE);
    workerError.stack =
      `Error: ${ANKI_PACKAGE_ZIP_MESSAGE}\n` +
      '    at getPackagesFromZip (/app/src/usecases/uploads/getPackagesFromZip.ts:630:11)';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(workerError),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  const regularUsage = (): Partial<UsersRepository> => ({});
  const usageOverTheLimit = (): Partial<UsersRepository> => ({
    getCardUsage: vi.fn().mockResolvedValue({
      cards_used: MONTHLY_CARD_LIMIT,
      month_started_at: new Date(),
    }),
  });

  const standardConversion = {};
  const aiConversion = { 'claude-ai-flashcards': 'true' };

  it.each([
    ['a signed-out visitor', {}, regularUsage, standardConversion],
    ['a signed-in free user', { owner: 42 }, regularUsage, standardConversion],
    [
      'a free user over the monthly limit',
      { owner: 42 },
      usageOverTheLimit,
      standardConversion,
    ],
    [
      'a paying subscriber',
      { owner: 42, subscriber: true },
      regularUsage,
      standardConversion,
    ],
    [
      'a signed-in pass holder',
      { owner: 42, subscriber: true, passKind: '24h' },
      regularUsage,
      standardConversion,
    ],
    [
      'a signed-out pass holder',
      { anonymousPassId: 7, subscriber: true, passKind: '24h' },
      regularUsage,
      standardConversion,
    ],
    [
      'a signed-out pass holder converting with AI',
      { anonymousPassId: 7, subscriber: true, passKind: '24h' },
      regularUsage,
      aiConversion,
    ],
  ])(
    'answers an Anki-package zip from %s with its explanation and logs no error',
    async (_who, locals, usage, body) => {
      rejectWithAnkiPackageZip();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(usage()),
        ...fakeUploadServiceDeps()
      );
      const { res, capturedStatus, capturedJson } = buildResponse();
      Object.assign(res.locals, locals);

      await service.handleUpload(
        buildRequest({
          files: [
            {
              originalname: 'export.zip',
              mimetype: 'application/zip',
              size: 20,
              buffer: Buffer.from('PK'),
            },
          ],
          body,
        } as unknown as Partial<express.Request>),
        res
      );

      const errorCalls = errorSpy.mock.calls.length;
      errorSpy.mockRestore();
      expect(errorCalls).toBe(0);
      expect(capturedStatus()).toBe(400);
      expect(capturedJson()).toEqual({
        code: 'unknown',
        message: ANKI_PACKAGE_ZIP_MESSAGE,
      });
      expect(trackMock).not.toHaveBeenCalledWith(
        'conversion_failed',
        expect.anything()
      );
    }
  );

  const ankiPackageZip = {
    originalname: 'export.zip',
    mimetype: 'application/zip',
    size: 20,
    buffer: Buffer.from('PK'),
  };

  it.each([
    [
      'the iOS app',
      { owner: 42, subscriber: true },
      { files: [ankiPackageZip], body: { source: 'app' } },
      [],
    ],
    [
      'a signed-out AI upload',
      {},
      { files: [ankiPackageZip], body: { 'claude-ai-flashcards': 'true' } },
      [],
    ],
    [
      'a signed-out AI upload carrying a pass token that did not validate',
      {},
      {
        files: [ankiPackageZip],
        body: { 'claude-ai-flashcards': 'true' },
        headers: { 'x-pass-token': 'expired-token' },
      },
      [],
    ],
  ])(
    'answers an expected failure from %s without logging an error',
    async (_who, locals, request, flagsRead) => {
      rejectWithAnkiPackageZip();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const { res, capturedStatus, capturedJson } = buildResponse();
      Object.assign(res.locals, locals);

      await service.handleUpload(
        buildRequest(request as unknown as Partial<express.Request>),
        res
      );

      const errorCalls = errorSpy.mock.calls.length;
      errorSpy.mockRestore();
      expect(mockGetFeatureFlag.mock.calls.map(([flag]) => flag)).toEqual(
        expect.arrayContaining(flagsRead)
      );
      expect(mockGenerateAiPreview).not.toHaveBeenCalled();
      expect(errorCalls).toBe(0);
      expect(capturedStatus()).toBe(400);
      expect(capturedJson()).toEqual({
        code: 'unknown',
        message: ANKI_PACKAGE_ZIP_MESSAGE,
      });
    }
  );

  it.each([
    [
      'convert_to_deck',
      (tools: McpToolsService) =>
        tools.convertToDeck(
          { text: 'Some notes to study', filename: 'notes.md' },
          '42',
          { owner: 42 }
        ),
    ],
    [
      'create_deck',
      (tools: McpToolsService) =>
        tools.createDeck(
          [{ front: 'What is ATP?', back: 'The cell energy carrier' }],
          'Biology',
          undefined,
          '42',
          { owner: 42 }
        ),
    ],
  ])(
    'answers an expected failure from the MCP %s tool without logging an error',
    async (_tool, callTool) => {
      rejectWithAnkiPackageZip();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const uploadService = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const tools = new McpToolsService(
        { getJobsByOwner: vi.fn(async () => []) },
        {} as DownloadService,
        {} as ApkgPreviewService,
        (req, res) => uploadService.handleUpload(req, res),
        {} as StorageHandler,
        { persist: vi.fn() } as unknown as DeckPersistence,
        {} as PhotoToFlashcardsUseCase,
        buildUsersRepo(),
        {
          holdForPlan: (owner, file, cardCount, cardOptions, requestId) =>
            uploadService.holdConnectorDeckForPlan(
              owner,
              file,
              cardCount,
              cardOptions,
              requestId
            ),
          hasWaitingHold: (owner) => uploadService.hasConnectorPlanHold(owner),
          holdPartForPlan: async () => null,
        },
        'https://mcp.test'
      );

      const result = await callTool(tools);

      const errorCalls = errorSpy.mock.calls.length;
      errorSpy.mockRestore();
      expect(errorCalls).toBe(0);
      expect(result).toEqual({
        kind: 'error',
        code: 'unknown',
        message: ANKI_PACKAGE_ZIP_MESSAGE,
      });
    }
  );

  describe('for a user who shares files for debugging', () => {
    const PRESERVING = 'Preserving files for debugging...';

    async function uploadSharingFiles(): Promise<{
      infoLines: unknown[][];
      status: number;
      json: unknown;
    }> {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const { res, capturedStatus, capturedJson } = buildResponse();
      Object.assign(res.locals, { owner: 42 });

      await service.handleUpload(
        buildRequest({
          files: [ankiPackageZip],
          body: { 'share-files-for-debugging': 'true' },
        } as unknown as Partial<express.Request>),
        res
      );

      const infoLines = infoSpy.mock.calls;
      infoSpy.mockRestore();
      errorSpy.mockRestore();
      for (const [label, directory] of infoLines) {
        if (label === 'Debug directory:' && typeof directory === 'string') {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      }
      return { infoLines, status: capturedStatus(), json: capturedJson() };
    }

    it('keeps their files for an unexpected failure', async () => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi
            .fn()
            .mockRejectedValue(
              Object.assign(new Error('boom'), { name: 'TypeError' })
            ),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const { infoLines } = await uploadSharingFiles();

      expect(infoLines).toContainEqual([PRESERVING]);
    });

    it('does not keep their files for an Anki-package zip', async () => {
      rejectWithAnkiPackageZip();

      const { infoLines, status, json } = await uploadSharingFiles();

      expect(infoLines).not.toContainEqual([PRESERVING]);
      expect(status).toBe(400);
      expect(json).toEqual({
        code: 'unknown',
        message: ANKI_PACKAGE_ZIP_MESSAGE,
      });
    });
  });

  it('answers an Anki-package zip with no AI preview available from a signed-out AI upload without logging an error', async () => {
    rejectWithAnkiPackageZip();
    mockGetFeatureFlag.mockResolvedValue(true);
    mockGenerateAiPreview.mockResolvedValue([]);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(anonAiMarkdownRequest('visitor-zip'), res);

    const errorCalls = errorSpy.mock.calls.length;
    errorSpy.mockRestore();
    expect(mockGenerateAiPreview).toHaveBeenCalledTimes(1);
    expect(errorCalls).toBe(0);
    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      code: 'unknown',
      message: ANKI_PACKAGE_ZIP_MESSAGE,
    });
  });

  it.each([
    [
      'Dropbox',
      (
        req: express.Request,
        res: express.Response,
        upload: (req: express.Request, res: express.Response) => void
      ) => handleDropbox(req, res, upload),
      {
        files: JSON.stringify([
          {
            bytes: 20,
            id: 'id:export',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/s/export.zip',
            name: 'export.zip',
          },
        ]),
      },
    ],
    [
      'Google Drive',
      (
        req: express.Request,
        res: express.Response,
        upload: (req: express.Request, res: express.Response) => void
      ) => handleGoogleDrive(req, res, upload),
      {
        files: JSON.stringify([
          {
            id: 'export-file-id',
            name: 'export.zip',
            mimeType: 'application/zip',
            sizeBytes: 20,
          },
        ]),
        googleDriveAuth: 'drive-token',
      },
    ],
  ])(
    'answers an Anki-package zip picked from %s without logging an error',
    async (_source, pick, body) => {
      rejectWithAnkiPackageZip();
      const download = vi
        .spyOn(instrumentedAxios, 'get')
        .mockResolvedValue({ data: Buffer.from('PK') } as never);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const { res, capturedStatus, capturedJson } = buildResponse();
      let conversion: Promise<unknown> = Promise.resolve();

      await pick(
        buildRequest({ files: undefined, body } as Partial<express.Request>),
        res,
        (req, uploadRes) => {
          conversion = service.handleUpload(req, uploadRes);
        }
      );
      await conversion;

      const errorCalls = errorSpy.mock.calls.length;
      errorSpy.mockRestore();
      download.mockRestore();
      expect(errorCalls).toBe(0);
      expect(capturedStatus()).toBe(400);
      expect(capturedJson()).toEqual({
        code: 'unknown',
        message: ANKI_PACKAGE_ZIP_MESSAGE,
      });
    }
  );

  it('answers a sync upload whose worker hit a filesystem error with the generic 500, not its path', async () => {
    const crash = Object.assign(
      new Error("ENOENT: no such file or directory, open '/srv/ws/x.html'"),
      { code: 'ENOENT', errno: -2 }
    );
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(crash),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(capturedStatus()).toBe(500);
    expect(capturedJson()).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
    errorSpy.mockRestore();
  });

  it('answers 503 with the retry copy when the pool drain interrupts a sync upload', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(createWorkerTerminationError()),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(503);
    expect(capturedJson()).toEqual({
      code: 'unknown',
      message: WORKER_INTERRUPTED_REASON,
    });
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
  });

  it('answers a sync upload stopped at the run limit with the time-budget code', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new ConversionTimedOutError(1)),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      code: 'worker_timeout',
      message:
        'This conversion took longer than the time budget. Try splitting the file into smaller pieces, or remove very large embedded images.',
    });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'worker_timeout' }),
      })
    );
    errorSpy.mockRestore();
  });

  describe('a sync upload whose conversion process died', () => {
    function crashWith(signal: NodeJS.Signals | null, exitCode: number | null) {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockRejectedValue(
            new ConversionChildCrashedError({
              exitCode,
              signal,
              lastRssBytes: 1_100_000_000,
              reason: 'conversion_process_crashed',
            })
          ),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
    }

    async function upload(request: express.Request = buildRequest()) {
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const response = buildResponse();
      await service.handleUpload(request, response.res);
      return response;
    }

    function uploadOfRealFile(body: Record<string, unknown>) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-report-'));
      const filePath = path.join(dir, 'lecture.pdf');
      fs.writeFileSync(filePath, '%PDF-1.4 crash report');
      return buildRequest({
        body,
        files: [
          {
            originalname: 'lecture.pdf',
            mimetype: 'application/pdf',
            size: 21,
            path: filePath,
          },
        ] as unknown as express.Request['files'],
      });
    }

    function preservedUploadPath(infoSpy: MockInstance): string | null {
      const call = infoSpy.mock.calls.find(
        (args) => args[0] === 'Debug directory:'
      );
      return call == null ? null : path.join(String(call[1]), '0-lecture.pdf');
    }

    let errorSpy: MockInstance;

    beforeEach(() => {
      errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    it('answers an out-of-memory crash as too large to convert in one go', async () => {
      crashWith('SIGABRT', null);

      const { capturedStatus, capturedJson } = await upload();

      expect(capturedStatus()).toBe(400);
      expect(capturedJson()).toEqual({
        code: 'too_large',
        message: CONVERSION_OUT_OF_MEMORY_REASON,
      });
    });

    it('records an out-of-memory crash as its own failure reason', async () => {
      crashWith('SIGABRT', null);

      await upload();

      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({
            reason: 'conversion_out_of_memory',
          }),
        })
      );
    });

    it('logs the crash once, with its signal, exit code and memory', async () => {
      crashWith('SIGABRT', null);

      await upload();

      expect(errorSpy.mock.calls).toEqual([
        [
          '[UploadService] sync upload conversion process crashed',
          {
            exitCode: null,
            signal: 'SIGABRT',
            lastRssBytes: 1_100_000_000,
            outOfMemory: true,
          },
        ],
      ]);
    });

    describe('when the uploader shares files for debugging', () => {
      let infoSpy: MockInstance;

      beforeEach(() => {
        debugEmailSendMail.mockClear();
        vi.stubEnv('NODE_ENV', 'production');
        infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
      });

      afterEach(() => {
        vi.unstubAllEnvs();
        infoSpy.mockRestore();
      });

      it('keeps the upload and emails the crash, then answers with the coded body', async () => {
        crashWith('SIGABRT', null);

        const { capturedStatus, capturedJson } = await upload(
          uploadOfRealFile({ 'share-files-for-debugging': 'true' })
        );

        const preserved = preservedUploadPath(infoSpy);
        expect(preserved).not.toBeNull();
        expect(fs.readFileSync(preserved as string, 'utf8')).toBe(
          '%PDF-1.4 crash report'
        );
        expect(debugEmailSendMail).toHaveBeenCalledTimes(1);
        expect(debugEmailSendMail.mock.calls[0][0]).toMatchObject({
          subject: expect.stringContaining('Conversion process crashed'),
        });
        expect(capturedStatus()).toBe(400);
        expect(capturedJson()).toEqual({
          code: 'too_large',
          message: CONVERSION_OUT_OF_MEMORY_REASON,
        });
      });

      it('neither keeps the upload nor emails the crash without the opt-in', async () => {
        crashWith(null, 137);

        const { capturedStatus, capturedJson } = await upload(
          uploadOfRealFile({})
        );

        expect(preservedUploadPath(infoSpy)).toBeNull();
        expect(debugEmailSendMail).not.toHaveBeenCalled();
        expect(capturedStatus()).toBe(500);
        expect(capturedJson()).toEqual({
          code: 'unknown',
          message: CONVERSION_PROCESS_CRASHED_REASON,
        });
      });
    });

    it('answers any other crash with the retry copy instead of its internals', async () => {
      crashWith(null, 137);

      const { capturedStatus, capturedJson } = await upload();

      expect(capturedStatus()).toBe(500);
      expect(capturedJson()).toEqual({
        code: 'unknown',
        message: CONVERSION_PROCESS_CRASHED_REASON,
      });
    });
  });

  describe.each([
    {
      file: 'Word file',
      message: 'word_document_too_long: 50000000 bytes of body XML',
      name: 'WordDocumentTooLongError',
      reason: 'word_document_too_long',
      code: 'too_large',
      answer: CONVERSION_OUT_OF_MEMORY_REASON,
    },
    {
      file: 'HTML page',
      message:
        'html_too_large_to_parse: over 960000000 bytes of estimated parse heap or 900000 elements',
      name: 'HtmlTooLargeToParseError',
      reason: 'html_too_large_to_parse',
      code: 'too_large',
      answer: CONVERSION_OUT_OF_MEMORY_REASON,
    },
    {
      file: 'HTML page nested too deeply',
      message: 'html_nested_too_deeply: over 1000 levels',
      name: 'HtmlNestedTooDeeplyError',
      reason: 'html_nested_too_deeply',
      code: 'nested_too_deeply',
      answer: HTML_NESTED_TOO_DEEPLY_REASON,
    },
  ])('a sync upload whose $file is refused', (refused) => {
    async function uploadRefused() {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi
            .fn()
            .mockRejectedValue(
              Object.assign(new Error(refused.message), { name: refused.name })
            ),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const response = buildResponse();
      await service.handleUpload(buildRequest(), response.res);
      return response;
    }

    it('answers with the message that says what to change', async () => {
      const { capturedStatus, capturedJson } = await uploadRefused();

      expect(capturedStatus()).toBe(400);
      expect(capturedJson()).toEqual({
        code: refused.code,
        message: refused.answer,
      });
    });

    it('records the refusal under its own failure reason, apart from a real out-of-memory crash', async () => {
      await uploadRefused();

      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({
            reason: refused.reason,
          }),
        })
      );
    });
  });

  it('returns 400 with code pdf_processing_failed when pdf.js rejects the file structure', async () => {
    const invalidPdf = new Error('Invalid PDF structure');
    invalidPdf.name = 'InvalidPDFException';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(invalidPdf),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          fieldname: 'files',
          originalname: 'notes.pdf',
          mimetype: 'application/pdf',
          size: 1024,
          path: '/tmp/notes.pdf',
          encoding: '7bit',
          destination: '/tmp',
          filename: 'notes.pdf',
          buffer: Buffer.alloc(0),
          stream: null,
        } as unknown as Express.Multer.File,
      ],
    });
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as { code: string; message: string };
    expect(body.code).toBe('pdf_processing_failed');
    expect(body.message).not.toMatch(/Invalid PDF structure/);
    expect(body.message).toMatch(/could not read this PDF/);
    // A damaged file is a user-input state, like a pdfinfo failure: it is not
    // a conversion failure for the funnel or a red tile for ops (#4496).
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
  });

  it('asks for the password, without a failure event, when a locked PDF reaches the page images', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(new Error(buildPdfPasswordSentinel('notes.pdf'))),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ aborted: false } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();
    trackMock.mockClear();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      error: 'needs_password',
      reason: 'missing_password',
      filename: 'notes.pdf',
    });
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
  });

  it('answers 409 choose_pdf_mode and records pdf_choice_pending as the only failure reason when a PDF needs the person to choose', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(
          new Error(
            buildPdfFallbackChoiceSentinel({
              reason: 'no_text',
              pageCount: 31,
            })
          )
        ),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ aborted: false } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();
    trackMock.mockClear();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(409);
    expect(capturedJson()).toEqual({
      code: 'choose_pdf_mode',
      reason: 'no_text',
      page_count: 31,
    });
    const failures = trackMock.mock.calls.filter(
      ([name]) => name === 'conversion_failed'
    );
    expect(failures).toHaveLength(1);
    expect(failures[0][1]).toMatchObject({
      props: { reason: 'pdf_choice_pending' },
    });
  });

  it('answers 400 upload_incomplete when the uploaded file is gone and the client is still waiting', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(new UploadFileUnavailableError('notes.zip')),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ aborted: false } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toMatchObject({ code: 'upload_incomplete' });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'upload_incomplete' }),
      })
    );
  });

  it.each([
    ['the request aborted mid-body', { aborted: true }, {}],
    ['the response socket was destroyed', {}, { destroyed: true }],
    ['the response had already ended', {}, { writableEnded: true }],
  ])(
    'records client_left and answers nothing when %s before the file was read',
    async (_shape, reqState, resState) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi
            .fn()
            .mockRejectedValue(new UploadFileUnavailableError('notes.zip')),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest(reqState as Partial<express.Request>);
      const { res, capturedStatus, capturedJson } = buildResponse();
      Object.assign(res, resState);

      await service.handleUpload(req, res);

      expect(capturedStatus()).toBe(0);
      expect(capturedJson()).toBeNull();
      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({ reason: 'client_left' }),
        })
      );
      expect(trackMock).not.toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({ reason: 'upload_incomplete' }),
        })
      );
    }
  );

  it('rejects .apkg upload with 400 and the "already an Anki deck" message before reaching GeneratePackagesUseCase', async () => {
    const executeMock = vi.fn();
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: executeMock,
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'my-deck.apkg',
          mimetype: 'application/octet-stream',
          size: 82138,
          path: '/tmp/abc123',
          fieldname: 'pakker',
          encoding: '7bit',
          destination: '/tmp',
          filename: 'abc123',
          buffer: Buffer.alloc(0),
          stream: null,
          key: '',
        } as unknown as Express.Multer.File,
      ],
    });
    const { res, capturedStatus, capturedSend } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(typeof capturedSend()).toBe('string');
    expect(capturedSend() as string).toContain('already an Anki deck');
    expect(executeMock).not.toHaveBeenCalled();
  });
});

describe('UploadService.handleSyncUpload — card-limit enforcement', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  function mockPackages(
    packages: Array<{
      name: string;
      cardCount: number;
      pdfPageCount?: number;
      guidEntries?: IssuedCardGuid[];
      uploadIdentityStats?: {
        replayed: number;
        issued: number;
        guarded: number;
      };
    }>,
    warnings?: string[]
  ) {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages, warnings }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  function responseWithRedirect() {
    const built = buildResponse();
    let redirectedTo: string | null = null;
    (built.res.redirect as unknown as Mock).mockImplementation(
      (url: string) => {
        redirectedTo = url;
        return built.res;
      }
    );
    return { ...built, redirectedTo: () => redirectedTo };
  }

  it('emits conversion_started before the parser runs on the sync path', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { anon_id: 'anon-sync-start', cookie_consent: 'granted' },
    } as Partial<express.Request>);
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_started',
      expect.objectContaining({
        anonymousId: 'anon-sync-start',
        props: expect.objectContaining({ source: 'upload', mode: 'sync' }),
      })
    );
    const startOrder = trackMock.mock.calls.findIndex(
      (call) => call[0] === 'conversion_started'
    );
    const successOrder = trackMock.mock.calls.findIndex(
      (call) => call[0] === 'conversion_succeeded'
    );
    expect(startOrder).toBeGreaterThanOrEqual(0);
    expect(startOrder).toBeLessThan(successOrder);
  });

  it('tags conversion_succeeded with the PDF page-count bucket on the sync path', async () => {
    mockPackages([{ name: 'deck', cardCount: 12, pdfPageCount: 42 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'lecture.pdf',
          mimetype: 'application/pdf',
          size: 2048,
          path: '/tmp/lecture.pdf',
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({
          input_format: 'pdf',
          card_count_bucket: '3-49',
          page_count_bucket: '21-50',
        }),
      })
    );
  });

  it('omits the PDF page-count bucket when no PDF pages were converted', async () => {
    mockPackages([{ name: 'deck', cardCount: 10 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    const successCall = trackMock.mock.calls.find(
      (call) => call[0] === 'conversion_succeeded'
    );
    expect(successCall).toBeDefined();
    expect(successCall?.[1].props).not.toHaveProperty('page_count_bucket');
  });

  it('marks an MCP conversion as entry mcp so web-only rates can leave it out', async () => {
    mockPackages([{ name: 'deck', cardCount: 10 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).mcp_auth = true;

    await service.handleUpload(req, res);

    const successCall = trackMock.mock.calls.find(
      (call) => call[0] === 'conversion_succeeded'
    );
    expect(successCall?.[1].props).toMatchObject({ entry: 'mcp' });
  });

  it('records an MCP conversion with no anonymous id, since the connector request carries no cookies', async () => {
    mockPackages([{ name: 'deck', cardCount: 10 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      headers: {},
      cookies: {},
    } as Partial<express.Request>);
    const { res } = buildResponse();
    Object.assign(res.locals, { owner: 42, mcp_auth: true });

    await service.handleUpload(req, res);

    for (const name of ['upload_started', 'conversion_succeeded']) {
      expect(trackMock).toHaveBeenCalledWith(
        name,
        expect.objectContaining({ userId: 42, anonymousId: null })
      );
    }
  });

  it('leaves the entry off a browser upload', async () => {
    mockPackages([{ name: 'deck', cardCount: 10 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    const successCall = trackMock.mock.calls.find(
      (call) => call[0] === 'conversion_succeeded'
    );
    expect(successCall?.[1].props).not.toHaveProperty('entry');
  });

  describe('two uploads from one account at the same time', () => {
    let database: Knex;
    let realUsers: UsersRepository;

    beforeEach(async () => {
      database = await createJobCompletionDatabase();
      realUsers = new UsersRepository(database);
    });

    afterEach(async () => {
      await database.destroy();
    });

    it('sends a free upload to the limit wall, unsaved and uncounted, when another process filled the month before the count', async () => {
      mockPackages([{ name: 'deck', cardCount: 60 }]);
      const usersRepo = buildUsersRepo({
        getCardUsage: vi.fn((owner: string | number) =>
          realUsers.getCardUsage(owner)
        ),
        addCardUsageWithinLimit: vi.fn(
          async (owner: string | number, count: number, limit: number) => {
            await realUsers.incrementCardUsage(owner, 50);
            return realUsers.addCardUsageWithinLimit(owner, count, limit);
          }
        ),
      });
      const uploads = buildRepository();
      const saveDeck = vi.spyOn(uploads, 'update');
      const service = new UploadService(
        uploads,
        {} as JobRepository,
        usersRepo,
        ...fakeUploadServiceDeps()
      );
      const { res, capturedSend, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = Number(OWNER);

      await service.handleUpload(buildRequest(), res);

      expect(redirectedTo()).toMatch(
        /^\/limit\?kind=card_count&used=50&limit=100&/
      );
      expect(capturedSend()).toBeNull();
      expect(saveDeck).not.toHaveBeenCalled();
      expect(await cardsUsed(database)).toBe(50);
    });

    it('sends a free partial-arm upload to the limit wall, uncounted, when a parallel upload in this process claimed the room during its build', async () => {
      let parallelHold: ReturnType<typeof processCardHolds.hold> | null = null;
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn(() => {
            parallelHold = processCardHolds.hold(Number(OWNER), 60);
            return Promise.resolve({
              packages: [{ name: 'deck', cardCount: 60 }],
              warnings: undefined,
            });
          }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const usersRepo = buildUsersRepo({
        getCardUsage: vi.fn((owner: string | number) =>
          realUsers.getCardUsage(owner)
        ),
        addCardUsageWithinLimit: vi.fn(
          (owner: string | number, count: number, limit: number) =>
            realUsers.addCardUsageWithinLimit(owner, count, limit)
        ),
      });
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        usersRepo,
        ...fakeUploadServiceDeps()
      );
      const { res, capturedSend, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = Number(OWNER);

      try {
        await service.handleUpload(buildRequest(), res);
      } finally {
        processCardHolds.release(parallelHold);
      }

      expect(redirectedTo()).toMatch(
        /^\/limit\?kind=card_count&used=60&limit=100&/
      );
      expect(capturedSend()).toBeNull();
      expect(usersRepo.addCardUsageWithinLimit).not.toHaveBeenCalled();
      expect(await cardsUsed(database)).toBe(0);
      expect(processCardHolds.heldFor(Number(OWNER))).toBe(0);
    });

    const CARDS_USED = 30;
    const FREE_CARDS_LEFT = MONTHLY_CARD_LIMIT - CARDS_USED;
    const EVEN_OWNER = 8;
    const arms = [
      ['the control arm, an odd user id', Number(OWNER)],
      ['the test arm, an even user id', EVEN_OWNER],
    ] as const;

    interface ServerProcess {
      UploadService: typeof UploadService;
      McpToolsService: typeof McpToolsService;
      GeneratePackages: MockedClass<typeof GeneratePackagesUseCase>;
      cardHolds: typeof processCardHolds;
    }

    const thisProcess: ServerProcess = {
      UploadService,
      McpToolsService,
      GeneratePackages: MockGeneratePackagesUseCase,
      cardHolds: processCardHolds,
    };

    const GATE_TIMEOUT_MS = 1000;
    const BOTH_CALLS_TIMEOUT_MS = 5000;
    const SETUP_MARGIN_MS = 5000;
    function hookTimeoutForScenarios(scenarios: number) {
      return scenarios * BOTH_CALLS_TIMEOUT_MS + SETUP_MARGIN_MS;
    }
    const EVERY_ARM_HOOK_TIMEOUT_MS = hookTimeoutForScenarios(arms.length);
    const ONE_SCENARIO_HOOK_TIMEOUT_MS = hookTimeoutForScenarios(1);

    class CoordinationTimeoutError extends Error {
      name = 'CoordinationTimeoutError';
    }

    function coordinatedRun() {
      let timedOut: CoordinationTimeoutError | undefined;
      async function before<T>(
        timeoutMs: number,
        promise: Promise<T>,
        waitingFor: string
      ) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            timedOut ??= new CoordinationTimeoutError(
              `coordination timeout: ${waitingFor}`
            );
            reject(timedOut);
          }, timeoutMs);
        });
        try {
          return await Promise.race([promise, deadline]);
        } finally {
          clearTimeout(timer);
        }
      }
      return {
        within<T>(promise: Promise<T>, waitingFor: string) {
          return before(GATE_TIMEOUT_MS, promise, waitingFor);
        },
        async both<A, B>(
          first: Promise<A>,
          second: Promise<B>
        ): Promise<[A, B]> {
          const [firstSettled, secondSettled] = await before(
            BOTH_CALLS_TIMEOUT_MS,
            Promise.allSettled([first, second]),
            'both calls never finished'
          );
          if (timedOut !== undefined) {
            throw timedOut;
          }
          if (firstSettled.status === 'rejected') {
            throw firstSettled.reason;
          }
          if (secondSettled.status === 'rejected') {
            throw secondSettled.reason;
          }
          return [firstSettled.value, secondSettled.value];
        },
      };
    }

    type CoordinatedRun = ReturnType<typeof coordinatedRun>;

    async function onAFreshMonth<T>(
      scenario: (users: UsersRepository) => Promise<T>
    ): Promise<T> {
      const month = await createJobCompletionDatabase();
      try {
        await month('users').insert({
          id: EVEN_OWNER,
          email: 'second-learner@example.invalid',
        });
        await month('users').update({ cards_used_this_month: CARDS_USED });
        return await scenario(new UsersRepository(month));
      } finally {
        await month.destroy();
      }
    }

    function outcomeInEachArm<T>(
      scenario: (users: UsersRepository, owner: number) => Promise<T>
    ) {
      const outcomes = new Map<number, T>();
      beforeAll(async () => {
        mockFirstApkg = Buffer.from('fake-apkg');
        mockWorkspaceId = 'test-ws-id';
        for (const [, owner] of arms) {
          outcomes.set(
            owner,
            await onAFreshMonth((users) => scenario(users, owner))
          );
        }
      }, EVERY_ARM_HOOK_TIMEOUT_MS);
      return (owner: number): T => {
        const outcome = outcomes.get(owner);
        if (outcome === undefined) {
          throw new Error(`no outcome recorded for user ${owner}`);
        }
        return outcome;
      };
    }

    function namedPoints(run: CoordinatedRun) {
      const order: string[] = [];
      const points = new Map<
        string,
        { reached: Promise<void>; reach: () => void }
      >();
      const point = (name: string) => {
        const known = points.get(name);
        if (known !== undefined) {
          return known;
        }
        let reach: () => void = () => {};
        const reached = new Promise<void>((resolve) => {
          reach = resolve;
        });
        const created = { reached, reach };
        points.set(name, created);
        return created;
      };
      return {
        order,
        reach(name: string) {
          order.push(name);
          point(name).reach();
        },
        waitFor(name: string) {
          return run.within(point(name).reached, `${name} never happened`);
        },
      };
    }

    function deckCutToTheCardLimit(
      deckCards: number,
      leftOut: number,
      beforeBuilding: (
        files: UploadedFile[],
        cardLimit: number
      ) => Promise<void>
    ) {
      return function () {
        return {
          execute: vi.fn(
            async (...args: Parameters<GeneratePackagesUseCase['execute']>) => {
              const cardLimit = args[6]?.cardLimit ?? deckCards;
              await beforeBuilding(args[1], cardLimit);
              const delivered = Math.min(deckCards, cardLimit);
              return {
                packages: [
                  {
                    name: 'deck',
                    cardCount: delivered,
                    ...(leftOut > 0 ? { cardsLeftOut: leftOut } : {}),
                  },
                ],
                warnings: undefined,
                cardsHeldBack: deckCards - delivered,
              };
            }
          ),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      };
    }

    function connectorIn(
      server: ServerProcess,
      users: UsersRepository,
      heldDeck: InMemoryHeldDeckRepository,
      countWithinLimit: UsersRepository['addCardUsageWithinLimit']
    ) {
      readAiProviderChoicesFromMemory();
      const usersRepo = buildUsersRepo({
        getCardUsage: vi.fn((id: string | number) => users.getCardUsage(id)),
        incrementCardUsage: vi.fn((id: string | number, count: number) =>
          users.incrementCardUsage(id, count)
        ),
        addCardUsageWithinLimit: vi.fn(countWithinLimit),
        giveBackCardUsage: vi.fn((id: string | number, count: number) =>
          users.giveBackCardUsage(id, count)
        ),
      });
      const uploadService = new server.UploadService(
        buildRepository(),
        {} as JobRepository,
        usersRepo,
        ...fakeUploadServiceDeps({ heldDeck })
      );
      return new server.McpToolsService(
        { getJobsByOwner: vi.fn(async () => []) },
        {} as DownloadService,
        {} as ApkgPreviewService,
        (req, res) => uploadService.handleUpload(req, res),
        {} as StorageHandler,
        { persist: vi.fn() } as unknown as DeckPersistence,
        {} as PhotoToFlashcardsUseCase,
        usersRepo,
        {
          holdForPlan: (holder, file, cardCount, cardOptions, requestId) =>
            uploadService.holdConnectorDeckForPlan(
              holder,
              file,
              cardCount,
              cardOptions,
              requestId
            ),
          hasWaitingHold: (holder) =>
            uploadService.hasConnectorPlanHold(holder),
          holdPartForPlan: async () => null,
        },
        'https://mcp.test'
      );
    }

    describe('two overlapping connector calls for a deck bigger than the free cards left', () => {
      const DECK_CARDS = 120;

      const ONE_PROCESS_ORDER = [
        'first built',
        'second built',
        'first released from the build',
        'first reached the count',
        'second released from the build',
        'first released to count',
        'first counts',
        'first counted',
      ];

      async function twoOverlappingConvertToDeckCalls(
        users: UsersRepository,
        owner: number
      ) {
        const run = coordinatedRun();
        const points = namedPoints(run);
        const allowedAtBuild: number[] = [];
        MockGeneratePackagesUseCase.mockImplementation(
          deckCutToTheCardLimit(DECK_CARDS, 0, async (files, cardLimit) => {
            const name = path.parse(files[0].originalname).name;
            allowedAtBuild.push(cardLimit);
            points.reach(`${name} built`);
            await points.waitFor(`${name} released from the build`);
          })
        );
        const countAttempts: number[] = [];
        const heldDeck = new InMemoryHeldDeckRepository();
        const convert = (name: 'first' | 'second') =>
          connectorIn(
            thisProcess,
            users,
            heldDeck,
            async (id, count, limit) => {
              countAttempts.push(count);
              points.reach(`${name} reached the count`);
              await points.waitFor(`${name} released to count`);
              points.reach(`${name} counts`);
              const fits = await users.addCardUsageWithinLimit(
                id,
                count,
                limit
              );
              points.reach(`${name} counted`);
              return fits;
            }
          ).convertToDeck(
            { text: 'Some notes to study', filename: `${name}.md` },
            String(owner),
            { owner }
          );
        const conductor = async () => {
          await points.waitFor('first built');
          await points.waitFor('second built');
          points.reach('first released from the build');
          await points.waitFor('first reached the count');
          points.reach('second released from the build');
          points.reach('first released to count');
        };
        const firstCall = convert('first');
        const secondCall = points
          .waitFor('first built')
          .then(() => convert('second'));
        const results = await run.both(
          firstCall,
          Promise.all([secondCall, conductor()]).then(([result]) => result)
        );
        return {
          order: points.order,
          delivered: results.find((result) => result.kind === 'deck'),
          held: results.find((result) => result.kind === 'held'),
          heldInThisProcess: processCardHolds.heldFor(owner),
          allowedAtBuild,
          countAttempts,
        };
      }

      const outcomeFor = outcomeInEachArm(twoOverlappingConvertToDeckCalls);

      it.each(arms)(
        'holds both calls at the build until both arrive, and lets only the first reach the count after both leave it in %s',
        (_arm, owner) => {
          expect(outcomeFor(owner).order).toEqual(ONE_PROCESS_ORDER);
        }
      );

      it.each(arms)(
        'builds both decks with the free cards left, then lets only one call reach the count in %s',
        (_arm, owner) => {
          const { allowedAtBuild, countAttempts } = outcomeFor(owner);

          expect(allowedAtBuild).toEqual([FREE_CARDS_LEFT, FREE_CARDS_LEFT]);
          expect(countAttempts).toEqual([FREE_CARDS_LEFT]);
        }
      );

      it.each(arms)(
        'delivers the free cards left from one call and holds the other for a plan in %s',
        (_arm, owner) => {
          const { delivered, held, heldInThisProcess } = outcomeFor(owner);

          expect(delivered).toMatchObject({
            cardCount: FREE_CARDS_LEFT,
            cards_held_back: DECK_CARDS - FREE_CARDS_LEFT,
          });
          expect(held).toMatchObject({ kind: 'held', cards_delivered: 0 });
          expect(heldInThisProcess).toBe(0);
        }
      );

      it.each(arms)(
        'reports a held card count to the call that got no cards in %s',
        (_arm, owner) => {
          expect(outcomeFor(owner).held).toMatchObject({
            cards_held_back: expect.any(Number),
          });
        }
      );

      it('tells the test arm whether the held deck fits after the reset', () => {
        expect(outcomeFor(EVEN_OWNER).held).toMatchObject({
          next_step: { fits_free_after_reset: expect.any(Boolean) },
        });
      });

      it('gives the test arm a plan notice for the held deck', () => {
        expect(outcomeFor(EVEN_OWNER).held).toMatchObject({
          plan_notice: expect.any(String),
        });
      });

      it.each(arms)(
        'tells the call that got no cards that all of its deck is held in %s',
        (_arm, owner) => {
          expect(outcomeFor(owner).held).toMatchObject({
            cards_held_back: DECK_CARDS,
          });
        }
      );

      it('says a deck over the free monthly limit will not fit after the reset in the test arm', () => {
        expect(outcomeFor(EVEN_OWNER).held).toMatchObject({
          next_step: { fits_free_after_reset: false },
        });
      });

      it('tells the test arm a deck this size is over the free monthly limit', () => {
        expect(outcomeFor(EVEN_OWNER).held).toMatchObject({
          plan_notice: expect.stringContaining(
            `A deck this size is over the free monthly limit of ${MONTHLY_CARD_LIMIT} cards.`
          ),
        });
      });
    });

    describe('two overlapping connector calls landing in two server processes', () => {
      let otherProcess: ServerProcess;

      beforeAll(async () => {
        mockFirstApkg = Buffer.from('fake-apkg');
        mockWorkspaceId = 'test-ws-id';
        vi.resetModules();
        const [
          uploadModule,
          mcpModule,
          generateModule,
          ledgerModule,
          choicesModule,
        ] = await Promise.all([
          import('./UploadService'),
          import('./mcp/McpToolsService'),
          import('../usecases/uploads/GeneratePackagesUseCase'),
          import('../lib/User/CardHoldLedger'),
          import('../test/fakes/aiProviderChoices'),
        ]);
        choicesModule.readAiProviderChoicesFromMemory();
        otherProcess = {
          UploadService: uploadModule.default,
          McpToolsService: mcpModule.McpToolsService,
          GeneratePackages: generateModule.default as MockedClass<
            typeof GeneratePackagesUseCase
          >,
          cardHolds: ledgerModule.processCardHolds,
        };
        for (const part of [
          'cardHolds',
          'UploadService',
          'McpToolsService',
        ] as const) {
          expect(
            otherProcess[part],
            `the second server process shares ${part} with the first, so both calls run in one module graph`
          ).not.toBe(thisProcess[part]);
        }
      });

      const OVERLAP_ORDER = [
        'first built',
        'first reached the count',
        'second built',
        'second reached the count',
        'first released to count',
        'first counts',
        'first counted',
        'second released to count',
        'second counts',
        'second counted',
      ];

      async function overlappingCallsInTwoProcesses(
        users: UsersRepository,
        owner: number,
        deck: { cards: number; leftOut: number }
      ) {
        const run = coordinatedRun();
        const points = namedPoints(run);
        const countAttempts: number[] = [];
        const heldDeck = new InMemoryHeldDeckRepository();
        for (const server of [thisProcess, otherProcess]) {
          server.GeneratePackages.mockImplementation(
            deckCutToTheCardLimit(deck.cards, deck.leftOut, async (files) => {
              points.reach(`${path.parse(files[0].originalname).name} built`);
            })
          );
        }
        const convertIn = (server: ServerProcess, name: 'first' | 'second') =>
          connectorIn(server, users, heldDeck, async (id, count, limit) => {
            countAttempts.push(count);
            points.reach(`${name} reached the count`);
            await points.waitFor(`${name} released to count`);
            points.reach(`${name} counts`);
            const fits = await users.addCardUsageWithinLimit(id, count, limit);
            points.reach(`${name} counted`);
            return fits;
          }).convertToDeck(
            { text: 'Some notes to study', filename: `${name}.md` },
            String(owner),
            { owner }
          );
        const conductor = async () => {
          await points.waitFor('second reached the count');
          points.reach('first released to count');
          await points.waitFor('first counted');
          points.reach('second released to count');
        };
        const firstCall = convertIn(thisProcess, 'first');
        const secondCall = points
          .waitFor('first reached the count')
          .then(() => convertIn(otherProcess, 'second'));
        const [first, second] = await run.both(
          firstCall,
          Promise.all([secondCall, conductor()]).then(([result]) => result)
        );
        return {
          order: points.order,
          first,
          second,
          delivered: [first, second].find((result) => result.kind === 'deck'),
          held: [first, second].find((result) => result.kind === 'held'),
          wholeDeckHold: heldDeck.rows.find((row) => row.card_count === 0),
          countAttempts,
          cardsUsed: (await users.getCardUsage(owner)).cards_used,
          heldInThisProcess: thisProcess.cardHolds.heldFor(owner),
          heldInOtherProcess: otherProcess.cardHolds.heldFor(owner),
        };
      }

      async function secondCallClaimingAfterTheFirstCounted(
        users: UsersRepository,
        owner: number,
        secondStarts: 'before the first counts' | 'after the first finished'
      ) {
        const deckCards = 120;
        const run = coordinatedRun();
        let secondBuilding: () => void = () => {};
        const secondIsBuilding = new Promise<void>((resolve) => {
          secondBuilding = resolve;
        });
        let firstCounted: () => void = () => {};
        const firstHasCounted = new Promise<void>((resolve) => {
          firstCounted = resolve;
        });
        let builds = 0;
        const waitForTheFirstCountWhenBuildingFirst = async () => {
          builds += 1;
          if (secondStarts === 'before the first counts' && builds === 1) {
            secondBuilding();
            await run.within(
              firstHasCounted,
              'the first call never reached the count'
            );
          }
        };
        for (const server of [thisProcess, otherProcess]) {
          server.GeneratePackages.mockImplementation(
            deckCutToTheCardLimit(
              deckCards,
              0,
              waitForTheFirstCountWhenBuildingFirst
            )
          );
        }
        const countAttempts: number[] = [];
        const heldDeck = new InMemoryHeldDeckRepository();
        const convertIn = (server: ServerProcess, name: 'first' | 'second') =>
          connectorIn(server, users, heldDeck, async (id, count, limit) => {
            countAttempts.push(count);
            const fits = await users.addCardUsageWithinLimit(id, count, limit);
            if (name === 'first') {
              firstCounted();
            }
            return fits;
          }).convertToDeck(
            { text: 'Some notes to study', filename: 'notes.md' },
            String(owner),
            { owner }
          );
        let calls: [Promise<ConvertResult>, Promise<ConvertResult>];
        if (secondStarts === 'before the first counts') {
          const secondCall = convertIn(otherProcess, 'second');
          const firstCall = run
            .within(secondIsBuilding, 'the second call never started building')
            .then(() => convertIn(thisProcess, 'first'));
          calls = [firstCall, secondCall];
        } else {
          const firstCall = convertIn(thisProcess, 'first');
          calls = [
            firstCall,
            firstCall.then(() => convertIn(otherProcess, 'second')),
          ];
        }
        const [first, second] = await run.both(...calls);
        return {
          deckCards,
          first,
          second,
          wholeDeckHold: heldDeck.rows.find((row) => row.card_count === 0),
          countAttempts,
          cardsUsed: (await users.getCardUsage(owner)).cards_used,
        };
      }

      type ClaimOutcome = Awaited<
        ReturnType<typeof secondCallClaimingAfterTheFirstCounted>
      >;

      function overlapInEachArm(deck: { cards: number; leftOut: number }) {
        return outcomeInEachArm((users, owner) =>
          overlappingCallsInTwoProcesses(users, owner, deck)
        );
      }

      describe('a 120-card deck with no lines left out', () => {
        const deck = { cards: 120, leftOut: 0 };
        const outcomeFor = overlapInEachArm(deck);

        it.each(arms)(
          'counts the first call only after the second has read its allowance and reached the count in %s',
          (_arm, owner) => {
            const { order, first, second } = outcomeFor(owner);

            expect(order).toEqual(OVERLAP_ORDER);
            expect(first).toMatchObject({ kind: 'deck' });
            expect(second).toMatchObject({ kind: 'held' });
          }
        );

        it.each(arms)(
          'delivers the free cards left from one call and holds the other for a plan in %s',
          (_arm, owner) => {
            const { delivered, held } = outcomeFor(owner);

            expect(delivered).toMatchObject({
              cardCount: FREE_CARDS_LEFT,
              cards_held_back: deck.cards - FREE_CARDS_LEFT,
            });
            expect(held).toMatchObject({ kind: 'held', cards_delivered: 0 });
          }
        );

        it('lets both calls past their own process claim and counts the month only once', () => {
          const outcome = outcomeFor(Number(OWNER));

          expect(outcome.countAttempts).toEqual([
            FREE_CARDS_LEFT,
            FREE_CARDS_LEFT,
          ]);
          expect(outcome.cardsUsed).toBe(MONTHLY_CARD_LIMIT);
          expect(outcome.heldInThisProcess).toBe(0);
          expect(outcome.heldInOtherProcess).toBe(0);
          expect(outcome.wholeDeckHold).toMatchObject({ card_count: 0 });
        });

        it.each(arms)(
          'reports a held card count to the call refused at the count in %s',
          (_arm, owner) => {
            expect(outcomeFor(owner).held).toMatchObject({
              cards_held_back: expect.any(Number),
            });
          }
        );

        it('records a held card count on the saved plan hold', () => {
          expect(outcomeFor(Number(OWNER)).wholeDeckHold).toMatchObject({
            cards_held_back: expect.any(Number),
          });
        });

        it('tells the test arm whether the held deck fits after the reset', () => {
          expect(outcomeFor(EVEN_OWNER).held).toMatchObject({
            next_step: { fits_free_after_reset: expect.any(Boolean) },
          });
        });

        it.each(arms)(
          'tells the call refused at the count that all of its deck is held in %s',
          (_arm, owner) => {
            expect(outcomeFor(owner).held).toMatchObject({
              cards_held_back: deck.cards,
            });
          }
        );

        it('saves the whole deck for a plan when the count refuses the call', () => {
          expect(outcomeFor(Number(OWNER)).wholeDeckHold).toMatchObject({
            card_count: 0,
            cards_held_back: deck.cards,
          });
        });

        it('says a deck over the free monthly limit will not fit after the reset in the test arm', () => {
          expect(outcomeFor(EVEN_OWNER).held).toMatchObject({
            next_step: { fits_free_after_reset: false },
          });
        });
      });

      describe('a 90-card deck with 20 lines left out for having no answer', () => {
        const deck = { cards: 90, leftOut: 20 };
        const outcomeFor = overlapInEachArm(deck);

        it.each(arms)(
          'counts the first call only after the second has read its allowance and reached the count in %s',
          (_arm, owner) => {
            const { order, first, second } = outcomeFor(owner);

            expect(order).toEqual(OVERLAP_ORDER);
            expect(first).toMatchObject({ kind: 'deck' });
            expect(second).toMatchObject({ kind: 'held' });
          }
        );

        it('tells the call that got cards how many were held back and left out', () => {
          expect(outcomeFor(EVEN_OWNER).delivered).toMatchObject({
            cardCount: FREE_CARDS_LEFT,
            cards_held_back: deck.cards - FREE_CARDS_LEFT,
            cards_left_out: deck.leftOut,
          });
        });

        it.each(arms)(
          'holds the other call for a plan in %s',
          (_arm, owner) => {
            expect(outcomeFor(owner).held).toMatchObject({
              kind: 'held',
              cards_delivered: 0,
            });
          }
        );

        it.each(arms)(
          'reports a held card count to the call refused at the count in %s',
          (_arm, owner) => {
            expect(outcomeFor(owner).held).toMatchObject({
              cards_held_back: expect.any(Number),
            });
          }
        );

        // Open product question, no spec decides it: a held deck with 20 lines
        // left out could report the 90 cards or the 110 lines, so no count is asserted.
        for (const [arm] of arms) {
          it.todo(
            `decide whether the call refused at the count holds 90 or 110 cards in ${arm}`
          );
        }
      });

      describe('a 120-card deck whose second call read its allowance before the first counted', () => {
        let outcome: ClaimOutcome;

        beforeAll(async () => {
          outcome = await onAFreshMonth((users) =>
            secondCallClaimingAfterTheFirstCounted(
              users,
              Number(OWNER),
              'before the first counts'
            )
          );
        }, ONE_SCENARIO_HOOK_TIMEOUT_MS);

        it('delivers the free cards left to the first call, holds the second with none, counts once up to the monthly limit and saves a plan hold', () => {
          expect(outcome.first).toMatchObject({
            kind: 'deck',
            cardCount: FREE_CARDS_LEFT,
          });
          expect(outcome.second).toMatchObject({
            kind: 'held',
            cards_delivered: 0,
          });
          expect(outcome.countAttempts).toEqual([FREE_CARDS_LEFT]);
          expect(outcome.cardsUsed).toBe(MONTHLY_CARD_LIMIT);
          expect(outcome.wholeDeckHold).toMatchObject({ card_count: 0 });
        });

        it('reports a held card count to the second call', () => {
          expect(outcome.second).toMatchObject({
            cards_held_back: expect.any(Number),
          });
        });

        it('records a held card count on the saved plan hold', () => {
          expect(outcome.wholeDeckHold).toMatchObject({
            cards_held_back: expect.any(Number),
          });
        });

        it('tells the second call that all of its deck is held', () => {
          expect(outcome.second).toMatchObject({
            cards_held_back: outcome.deckCards,
          });
        });

        it('saves the whole deck for a plan when the second call is held', () => {
          expect(outcome.wholeDeckHold).toMatchObject({
            card_count: 0,
            cards_held_back: outcome.deckCards,
          });
        });
      });

      describe('a 120-card deck whose second call starts after the first finished', () => {
        let outcome: ClaimOutcome;

        beforeAll(async () => {
          outcome = await onAFreshMonth((users) =>
            secondCallClaimingAfterTheFirstCounted(
              users,
              Number(OWNER),
              'after the first finished'
            )
          );
        }, ONE_SCENARIO_HOOK_TIMEOUT_MS);

        it('tells the second call that all of its deck is held', () => {
          expect(outcome.second).toMatchObject({
            kind: 'held',
            cards_held_back: outcome.deckCards,
            cards_delivered: 0,
          });
          expect(outcome.countAttempts).toEqual([FREE_CARDS_LEFT]);
          expect(outcome.wholeDeckHold).toMatchObject({ card_count: 0 });
        });

        it('saves the whole deck for a plan', () => {
          expect(outcome.wholeDeckHold).toMatchObject({
            card_count: 0,
            cards_held_back: outcome.deckCards,
          });
        });
      });
    });

    function serviceCountingOnRealUsage() {
      const uploads = buildRepository();
      const removeSavedDeck = vi.spyOn(uploads, 'deleteUpload');
      const usersRepo = buildUsersRepo({
        getCardUsage: vi.fn((owner: string | number) =>
          realUsers.getCardUsage(owner)
        ),
        incrementCardUsage: vi.fn((owner: string | number, count: number) =>
          realUsers.incrementCardUsage(owner, count)
        ),
        addCardUsageWithinLimit: vi.fn(
          (owner: string | number, count: number, limit: number) =>
            realUsers.addCardUsageWithinLimit(owner, count, limit)
        ),
        giveBackCardUsage: vi.fn((owner: string | number, count: number) =>
          realUsers.giveBackCardUsage(owner, count)
        ),
      });
      const service = new UploadService(
        uploads,
        {} as JobRepository,
        usersRepo,
        ...fakeUploadServiceDeps()
      );
      return { service, removeSavedDeck };
    }

    it.each([
      ['free', {}],
      ['paying', { patreon: true }],
    ])(
      'gives a %s account its cards back and removes the saved copy when the deck cannot be sent',
      async (_label, locals) => {
        mockPackages([{ name: 'deck', cardCount: 10 }]);
        await database('users')
          .where({ id: Number(OWNER) })
          .update({ cards_used_this_month: 30 });
        mockStorageDelete.mockClear();
        const { service, removeSavedDeck } = serviceCountingOnRealUsage();
        const { res } = buildResponse();
        Object.assign(res.locals, locals, { owner: Number(OWNER) });
        (res.attachment as unknown as Mock).mockImplementation(() => {
          throw new Error('response closed');
        });

        await service.handleUpload(buildRequest(), res);

        expect(await cardsUsed(database)).toBe(30);
        expect(removeSavedDeck).toHaveBeenCalledWith(
          Number(OWNER),
          'test-key.apkg'
        );
        expect(mockStorageDelete).toHaveBeenCalledWith('test-key.apkg');
      }
    );

    it('gives a free account its cards back when a batch of decks cannot be sent', async () => {
      mockPackages([
        { name: 'first', cardCount: 10 },
        { name: 'second', cardCount: 5 },
      ]);
      await database('users')
        .where({ id: Number(OWNER) })
        .update({ cards_used_this_month: 30 });
      const { service } = serviceCountingOnRealUsage();
      const { res } = buildResponse();
      (res.locals as Record<string, unknown>).owner = Number(OWNER);
      (res.json as unknown as Mock).mockImplementationOnce(() => {
        throw new Error('response closed');
      });

      await service.handleUpload(buildRequest(), res);

      expect(await cardsUsed(database)).toBe(30);
    });

    const eachSignedIn = eachVisitor({
      'signed-out':
        'unreachable: no account, so nothing is counted against a month',
    });

    eachSignedIn(
      'keeps %s within what the account may receive when two 60-card uploads overlap',
      async (_name, state) => {
        mockPackages([{ name: 'deck', cardCount: 60 }]);
        await database('users')
          .where({ id: Number(OWNER) })
          .update({
            cards_used_this_month: state.cardsUsedThisMonth,
            disposable_email: state.user?.disposable_email === true,
          });
        const usersRepo = buildUsersRepo({
          getCardUsage: vi.fn((owner: string | number) =>
            realUsers.getCardUsage(owner)
          ),
          incrementCardUsage: vi.fn((owner: string | number, count: number) =>
            realUsers.incrementCardUsage(owner, count)
          ),
          addCardUsageWithinLimit: vi.fn(
            (owner: string | number, count: number, limit: number) =>
              realUsers.addCardUsageWithinLimit(owner, count, limit)
          ),
        });
        const service = new UploadService(
          buildRepository(),
          {} as JobRepository,
          usersRepo,
          ...fakeUploadServiceDeps()
        );
        const uploads = [responseWithRedirect(), responseWithRedirect()];
        for (const { res } of uploads) {
          Object.assign(res.locals, state.locals, { owner: Number(OWNER) });
        }

        await Promise.all(
          uploads.map(({ res }) => service.handleUpload(buildRequest(), res))
        );

        const delivered = uploads.filter(
          ({ capturedSend }) => capturedSend() != null
        ).length;
        const used = await cardsUsed(database);
        if (isPaying(state.locals)) {
          expect(delivered).toBe(2);
          expect(used).toBe(state.cardsUsedThisMonth + 120);
        } else {
          expect(delivered).toBeLessThanOrEqual(1);
          expect(used).toBe(state.cardsUsedThisMonth + 60 * delivered);
          expect(used).toBeLessThanOrEqual(MONTHLY_CARD_LIMIT);
        }
      }
    );
  });

  it('redirects a logged-in free user over the monthly limit to the card limit wall with their usage and does not send the deck', async () => {
    mockPackages([{ name: 'deck', cardCount: 30 }]);
    const usersRepo = buildUsersRepo({
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 80, month_started_at: new Date() }),
    });
    const incrementSpy = usersRepo.incrementCardUsage as Mock;

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedSend, redirectedTo } = responseWithRedirect();
    (res.locals as Record<string, unknown>).owner = 42;

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T09:00:00Z'));
    await service.handleUpload(req, res).finally(() => vi.useRealTimers());

    expect(redirectedTo()).toBe(
      '/limit?kind=card_count&used=80&limit=100&reset_on=2026-12-01T00%3A00%3A00.000Z'
    );
    expect(capturedSend()).toBeNull();
    expect(incrementSpy).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({
          reason: 'monthly_limit',
          source: 'upload',
        }),
      })
    );
    expect(trackMock).toHaveBeenCalledWith(
      'paywall_shown',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({
          kind: 'card_count',
          source: 'upload',
        }),
      })
    );
  });

  it('re-keys the guid ledger through reissue when block-id identity is on', async () => {
    const guidEntries = [
      { blockId: 'block-a', sourcePageId: 'page-1', guid: 'block-guid-a' },
    ];
    mockPackages([{ name: 'deck', cardCount: 1, guidEntries }]);
    const guidLedger = {
      getAllForOwner: vi.fn().mockResolvedValue({ 'block-a': 'old-guid' }),
      getUploadIdentityForOwner: vi.fn().mockResolvedValue({}),
      record: vi.fn().mockResolvedValue(undefined),
      reissue: vi.fn().mockResolvedValue(undefined),
    };

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest({
      body: { 'block-id-identity': 'true' },
    } as Partial<express.Request>);
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(guidLedger.reissue).toHaveBeenCalledWith(42, guidEntries);
    expect(guidLedger.record).not.toHaveBeenCalled();
  });

  it('merges upload identity rows and records Notion rows separately', async () => {
    const notionEntry = {
      blockId: 'block-a',
      sourcePageId: 'page-1',
      guid: 'content-guid-a',
    };
    const uploadEntry = {
      blockId: 'u:front-key',
      sourcePageId: 'hash:fingerprint',
      guid: 'upload-guid',
    };
    mockPackages([
      { name: 'deck', cardCount: 2, guidEntries: [notionEntry, uploadEntry] },
    ]);
    const guidLedger = {
      getAllForOwner: vi.fn().mockResolvedValue({}),
      getUploadIdentityForOwner: vi.fn().mockResolvedValue({}),
      record: vi.fn().mockResolvedValue(undefined),
      reissue: vi.fn().mockResolvedValue(undefined),
    };

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(guidLedger.record).toHaveBeenCalledWith(42, [notionEntry]);
    expect(guidLedger.reissue).toHaveBeenCalledWith(42, [uploadEntry]);
  });

  it('pins new guids through the insert-only record path by default', async () => {
    const guidEntries = [
      { blockId: 'block-a', sourcePageId: 'page-1', guid: 'content-guid-a' },
    ];
    mockPackages([{ name: 'deck', cardCount: 1, guidEntries }]);
    const guidLedger = {
      getAllForOwner: vi.fn().mockResolvedValue({}),
      getUploadIdentityForOwner: vi.fn().mockResolvedValue({}),
      record: vi.fn().mockResolvedValue(undefined),
      reissue: vi.fn().mockResolvedValue(undefined),
    };

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(guidLedger.record).toHaveBeenCalledWith(42, guidEntries);
    expect(guidLedger.reissue).not.toHaveBeenCalled();
  });

  it('emits upload_identity_replayed with the summed counts for a signed-in upload', async () => {
    mockPackages([
      {
        name: 'deck',
        cardCount: 3,
        uploadIdentityStats: { replayed: 1, issued: 2, guarded: 0 },
      },
      {
        name: 'deck-2',
        cardCount: 1,
        uploadIdentityStats: { replayed: 0, issued: 1, guarded: 1 },
      },
    ]);
    const guidLedger = {
      getAllForOwner: vi.fn().mockResolvedValue({}),
      getUploadIdentityForOwner: vi
        .fn()
        .mockResolvedValue({ 'u:abc': { guid: 'g', sourcePageId: 'h:f' } }),
      record: vi.fn().mockResolvedValue(undefined),
      reissue: vi.fn().mockResolvedValue(undefined),
    };

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(guidLedger.getUploadIdentityForOwner).toHaveBeenCalledWith(42);
    expect(trackMock).toHaveBeenCalledWith('upload_identity_replayed', {
      userId: 42,
      props: { replayed: 1, issued: 3, guarded: 1 },
    });
  });

  it('does not emit upload_identity_replayed when no package carries identity stats', async () => {
    mockPackages([{ name: 'deck', cardCount: 3 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(trackMock).not.toHaveBeenCalledWith(
      'upload_identity_replayed',
      expect.anything()
    );
  });

  it('sends the deck and increments card usage for a logged-in free user under the limit', async () => {
    mockPackages([{ name: 'deck', cardCount: 30 }]);
    const usersRepo = buildUsersRepo({
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 10, month_started_at: new Date() }),
    });
    const incrementSpy = usersRepo.incrementCardUsage as Mock;

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedSend } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).not.toBeNull();
    expect(incrementSpy).toHaveBeenCalledWith(42, 30);
  });

  it('redirects an anonymous conversion over 21 cards to /limit?kind=anonymous with the card count and does not send the deck', async () => {
    mockPackages([{ name: 'deck', cardCount: 22 }]);
    const usersRepo = buildUsersRepo();
    const incrementSpy = usersRepo.incrementCardUsage as Mock;

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await service.handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=22');
    expect(capturedSend()).toBeNull();
    expect(incrementSpy).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        userId: null,
        anonymousId: null,
        props: expect.objectContaining({
          reason: 'anonymous_cap',
          source: 'upload',
        }),
      })
    );
    expect(trackMock).toHaveBeenCalledWith(
      'paywall_shown',
      expect.objectContaining({
        userId: null,
        anonymousId: null,
        props: expect.objectContaining({ kind: 'anonymous', source: 'upload' }),
      })
    );
  });

  it.each([
    [
      'a signed-in free user over the month who declined',
      42,
      22,
      { cookies: { anon_id: 'anon-wall', cookie_consent: 'denied' } },
      null,
      {
        reason: 'monthly_limit',
        kind: 'card_count',
        wall: cardLimitWall(90),
      },
    ],
    [
      'a signed-in free user over the month who granted consent',
      42,
      22,
      { cookies: { anon_id: 'anon-wall', cookie_consent: 'granted' } },
      'anon-wall',
      {
        reason: 'monthly_limit',
        kind: 'card_count',
        wall: cardLimitWall(90),
      },
    ],
    [
      'a signed-out visitor over the cap who declined',
      null,
      22,
      {
        cookies: { anon_id: 'anon-wall', cookie_consent: 'denied' },
        ip: '8.8.8.8',
      },
      null,
      {
        reason: 'anonymous_cap',
        kind: 'anonymous',
        wall: '/limit?kind=anonymous&cards=22',
      },
    ],
    [
      'a signed-out EEA visitor over the cap with no choice stored',
      null,
      22,
      { cookies: { anon_id: 'anon-wall' }, ip: '193.99.144.80' },
      null,
      {
        reason: 'anonymous_cap',
        kind: 'anonymous',
        wall: '/limit?kind=anonymous&cards=22',
      },
    ],
    [
      'a signed-out visitor over the cap outside the EEA with no choice stored',
      null,
      22,
      { cookies: { anon_id: 'anon-wall' }, ip: '8.8.8.8' },
      'anon-wall',
      {
        reason: 'anonymous_cap',
        kind: 'anonymous',
        wall: '/limit?kind=anonymous&cards=22',
      },
    ],
    [
      'a signed-out visitor over the cap who granted consent',
      null,
      22,
      { cookies: { anon_id: 'anon-wall', cookie_consent: 'granted' } },
      'anon-wall',
      {
        reason: 'anonymous_cap',
        kind: 'anonymous',
        wall: '/limit?kind=anonymous&cards=22',
      },
    ],
  ])(
    'walls %s, recording conversion_failed and paywall_shown with the analytics id',
    async (
      _label,
      owner,
      cardCount,
      overrides,
      expectedAnonymousId,
      { reason, kind, wall }
    ) => {
      mockPackages([{ name: 'deck', cardCount }]);
      const usersRepo = buildUsersRepo({
        getCardUsage: vi
          .fn()
          .mockResolvedValue({ cards_used: 90, month_started_at: new Date() }),
      });
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        usersRepo,
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest(overrides as Partial<express.Request>);
      const { res, redirectedTo } = responseWithRedirect();
      if (owner != null) {
        (res.locals as Record<string, unknown>).owner = owner;
      }

      await service.handleUpload(req, res);

      expect(redirectedTo()).toEqual(wall);
      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          userId: owner,
          anonymousId: expectedAnonymousId,
          props: expect.objectContaining({ reason }),
        })
      );
      expect(trackMock).toHaveBeenCalledWith(
        'paywall_shown',
        expect.objectContaining({
          userId: owner,
          anonymousId: expectedAnonymousId,
          props: expect.objectContaining({ kind }),
        })
      );
    }
  );

  it('treats a session cookie that resolves to no user as signed out', async () => {
    mockPackages([{ name: 'deck', cardCount: 22 }]);
    const usersRepo = buildUsersRepo();

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { token: 'an-expired-session-token' },
    } as Partial<express.Request>);
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await service.handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=22');
    expect(capturedSend()).toBeNull();
    expect(trackMock).toHaveBeenCalledWith(
      'paywall_shown',
      expect.objectContaining({
        userId: null,
        props: expect.objectContaining({ kind: 'anonymous', source: 'upload' }),
      })
    );
  });

  it('sets X-Dropped-Assets to the summed dropped-image count across packages on a single-deck sync upload', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 12,
              mcqCount: 0,
              mcqSkippedCount: 0,
              droppedImageCount: 2,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith('X-Dropped-Assets', '2');
  });

  it('does not set X-Dropped-Assets when no images were dropped', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Dropped-Assets',
      expect.anything()
    );
  });

  it('flags notion_html_no_folder and persists it when an HTML-only upload drops a local image', async () => {
    const update = vi.fn().mockResolvedValue([] as Uploads[]);
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 12,
              droppedImageCount: 2,
              missingLocalImageCount: 2,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      { ...buildRepository(), update },
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'notes.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/notes.html',
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith(
      'X-Image-Drop-Reason',
      'notion_html_no_folder'
    );
    expect(update).toHaveBeenCalledWith(
      42,
      'deck',
      expect.any(String),
      expect.any(Number),
      null,
      { droppedImageCount: 2, imageDropReason: 'notion_html_no_folder' }
    );
  });

  it('flags plain_text_fallback and persists it when the plain-text fallback drops images', async () => {
    const update = vi.fn().mockResolvedValue([] as Uploads[]);
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 5,
              droppedImageCount: 2,
              missingLocalImageCount: 0,
              plainTextFallbackImageCount: 2,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      { ...buildRepository(), update },
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'notes.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/notes.html',
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith(
      'X-Image-Drop-Reason',
      'plain_text_fallback'
    );
    expect(update).toHaveBeenCalledWith(
      42,
      'deck',
      expect.any(String),
      expect.any(Number),
      null,
      { droppedImageCount: 2, imageDropReason: 'plain_text_fallback' }
    );
  });

  it('keeps the generic guidance when a dropped image on an HTML upload is a remote drop, not a missing local path', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 12,
              droppedImageCount: 1,
              missingLocalImageCount: 0,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'notes.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/notes.html',
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Image-Drop-Reason',
      expect.anything()
    );
  });

  it('does not flag notion_html_no_folder for a zip upload even when a local image is missing', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 12,
              droppedImageCount: 2,
              missingLocalImageCount: 2,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Image-Drop-Reason',
      expect.anything()
    );
  });

  it('sets X-Credits-Used from the request cost on a single-deck sync upload', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);
    const costByRequestId = vi.fn().mockResolvedValue(0.88);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ aiRequestCost: { costByRequestId } })
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).requestId = 'req-abc';

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(costByRequestId).toHaveBeenCalledWith(
      42,
      'req-abc',
      expect.any(Date)
    );
    expect(res.set).toHaveBeenCalledWith('X-Credits-Used', '88');
  });

  it.each([
    ['a zip of notes', 'study-notes.zip', true],
    ['a PDF', 'lecture.pdf', true],
    ['an Anki deck', 'deck.apkg', false],
    ['an XML file', 'export.xml', false],
    ['an epub', 'book.epub', false],
    ['Kindle clippings', 'My Clippings.txt', false],
  ])(
    'says whether Claude could have written %s',
    async (_name, filename, eligible) => {
      mockPackages([{ name: 'deck', cardCount: 12 }]);
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({
        files: [
          {
            originalname: filename,
            mimetype: 'application/octet-stream',
            size: 1024,
            path: `/tmp/${filename}`,
          } as unknown as Express.Multer.File,
        ],
      });
      const { res } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;

      await service.handleUpload(req, res);

      const setCalls = vi.mocked(res.set).mock.calls as unknown[][];
      expect(
        setCalls.some(
          ([name, value]) => name === 'X-Claude-Eligible' && value === '1'
        )
      ).toBe(eligible);
    }
  );

  it('omits X-Credits-Used when the conversion recorded no AI cost', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);
    const costByRequestId = vi.fn().mockResolvedValue(0);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ aiRequestCost: { costByRequestId } })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).requestId = 'req-abc';

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Credits-Used',
      expect.anything()
    );
  });

  it('fails open, still returning the deck, when the cost lookup rejects', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);
    const costByRequestId = vi
      .fn()
      .mockRejectedValue(new Error('metrics unavailable'));

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ aiRequestCost: { costByRequestId } })
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).requestId = 'req-abc';

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).not.toHaveBeenCalledWith(
      'X-Credits-Used',
      expect.anything()
    );
  });

  it('sets X-Expired-Notion-Assets to the summed expired-image count on a single-deck sync upload', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 12,
              mcqCount: 0,
              mcqSkippedCount: 0,
              droppedImageCount: 1,
              expiredNotionImageCount: 1,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith('X-Expired-Notion-Assets', '1');
  });

  it('does not set X-Expired-Notion-Assets when no Notion images expired', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Expired-Notion-Assets',
      expect.anything()
    );
  });

  it('sets X-Empty-Back-Count to the summed empty-back count on a partial single-deck upload', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 9,
              mcqCount: 0,
              mcqSkippedCount: 0,
              emptyBackCount: 3,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedSend } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).not.toBeNull();
    expect(res.set).toHaveBeenCalledWith('X-Empty-Back-Count', '3');
  });

  it.each([
    [6, '6'],
    [0, null],
  ])(
    'sends %s cards with a blank back as X-Blank-Back-Count %s on a single deck',
    async (blankBackCount, header) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({
            packages: [
              {
                name: 'deck',
                cardCount: 6,
                mcqCount: 0,
                mcqSkippedCount: 0,
                emptyBackCount: 0,
                blankBackCount,
              },
            ],
            warnings: [],
          }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest();
      const { res, capturedStatus } = buildResponse();

      await service.handleUpload(req, res);

      expect(capturedStatus()).toBe(200);
      if (header == null) {
        expect(res.set).not.toHaveBeenCalledWith(
          'X-Blank-Back-Count',
          expect.anything()
        );
      } else {
        expect(res.set).toHaveBeenCalledWith('X-Blank-Back-Count', header);
      }
    }
  );

  it('stores the empty-back count on the My decks row of a signed-in upload', async () => {
    const update = vi.fn().mockResolvedValue([] as Uploads[]);
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 9,
              mcqCount: 0,
              mcqSkippedCount: 0,
              emptyBackCount: 3,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      { ...buildRepository(), update },
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(buildRequest(), res);

    expect(capturedStatus()).toBe(200);
    expect(update).toHaveBeenCalledWith(
      42,
      'deck',
      expect.any(String),
      expect.any(Number),
      null,
      { droppedImageCount: 0, imageDropReason: null, emptyBackCount: 3 }
    );
  });

  it.each([
    { from: 'the web', body: {}, source: null },
    { from: 'the iOS/Mac app', body: { source: 'app' }, source: 'app' },
  ])(
    'stores the held-back count on the My decks row of a signed-in upload from $from cut at the card limit',
    async ({ body, source }) => {
      const update = vi.fn().mockResolvedValue([] as Uploads[]);
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({
            packages: [
              { name: 'deck', cardCount: 9, mcqCount: 0, mcqSkippedCount: 0 },
            ],
            warnings: [],
            cardsHeldBack: 4,
          }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const service = new UploadService(
        { ...buildRepository(), update },
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const { res } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;

      await service.handleUpload(
        buildRequest({ body } as Partial<express.Request>),
        res
      );

      expect(update).toHaveBeenCalledWith(
        42,
        'deck',
        expect.any(String),
        expect.any(Number),
        source,
        { droppedImageCount: 0, imageDropReason: null, cardsHeldBack: 4 }
      );
    }
  );

  it.each([
    { notionEmptyBackCount: 3, expected: 'notion' },
    { notionEmptyBackCount: 1, expected: undefined },
  ])(
    'marks the empty backs as Notion toggles only when all $notionEmptyBackCount of 3 were',
    async ({ notionEmptyBackCount, expected }) => {
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({
            packages: [
              {
                name: 'deck',
                cardCount: 9,
                mcqCount: 0,
                mcqSkippedCount: 0,
                emptyBackCount: 3,
                notionEmptyBackCount,
              },
            ],
            warnings: [],
          }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });

      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const { res } = buildResponse();

      await service.handleUpload(buildRequest(), res);

      const sourceCall = (res.set as Mock).mock.calls.find(
        ([name]) => name === 'X-Empty-Back-Source'
      );
      expect(sourceCall?.[1]).toBe(expected);
      if (expected != null) {
        expect(res.set).toHaveBeenCalledWith(
          'Access-Control-Expose-Headers',
          expect.stringContaining('X-Empty-Back-Source')
        );
      }
    }
  );

  it('does not set X-Empty-Back-Count when no cards were empty-back', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Empty-Back-Count',
      expect.anything()
    );
  });

  it('sets and exposes X-Cherry-Skipped-Count on a single-deck upload when Cherry-pick left toggles out', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 2,
              mcqCount: 0,
              mcqSkippedCount: 0,
              cherrySkippedCount: 9,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).toHaveBeenCalledWith('X-Cherry-Skipped-Count', '9');
    expect(res.set).toHaveBeenCalledWith(
      'Access-Control-Expose-Headers',
      expect.stringContaining('X-Cherry-Skipped-Count')
    );
  });

  it('does not set X-Cherry-Skipped-Count when Cherry-pick left nothing out', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Cherry-Skipped-Count',
      expect.anything()
    );
  });

  it('sets and exposes X-Folded-Toggle-Count on a single-deck upload with nested toggles folded into backs', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 2,
              mcqCount: 0,
              mcqSkippedCount: 0,
              foldedToggleCount: 12,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).toHaveBeenCalledWith('X-Folded-Toggle-Count', '12');
    expect(res.set).toHaveBeenCalledWith(
      'Access-Control-Expose-Headers',
      expect.stringContaining('X-Folded-Toggle-Count')
    );
  });

  it('does not set X-Folded-Toggle-Count when no nested toggle was folded', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Folded-Toggle-Count',
      expect.anything()
    );
  });

  it('sets X-Structure-Rescued to the shipped rescue rule on a single-deck sync upload', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 8,
              mcqCount: 0,
              mcqSkippedCount: 0,
              inducedRule: { rule: 'heading', outcome: 'rescue_shipped' },
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith('X-Structure-Rescued', 'heading');
  });

  it('does not set X-Structure-Rescued when the rescue was rejected', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'deck',
              cardCount: 8,
              mcqCount: 0,
              mcqSkippedCount: 0,
              inducedRule: { rule: 'bullets', outcome: 'rescue_rejected' },
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Structure-Rescued',
      expect.anything()
    );
  });

  it('does not set X-Structure-Rescued when no rescue ran', async () => {
    mockPackages([{ name: 'deck', cardCount: 12 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.set).not.toHaveBeenCalledWith(
      'X-Structure-Rescued',
      expect.anything()
    );
  });

  it('surfaces a skipped-locked-PDF note on X-Warning when a ZIP entry stays locked', async () => {
    const lockedWarning =
      '2 password-protected PDFs were skipped: Ch1.pdf, Ch2.pdf. Unlock each in Preview or Adobe Reader, save a copy, and upload them on their own.';
    mockPackages([{ name: 'notes.html', cardCount: 12 }], [lockedWarning]);
    const usersRepo = buildUsersRepo();

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith('X-Warning', lockedWarning);
  });

  it('sends the partly recovered zip note with its code so the page can translate it', async () => {
    mockPackages(
      [{ name: 'notes.html', cardCount: 12 }],
      [ZIP_PARTLY_RECOVERED_WARNING]
    );
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(res.set).toHaveBeenCalledWith(
      'X-Warning',
      ZIP_PARTLY_RECOVERED_WARNING_TEXT
    );
    expect(res.set).toHaveBeenCalledWith(
      'X-Warning-Code',
      ZIP_PARTLY_RECOVERED_WARNING
    );
  });

  it('sends the photo read cap note with its code so the page can translate it', async () => {
    const capped = 'zip-photo-reads-capped:month:3:4:2000';
    mockPackages([{ name: 'notes.html', cardCount: 7 }], [capped]);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(res.set).toHaveBeenCalledWith(
      'X-Warning',
      zipPhotoReadsCappedWarningText({
        limit: 'month',
        read: 3,
        notRead: 4,
        cap: 2000,
      })
    );
    expect(res.set).toHaveBeenCalledWith('X-Warning-Code', capped);
  });

  it('keeps the credits code when credits and a partly recovered zip both warn', async () => {
    mockPackages(
      [{ name: 'notes.html', cardCount: 12 }],
      [ZIP_PARTLY_RECOVERED_WARNING, 'ai-credits-exhausted']
    );
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(res.set).toHaveBeenCalledWith(
      'X-Warning-Code',
      'ai-credits-exhausted'
    );
    expect(res.set).not.toHaveBeenCalledWith(
      'X-Warning-Code',
      ZIP_PARTLY_RECOVERED_WARNING
    );
  });

  it('warns on X-Warning when notes in the built package share a guid', async () => {
    const previousLocation = mockWorkspaceLocation;
    mockWorkspaceLocation = fs.mkdtempSync(
      path.join(os.tmpdir(), 'upload-dup-guid-')
    );
    fs.writeFileSync(
      path.join(mockWorkspaceLocation, 'guids.json'),
      JSON.stringify([
        { notionId: null, guid: 'same' },
        { notionId: null, guid: 'same' },
        { notionId: null, guid: 'other' },
      ])
    );
    mockPackages([{ name: 'notes.html', cardCount: 3 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();

    try {
      await service.handleUpload(req, res);
    } finally {
      mockWorkspaceLocation = previousLocation;
    }

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith(
      'X-Warning',
      expect.stringMatching(/^1 card is an exact duplicate/)
    );
  });

  it('sends X-Warning as Latin-1 even when the warning copy carries typographic characters', async () => {
    // Node's setHeader throws ERR_INVALID_CHAR on anything above U+00FF, which
    // 400'd every duplicate-card upload for four hours on 2026-09-25 after an
    // em dash landed in the warning copy. Password warnings pass through
    // verbatim, so they are the easiest way to push such a character in.
    const lockedWarning =
      '1 password-protected PDF was skipped — unlock it and upload again.';
    mockPackages([{ name: 'notes.html', cardCount: 12 }], [lockedWarning]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(res.set).toHaveBeenCalledWith(
      'X-Warning',
      '1 password-protected PDF was skipped - unlock it and upload again.'
    );
  });

  it('tracks upload_duplicate_guids_collapsed with the count when notes share a guid', async () => {
    const previousLocation = mockWorkspaceLocation;
    mockWorkspaceLocation = fs.mkdtempSync(
      path.join(os.tmpdir(), 'upload-dup-guid-track-')
    );
    fs.writeFileSync(
      path.join(mockWorkspaceLocation, 'guids.json'),
      JSON.stringify([
        { notionId: null, guid: 'same' },
        { notionId: null, guid: 'same' },
        { notionId: null, guid: 'other' },
      ])
    );
    mockPackages([{ name: 'notes.html', cardCount: 3 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { anon_id: 'anon-dup-guid-track', cookie_consent: 'granted' },
    } as Partial<express.Request>);
    const { res } = buildResponse();

    try {
      await service.handleUpload(req, res);
    } finally {
      mockWorkspaceLocation = previousLocation;
    }

    expect(trackMock).toHaveBeenCalledWith(
      'upload_duplicate_guids_collapsed',
      expect.objectContaining({
        anonymousId: 'anon-dup-guid-track',
        props: { count: 1 },
      })
    );
  });

  it('does not track upload_duplicate_guids_collapsed when no guid collides', async () => {
    mockPackages([{ name: 'deck', cardCount: 3 }]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).not.toHaveBeenCalledWith(
      'upload_duplicate_guids_collapsed',
      expect.anything()
    );
  });

  it('sends the deck for an anonymous conversion at or under 21 cards without incrementing usage', async () => {
    mockPackages([{ name: 'deck', cardCount: 21 }]);
    const usersRepo = buildUsersRepo();
    const incrementSpy = usersRepo.incrementCardUsage as Mock;

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedSend } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).not.toBeNull();
    expect(incrementSpy).not.toHaveBeenCalled();
  });

  it('returns 400 empty_export instead of a silent empty deck when the single package has 0 cards', async () => {
    mockPackages([{ name: 'deck', cardCount: 0 }]);
    const usersRepo = buildUsersRepo();
    const incrementSpy = usersRepo.incrementCardUsage as Mock;

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedSend, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedSend()).toBeNull();
    const body = capturedJson() as { code: string };
    expect(body.code).toBe('empty_export');
    expect(incrementSpy).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'empty_deck' }),
      })
    );
  });

  it('returns 400 empty_export when every package across a batch has 0 cards', async () => {
    mockPackages([
      { name: 'deck-a', cardCount: 0 },
      { name: 'deck-b', cardCount: 0 },
    ]);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    const body = capturedJson() as { code: string };
    expect(body.code).toBe('empty_export');
  });
});

describe('UploadService.handleSyncUpload — zero-card Claude fallback', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let tmpDir: string;
  let infoSpy: MockInstance;
  let errorSpy: MockInstance;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(
      os.tmpdir(),
      'upload-service-fallback'
    );
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fallback-ws-'));
    mockWorkspaceLocation = tmpDir;
    mockWorkspaceId = 'fallback-ws-id';
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    infoSpy.mockRestore();
    errorSpy.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function zeroCardUseCase() {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  function jobRepositoryWithFailedGate(onFailed?: () => void): JobRepository {
    return {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: vi
        .fn()
        .mockImplementation((_id: string, _owner: string, status: string) => {
          if (status === 'failed') {
            onFailed?.();
          }
          return Promise.resolve(undefined);
        }),
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
      deleteRunningJob: vi.fn().mockResolvedValue(1),
    } as unknown as JobRepository;
  }

  function entitledRequest(
    overrides: Partial<express.Request> = {}
  ): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'lecture.html',
          mimetype: 'text/html',
          size: 4096,
          path: '/tmp/lecture.html',
        } as unknown as Express.Multer.File,
      ],
      ...overrides,
    });
  }

  function entitledResponse() {
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).owner = 42;
    (built.res.locals as Record<string, unknown>).subscriber = true;
    return built;
  }

  it('dispatches an async Claude job with 202 when an entitled user with AI never set gets zero cards', async () => {
    zeroCardUseCase();
    let resolveFailed!: () => void;
    const failed = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const jobRepository = jobRepositoryWithFailedGate(resolveFailed);
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest();
    const { res, capturedStatus, capturedJson } = entitledResponse();

    await service.handleUpload(req, res);
    await failed;

    expect(capturedStatus()).toBe(202);
    expect(capturedJson()).toEqual({ jobId: 'fallback-ws-id' });
    expect(jobRepository.create).toHaveBeenCalledWith(
      'fallback-ws-id',
      '42',
      expect.any(String),
      'claude'
    );
    expect(trackMock).toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({ reason: 'empty_deck' }),
      })
    );
  });

  it('keeps the empty_export error when an entitled user explicitly turned AI off', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest({
      body: { 'claude-ai-flashcards': 'false' },
    } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = entitledResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe('empty_export');
    expect(jobRepository.create).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.anything()
    );
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'empty_deck' }),
      })
    );
  });

  it.each([
    { agreed: 'openai', status: 400, jobs: 0 },
    { agreed: 'anthropic', status: 202, jobs: 1 },
  ])(
    'starts $jobs AI jobs for an empty deck on an Anthropic account when $agreed was agreed',
    async ({ agreed, status, jobs }) => {
      zeroCardUseCase();
      let resolveFailed!: () => void;
      const failed = new Promise<void>((r) => {
        resolveFailed = r;
      });
      const jobRepository = jobRepositoryWithFailedGate(resolveFailed);
      const service = new UploadService(
        buildRepository(),
        jobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = entitledRequest({ body: { 'ai-provider': agreed } });
      const { res, capturedStatus } = entitledResponse();

      await service.handleUpload(req, res);
      if (jobs > 0) await failed;

      expect(capturedStatus()).toBe(status);
      expect(jobRepository.create).toHaveBeenCalledTimes(jobs);
    }
  );

  it('keeps the empty_export error for a signed-in free user who is not entitled', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe('empty_export');
    expect(jobRepository.create).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.anything()
    );
  });

  it('keeps the empty_export error for an anonymous upload', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe('empty_export');
    expect(jobRepository.create).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.anything()
    );
  });

  it('keeps the empty_export error when the entitled upload exceeds the Claude fallback size cap', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest({
      files: [
        {
          originalname: 'huge.html',
          mimetype: 'text/html',
          size: 60 * 1024 * 1024,
          path: '/tmp/huge.html',
        } as unknown as Express.Multer.File,
      ],
    } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = entitledResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe('empty_export');
    expect(jobRepository.create).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.anything()
    );
  });

  it('keeps the image_only_no_text response for an entitled image-only upload and does not fall back to Claude', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest({
      files: [
        {
          originalname: 'slide.png',
          mimetype: 'image/png',
          size: 2048,
          path: '/tmp/slide.png',
        } as unknown as Express.Multer.File,
      ],
    } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = entitledResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe(
      'image_only_no_text'
    );
    expect(jobRepository.create).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.anything()
    );
  });

  function slidesRequest(): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'lecture.pptx',
          mimetype:
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          size: 4096,
          path: '/tmp/lecture.pptx',
        } as unknown as Express.Multer.File,
      ],
    });
  }

  it('converts a PowerPoint from a paying signed-in user in the background', async () => {
    zeroCardUseCase();
    let resolveFailed!: () => void;
    const failed = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const jobRepository = jobRepositoryWithFailedGate(resolveFailed);
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus, capturedJson } = entitledResponse();

    await service.handleUpload(slidesRequest(), res);
    await failed;

    expect(capturedStatus()).toBe(202);
    expect(capturedJson()).toEqual({ jobId: 'fallback-ws-id' });
    expect(jobRepository.create).toHaveBeenCalledWith(
      'fallback-ws-id',
      '42',
      'lecture.pptx',
      'upload'
    );
  });

  it('retries a background PowerPoint with AI when it makes no cards, as the normal path does', async () => {
    zeroCardUseCase();
    let resolveFailed!: () => void;
    const failed = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const jobRepository = jobRepositoryWithFailedGate(resolveFailed);
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedStatus } = entitledResponse();

    await service.handleUpload(slidesRequest(), res);
    await failed;
    await new Promise((r) => setImmediate(r));

    expect(capturedStatus()).toBe(202);
    expect(jobRepository.create).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      '42',
      'lecture.pptx',
      'upload'
    );
    expect(jobRepository.create).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      '42',
      'lecture.pptx',
      'claude'
    );
    expect(jobRepository.create).toHaveBeenCalledTimes(2);
    expect(jobRepository.deleteRunningJob).toHaveBeenCalledWith(
      'fallback-ws-id',
      '42'
    );
    expect(trackMock).toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'empty_deck' }),
      })
    );
  });

  it('keeps a PowerPoint on the normal path for an account that is not paying', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(slidesRequest(), built.res);

    expect(jobRepository.create).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'upload'
    );
  });

  it('keeps a PowerPoint on the normal path for a pass holder with no account', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(slidesRequest(), built.res);

    expect(jobRepository.create).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'upload'
    );
  });

  it('keeps a PowerPoint on the normal path for a signed-out visitor', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();

    await service.handleUpload(slidesRequest(), res);

    expect(jobRepository.create).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'upload'
    );
  });

  function largePdfRequest(pdfFallback: string): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'textbook.pdf',
          mimetype: 'application/pdf',
          size: ASYNC_PDF_MIN_BYTES,
          path: '/tmp/textbook.pdf',
        } as unknown as Express.Multer.File,
      ],
      body: { 'pdf-fallback': pdfFallback },
    } as Partial<express.Request>);
  }

  it.each(['pairs', 'single'])(
    'converts a large PDF already answered as %s in the background for a paying signed-in user',
    async (pdfFallback) => {
      zeroCardUseCase();
      let resolveFailed!: () => void;
      const failed = new Promise<void>((r) => {
        resolveFailed = r;
      });
      const jobRepository = jobRepositoryWithFailedGate(resolveFailed);
      const service = new UploadService(
        buildRepository(),
        jobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const { res, capturedStatus } = entitledResponse();

      await service.handleUpload(largePdfRequest(pdfFallback), res);
      await failed;

      expect(capturedStatus()).toBe(202);
      expect(jobRepository.create).toHaveBeenCalledWith(
        expect.any(String),
        '42',
        'textbook.pdf',
        'upload'
      );
    }
  );

  it('keeps a large PDF that still has to ask its question on the normal path', async () => {
    zeroCardUseCase();
    const jobRepository = jobRepositoryWithFailedGate();
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = entitledResponse();

    await service.handleUpload(largePdfRequest('ask'), res);

    expect(jobRepository.create).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'upload'
    );
  });

  it('does not recurse: a fallback job that itself yields zero cards is marked failed once, never re-dispatched', async () => {
    zeroCardUseCase();
    let failedCount = 0;
    let resolveFailed!: () => void;
    const failed = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const jobRepository = jobRepositoryWithFailedGate(() => {
      failedCount += 1;
      resolveFailed();
    });
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = entitledRequest();
    const { res, capturedStatus } = entitledResponse();

    await service.handleUpload(req, res);
    await failed;
    await new Promise((r) => setImmediate(r));

    expect(capturedStatus()).toBe(202);
    expect(jobRepository.create).toHaveBeenCalledTimes(1);
    const fallbackCalls = trackMock.mock.calls.filter(
      (call) => call[0] === 'ai_fallback_triggered'
    );
    expect(fallbackCalls).toHaveLength(1);
    expect(failedCount).toBe(1);
  });
});

describe('UploadService.deleteUpload — cascade', () => {
  beforeEach(() => {
    mockStorageDelete.mockClear();
  });

  it('removes the upload row, the S3 object, and the linked job', async () => {
    const repo: IUploadRepository = {
      ...buildRepository(),
      findByKey: vi.fn().mockResolvedValue({
        id: 1,
        owner: 7,
        key: 'k.apkg',
        filename: 'k.apkg',
        object_id: 'obj-123',
        size_mb: 1,
        created_at: new Date(),
      } as Uploads),
      deleteUpload: vi.fn().mockResolvedValue(1),
    };
    const jobRepository = {
      deleteJobByObjectId: vi.fn().mockResolvedValue(1),
    } as unknown as JobRepository;

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    await service.deleteUpload(7, 'k.apkg');

    expect(repo.findByKey).toHaveBeenCalledWith(7, 'k.apkg');
    expect(repo.deleteUpload).toHaveBeenCalledWith(7, 'k.apkg');
    expect(mockStorageDelete).toHaveBeenCalledWith('k.apkg');
    expect(jobRepository.deleteJobByObjectId).toHaveBeenCalledWith(
      'obj-123',
      '7'
    );
  });

  it('skips the job delete when the upload row has no object_id', async () => {
    const repo: IUploadRepository = {
      ...buildRepository(),
      findByKey: vi.fn().mockResolvedValue({
        id: 1,
        owner: 7,
        key: 'k.apkg',
        filename: 'k.apkg',
        object_id: null,
        size_mb: 1,
        created_at: new Date(),
      } as Uploads),
      deleteUpload: vi.fn().mockResolvedValue(1),
    };
    const jobRepository = {
      deleteJobByObjectId: vi.fn(),
    } as unknown as JobRepository;

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    await service.deleteUpload(7, 'k.apkg');

    expect(repo.deleteUpload).toHaveBeenCalledWith(7, 'k.apkg');
    expect(mockStorageDelete).toHaveBeenCalledWith('k.apkg');
    expect(jobRepository.deleteJobByObjectId).not.toHaveBeenCalled();
  });

  it('skips the job delete when no matching upload row exists', async () => {
    const repo: IUploadRepository = {
      ...buildRepository(),
      findByKey: vi.fn().mockResolvedValue(null),
      deleteUpload: vi.fn().mockResolvedValue(0),
    };
    const jobRepository = {
      deleteJobByObjectId: vi.fn(),
    } as unknown as JobRepository;

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    await service.deleteUpload(7, 'k.apkg');

    expect(jobRepository.deleteJobByObjectId).not.toHaveBeenCalled();
  });
});

describe('UploadService.promoteClaudeJobToUpload — async fs reads', () => {
  let tmpDir: string;

  beforeEach(() => {
    mockStorageUploadFile.mockClear();
    mockStorageUniqify.mockClear();
    MockGeneratePackagesUseCase.mockClear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-claude-test-'));
    mockWorkspaceLocation = tmpDir;
    mockWorkspaceId = 'test-promote-id';
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reads the apkg file and passes its contents to StorageHandler.uploadFile', async () => {
    const apkgContents = Buffer.from('fake-apkg-binary-contents');
    const apkgPath = path.join(tmpDir, 'my-deck.apkg');
    fs.writeFileSync(apkgPath, apkgContents);

    let resolveUpload!: () => void;
    const uploadCalled = new Promise<void>((r) => {
      resolveUpload = r;
    });
    mockStorageUploadFile.mockImplementationOnce(
      (_key: string, _buf: Buffer) => {
        resolveUpload();
        return Promise.resolve(undefined);
      }
    );

    const repo: IUploadRepository = {
      ...buildRepository(),
      update: vi.fn().mockResolvedValue([]),
    };
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: vi.fn().mockResolvedValue(undefined),
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;

    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'my-deck',
              apkgPath: path.join(tmpDir, 'my-deck.apkg'),
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);

    await uploadCalled;

    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
    const [, uploadedBuffer] = mockStorageUploadFile.mock.calls[0] as [
      string,
      Buffer,
    ];
    expect(Buffer.compare(uploadedBuffer, apkgContents)).toBe(0);
  });

  it('fails an async job on a worker crash with the generic reason, never the worker stack', async () => {
    const crash = Object.assign(
      new Error("Cannot read properties of undefined (reading '0')"),
      { name: 'TypeError' }
    );
    crash.stack =
      "TypeError: Cannot read properties of undefined (reading '0')\n" +
      '    at firstCell (/app/src/lib/parser/tables.ts:12:3)';
    let resolveFailed!: () => void;
    const failed = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const updateJobStatus = vi.fn(
      async (
        _id: string,
        _owner: unknown,
        status: string,
        _reason?: string
      ) => {
        if (status === 'failed') {
          resolveFailed();
        }
      }
    );
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus,
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(crash),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      { ...buildRepository(), update: vi.fn().mockResolvedValue([]) },
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);
    await failed;

    const failedCall = updateJobStatus.mock.calls.find(
      (call) => call[2] === 'failed'
    );
    const reason = String(failedCall?.[3]);
    expect(reason).toMatch(
      /^Something went wrong on our end converting this file\. Job ID /
    );
    expect(reason).not.toMatch(/\n\s+at /);
    expect(reason).not.toContain('tables.ts');
    expect(errorSpy).toHaveBeenCalledWith(
      '[UploadService] async job failed',
      expect.objectContaining({
        error: expect.objectContaining({
          name: 'TypeError',
          message: crash.message,
        }),
      })
    );
    errorSpy.mockRestore();
  });

  it.each([
    {
      file: 'Word file',
      message: 'word_document_too_long: 50000000 bytes of body XML',
      name: 'WordDocumentTooLongError',
      reason: 'word_document_too_long',
      answer: CONVERSION_OUT_OF_MEMORY_REASON,
    },
    {
      file: 'HTML page',
      message:
        'html_too_large_to_parse: over 960000000 bytes of estimated parse heap or 900000 elements',
      name: 'HtmlTooLargeToParseError',
      reason: 'html_too_large_to_parse',
      answer: CONVERSION_OUT_OF_MEMORY_REASON,
    },
    {
      file: 'HTML page nested too deeply',
      message: 'html_nested_too_deeply: over 1000 levels',
      name: 'HtmlNestedTooDeeplyError',
      reason: 'html_nested_too_deeply',
      answer: HTML_NESTED_TOO_DEEPLY_REASON,
    },
    {
      file: 'PDF over the page limit',
      message: PDF_EXCEEDS_MAX_PAGE_LIMIT,
      name: 'Error',
      reason: 'pdf_page_limit',
      answer: PDF_EXCEEDS_MAX_PAGE_LIMIT,
      kind: 'PdfPageLimit',
    },
  ])(
    'records a refused $file once under its own reason on the async route, and tells the user what to change',
    async (refused) => {
      let resolveFailed!: () => void;
      const failed = new Promise<void>((r) => {
        resolveFailed = r;
      });
      const updateJobStatus = vi.fn(
        async (
          _id: string,
          _owner: unknown,
          status: string,
          _reason?: string
        ) => {
          if (status === 'failed') resolveFailed();
        }
      );
      const jobRepository = {
        create: vi.fn().mockResolvedValue(undefined),
        updateJobStatus,
        findJobById: vi.fn().mockResolvedValue({ id: 7 }),
        deleteJob: vi.fn().mockResolvedValue(undefined),
      } as unknown as JobRepository;
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi
            .fn()
            .mockRejectedValue(
              Object.assign(new Error(refused.message), { name: refused.name })
            ),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

      const service = new UploadService(
        { ...buildRepository(), update: vi.fn().mockResolvedValue([]) },
        jobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
      const { res } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;
      (res.locals as Record<string, unknown>).subscriber = true;

      await service.handleUpload(req, res);
      await failed;

      const failedCall = updateJobStatus.mock.calls.find(
        (call) => call[2] === 'failed'
      );
      expect(failedCall?.[3]).toBe(refused.answer);
      const refusals = trackMock.mock.calls.filter(
        ([event, payload]) =>
          event === 'conversion_failed' &&
          (payload as { props?: { reason?: string } }).props?.reason ===
            refused.reason
      );
      expect(refusals).toHaveLength(1);
      expect(
        trackMock.mock.calls.filter(([event]) => event === 'conversion_failed')
      ).toHaveLength(1);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledWith(
        '[UploadService] async job user-input state',
        expect.objectContaining({ kind: refused.kind ?? refused.name })
      );
      infoSpy.mockRestore();
      errorSpy.mockRestore();
    }
  );

  it('fails an async job on a worker filesystem error with the generic reason, not its path', async () => {
    const crash = Object.assign(
      new Error("ENOENT: no such file or directory, open '/srv/ws/x.html'"),
      { code: 'ENOENT', errno: -2 }
    );
    let resolveFailed!: () => void;
    const failed = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const updateJobStatus = vi.fn(
      async (
        _id: string,
        _owner: unknown,
        status: string,
        _reason?: string
      ) => {
        if (status === 'failed') {
          resolveFailed();
        }
      }
    );
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus,
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(crash),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const service = new UploadService(
      { ...buildRepository(), update: vi.fn().mockResolvedValue([]) },
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);
    await failed;

    const failedCall = updateJobStatus.mock.calls.find(
      (call) => call[2] === 'failed'
    );
    const reason = String(failedCall?.[3]);
    expect(reason).toMatch(
      /^Something went wrong on our end converting this file\. Job ID /
    );
    expect(reason).not.toMatch(/\n\s+at /);
    expect(reason).not.toContain('/srv/ws');
    errorSpy.mockRestore();
  });

  it('emits conversion_succeeded so the async Claude path matches the sync funnel', async () => {
    fs.writeFileSync(path.join(tmpDir, 'my-deck.apkg'), Buffer.from('apkg'));

    let resolveFind!: () => void;
    const findCalled = new Promise<void>((r) => {
      resolveFind = r;
    });
    const repo: IUploadRepository = {
      ...buildRepository(),
      update: vi.fn().mockResolvedValue([]),
    };
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: vi.fn().mockResolvedValue(undefined),
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockImplementation(() => {
        resolveFind();
        return Promise.resolve(undefined);
      }),
    } as unknown as JobRepository;

    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'my-deck',
              cardCount: 7,
              apkgPath: path.join(tmpDir, 'my-deck.apkg'),
            },
          ],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      body: { 'claude-ai-flashcards': 'true' },
      cookies: { anon_id: 'anon-async-1' },
    } as Partial<express.Request>);
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);
    await findCalled;
    await new Promise((r) => setImmediate(r));

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_started',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({ mode: 'async' }),
      })
    );
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({ card_count_bucket: '3-49' }),
      })
    );
  });

  async function runAsyncUploadWithBody(
    body: Record<string, unknown>
  ): Promise<Mock> {
    fs.writeFileSync(path.join(tmpDir, 'my-deck.apkg'), Buffer.from('apkg'));

    let resolveUpdate!: () => void;
    const updateCalled = new Promise<void>((r) => {
      resolveUpdate = r;
    });
    const updateMock = vi.fn().mockImplementation(() => {
      resolveUpdate();
      return Promise.resolve([]);
    });
    const repo: IUploadRepository = {
      ...buildRepository(),
      update: updateMock,
    };
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: vi.fn().mockResolvedValue(undefined),
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;

    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'my-deck',
              apkgPath: path.join(tmpDir, 'my-deck.apkg'),
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      body: { 'claude-ai-flashcards': 'true', ...body },
    });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);
    await updateCalled;
    return updateMock;
  }

  it('persists source=app on the async Claude upload insert', async () => {
    const updateMock = await runAsyncUploadWithBody({ source: 'app' });

    expect(updateMock).toHaveBeenCalledTimes(1);
    const args = updateMock.mock.calls[0];
    expect(args[0]).toBe(42);
    expect(args[4]).toBe('app');
  });

  it('persists null when the source is not on the allowlist', async () => {
    const updateMock = await runAsyncUploadWithBody({
      source: 'mobile-app-v2',
    });

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0][4]).toBeNull();
  });

  async function runAsyncUploadThatRejects(rejection: unknown): Promise<Mock> {
    let resolveFailed!: () => void;
    const failedRecorded = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const updateJobStatusMock = vi
      .fn()
      .mockImplementation((_id: string, _owner: string, status: string) => {
        if (status === 'failed') {
          resolveFailed();
        }
        return Promise.resolve(undefined);
      });
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: updateJobStatusMock,
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;

    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(rejection),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);
    await failedRecorded;
    return updateJobStatusMock;
  }

  it('records a non-empty failure reason when the worker rejects with an empty-message error', async () => {
    const updateJobStatusMock = await runAsyncUploadThatRejects(new Error(''));

    const failedCall = updateJobStatusMock.mock.calls.find(
      (call) => call[2] === 'failed'
    );
    expect(failedCall).toBeDefined();
    const reason = failedCall?.[3] as string;
    expect(typeof reason).toBe('string');
    expect(reason.trim()).not.toBe('');
  });

  it('records the designed empty-deck reason when the worker rejects with EmptyDeckError', async () => {
    const updateJobStatusMock = await runAsyncUploadThatRejects(
      new EmptyDeckError()
    );

    const failedCall = updateJobStatusMock.mock.calls.find(
      (call) => call[2] === 'failed'
    );
    expect(failedCall).toBeDefined();
    expect(failedCall?.[3]).toMatch(/^No cards in this deck yet\./);
  });

  it('marks a Claude job failed with the empty-deck reason when the only package has 0 cards', async () => {
    let resolveFailed!: () => void;
    const failedRecorded = new Promise<void>((r) => {
      resolveFailed = r;
    });
    const updateJobStatusMock = vi
      .fn()
      .mockImplementation((_id: string, _owner: string, status: string) => {
        if (status === 'failed') {
          resolveFailed();
        }
        return Promise.resolve(undefined);
      });
    const jobRepository = {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: updateJobStatusMock,
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;
    const updateSpy = vi.fn().mockResolvedValue([]);
    const repo: IUploadRepository = {
      ...buildRepository(),
      update: updateSpy,
    };

    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'my-deck',
              apkgPath: path.join(tmpDir, 'my-deck.apkg'),
              cardCount: 0,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);
    await failedRecorded;

    const failedCall = updateJobStatusMock.mock.calls.find(
      (call) => call[2] === 'failed'
    );
    expect(failedCall).toBeDefined();
    expect(failedCall?.[3]).toMatch(/^No cards in this deck yet\./);
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe('UploadService.handleUpload — multi-deck batch', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceDir = '';

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-batch');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockWorkspaceId = 'batch-ws-id';
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-ws-'));
    mockWorkspaceLocation = workspaceDir;
    fs.writeFileSync(path.join(workspaceDir, 'Biology 101.apkg'), 'deck-a');
    fs.writeFileSync(path.join(workspaceDir, 'Chemistry.apkg'), 'deck-b');
    fs.writeFileSync(path.join(workspaceDir, 'index.html'), '<html></html>');
  });

  afterEach(() => {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('sums the blank-back count of every deck into the batch JSON', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'Biology 101',
              cardCount: 3,
              mcqCount: 0,
              mcqSkippedCount: 0,
              blankBackCount: 3,
            },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
              blankBackCount: 0,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedJson()).toMatchObject({ kind: 'batch', blankBackCount: 3 });
  });

  it('sends the partly recovered zip note with its code on a batch', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            { name: 'Biology', cardCount: 3, mcqCount: 0, mcqSkippedCount: 0 },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
          warnings: [ZIP_PARTLY_RECOVERED_WARNING],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(buildRequest(), res);

    expect(capturedJson()).toMatchObject({
      kind: 'batch',
      warning: ZIP_PARTLY_RECOVERED_WARNING_TEXT,
      warningCode: ZIP_PARTLY_RECOVERED_WARNING,
    });
  });

  it('returns 200 JSON listing every deck instead of redirecting to /download', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'Biology 101',
              cardCount: 3,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(res.redirect).not.toHaveBeenCalled();
    expect(capturedStatus()).toBe(200);

    const body = capturedJson() as {
      kind: string;
      workspaceId: string;
      deckCount: number;
      decks: { name: string; filename: string; downloadUrl: string }[];
      bulkUrl: string;
    };
    expect(body.kind).toBe('batch');
    expect(body.workspaceId).toBe('batch-ws-id');
    expect(body.deckCount).toBe(2);
    expect(body.bulkUrl).toBe('/download/batch-ws-id/bulk');
    expect(body.decks).toHaveLength(2);

    const names = body.decks.map((d) => d.name).sort();
    expect(names).toEqual(['Biology 101', 'Chemistry']);
    const chemistry = body.decks.find((d) => d.name === 'Chemistry')!;
    expect(chemistry.filename).toBe('Chemistry.apkg');
    expect(chemistry.downloadUrl).toBe('/download/batch-ws-id/Chemistry.apkg');

    const biology = body.decks.find((d) => d.name === 'Biology 101')!;
    expect(biology.downloadUrl).toBe(
      '/download/batch-ws-id/Biology%20101.apkg'
    );

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ source: 'upload' }),
      })
    );
  });

  it('includes droppedImageCount in the batch JSON when images were dropped across the batch', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'Biology 101',
              cardCount: 3,
              mcqCount: 0,
              mcqSkippedCount: 0,
              droppedImageCount: 1,
            },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
              droppedImageCount: 2,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    const body = capturedJson() as { droppedImageCount?: number };
    expect(body.droppedImageCount).toBe(3);
  });

  it('omits droppedImageCount from the batch JSON when no images were dropped', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'Biology 101',
              cardCount: 3,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    const body = capturedJson() as { droppedImageCount?: number };
    expect(body.droppedImageCount).toBeUndefined();
  });

  it('includes expiredNotionImageCount in the batch JSON when Notion images expired across the batch', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'Biology 101',
              cardCount: 3,
              mcqCount: 0,
              mcqSkippedCount: 0,
              droppedImageCount: 1,
              expiredNotionImageCount: 1,
            },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
              droppedImageCount: 2,
              expiredNotionImageCount: 2,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    const body = capturedJson() as { expiredNotionImageCount?: number };
    expect(body.expiredNotionImageCount).toBe(3);
  });

  it('omits expiredNotionImageCount from the batch JSON when no Notion images expired', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [
            {
              name: 'Biology 101',
              cardCount: 3,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
            {
              name: 'Chemistry',
              cardCount: 5,
              mcqCount: 0,
              mcqSkippedCount: 0,
            },
          ],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    const body = capturedJson() as { expiredNotionImageCount?: number };
    expect(body.expiredNotionImageCount).toBeUndefined();
  });
});

describe('UploadService.restartClaudeJob — concurrent restart guard', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let db: Knex;
  let workspaceBase: string;
  let resolveDeckInfo: (() => void) | null = null;

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-guard-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-1');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'page.html'),
      '<html><body>Q/A</body></html>'
    );
  });

  afterEach(async () => {
    resolveDeckInfo = null;
    await db.destroy();
  });

  function buildRestartRequest() {
    return {
      params: { jobId: 'job-obj-1' },
      body: {},
    } as unknown as express.Request;
  }

  it('fires exactly one worker when two restart requests race on the same done job', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-1',
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });

    const deckInfoStarted = new Promise<void>((started) => {
      mockGenerateDeckInfo.mockImplementation(() => {
        started();
        return new Promise(() => {
          resolveDeckInfo = () => undefined;
        });
      });
    });

    const repo = buildRepository();
    const jobRepository = new JobRepository(db);
    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );

    const firstResponse = buildResponse();
    (firstResponse.res.locals as Record<string, unknown>).owner = 42;
    const secondResponse = buildResponse();
    (secondResponse.res.locals as Record<string, unknown>).owner = 42;

    await Promise.all([
      service.restartClaudeJob(buildRestartRequest(), firstResponse.res),
      service.restartClaudeJob(buildRestartRequest(), secondResponse.res),
    ]);

    await deckInfoStarted;

    expect(mockGenerateDeckInfo).toHaveBeenCalledTimes(1);

    const statuses = [
      firstResponse.capturedStatus(),
      secondResponse.capturedStatus(),
    ];
    expect(statuses).toContain(202);
    expect(statuses).toContain(409);
  });

  it('does not fire a worker when the job is already in flight (non-terminal status)', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-1',
      title: 'Deck',
      type: 'claude',
      status: 'step1_started',
      last_edited_time: new Date(),
    });

    const repo = buildRepository();
    const jobRepository = new JobRepository(db);
    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );

    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.restartClaudeJob(buildRestartRequest(), res);

    expect(mockGenerateDeckInfo).not.toHaveBeenCalled();
    expect(capturedStatus()).toBe(409);
    expect(capturedJson()).toMatchObject({ code: 'already_running' });
  });

  it('409s workspace_gone when the fallback marker names images that no longer exist', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-1',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-1');
    writePdfImageFallbackMarker(workspaceDir, ['page.html']);

    const repo = buildRepository();
    const jobRepository = new JobRepository(db);
    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );

    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.restartClaudeJob(buildRestartRequest(), res);

    expect(mockGenerateDeckInfo).not.toHaveBeenCalled();
    expect(capturedStatus()).toBe(409);
    expect(capturedJson()).toMatchObject({ code: 'workspace_gone' });
  });

  it('restarts a fallback job normally while its page images are still on disk', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-1',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-1');
    writePdfImageFallbackMarker(workspaceDir, ['page.html']);
    const imagesDir = path.join(workspaceDir, 'pdf-abc');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.writeFileSync(path.join(imagesDir, 'page-1.png'), Buffer.from('png'));
    // Park the background restart on a pending promise (same pattern as the
    // race test above): letting it run to completion leaks a late
    // generateDeckInfo call into whichever describe runs next.
    const generateStarted = new Promise<void>((resolve) => {
      mockGenerateDeckInfo.mockImplementation(() => {
        resolve();
        return new Promise(() => {});
      });
    });

    const repo = buildRepository();
    const jobRepository = new JobRepository(db);
    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );

    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.restartClaudeJob(buildRestartRequest(), res);
    await generateStarted;

    expect(capturedStatus()).toBe(202);
  });

  it('refuses a restart that has no rendered pages and keeps the reason the job failed with', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-3',
      title: 'Long PDF',
      type: 'claude',
      status: 'failed',
      job_reason_failure: PDF_EXCEEDS_MAX_PAGE_LIMIT,
      last_edited_time: new Date(),
    });
    const uploadedPdfDir = path.join(workspaceBase, 'job-obj-3', 'pdf-abc');
    fs.mkdirSync(uploadedPdfDir, { recursive: true });
    fs.writeFileSync(
      path.join(uploadedPdfDir, 'long.pdf'),
      Buffer.from('%PDF')
    );

    const jobRepository = new JobRepository(db);
    const service = new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );

    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.restartClaudeJob(
      {
        params: { jobId: 'job-obj-3' },
        body: {},
      } as unknown as express.Request,
      res
    );

    expect(capturedStatus()).toBe(409);
    expect(capturedJson()).toMatchObject({ code: 'nothing_to_restart' });
    expect(
      await db('jobs')
        .where({ object_id: 'job-obj-3' })
        .first('status', 'job_reason_failure')
    ).toEqual({
      status: 'failed',
      job_reason_failure: PDF_EXCEEDS_MAX_PAGE_LIMIT,
    });
  });

  it('409s workspace_gone when the workspace directory is missing entirely', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-2',
      title: 'Deck',
      type: 'claude',
      status: 'failed',
      last_edited_time: new Date(),
    });

    const repo = buildRepository();
    const jobRepository = new JobRepository(db);
    const service = new UploadService(
      repo,
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );

    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.restartClaudeJob(
      {
        params: { jobId: 'job-obj-2' },
        body: {},
      } as unknown as express.Request,
      res
    );

    expect(capturedStatus()).toBe(409);
    expect(capturedJson()).toMatchObject({ code: 'workspace_gone' });
  });
});

describe('UploadService.restartClaudeJob — replays original conversion settings', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let db: Knex;
  let workspaceBase: string;

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-settings-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    fs.rmSync(path.join(workspaceBase, 'job-obj-settings'), {
      recursive: true,
      force: true,
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-settings');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'page.html'),
      '<html><body>Q/A</body></html>'
    );
  });

  afterEach(async () => {
    await db.destroy();
  });

  function buildRestartRequest() {
    return {
      params: { jobId: 'job-obj-settings' },
      body: {},
    } as unknown as express.Request;
  }

  async function insertDoneJob() {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-settings',
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });
  }

  async function restartAndWaitForGenerate(): Promise<unknown[]> {
    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const generateCalled = new Promise<unknown[]>((resolve) => {
      mockGenerateDeckInfo.mockImplementation((...args: unknown[]) => {
        resolve(args);
        return new Promise(() => {});
      });
    });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;
    await service.restartClaudeJob(buildRestartRequest(), res);
    return generateCalled;
  }

  it('replays persisted instructions, card size, and comprehensive option', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-settings', 'conversion-settings.json'),
      JSON.stringify({
        'user-instructions': 'Summarize each slide into one dense card',
        'card-size': 'detailed',
        'ai-comprehensive': 'true',
      })
    );

    const args = await restartAndWaitForGenerate();

    expect(args[0]).toBe('<html><body>Q/A</body></html>');
    expect(args[2]).toBe('Summarize each slide into one dense card');
    expect(args[5]).toBe('detailed');
    expect(args[7]).toMatchObject({
      isPaying: true,
      userId: 42,
      comprehensive: true,
    });
  });

  it('names the restarted file to Claude by its path in the workspace', async () => {
    await insertDoneJob();

    const args = await restartAndWaitForGenerate();

    expect(args[7]).toMatchObject({ sourceFileName: 'page.html' });
  });

  it('tells the person what to change when a restarted page is nested too deeply', async () => {
    await insertDoneJob();
    mockGenerateDeckInfo.mockRejectedValue(new HtmlNestedTooDeeplyError());
    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();
    Object.assign(res.locals, { owner: 42, subscriber: true });

    await service.restartClaudeJob(buildRestartRequest(), res);
    await waitForRestartToSettle(db, 'job-obj-settings');

    expect(
      await db('jobs').where({ object_id: 'job-obj-settings' }).first()
    ).toMatchObject({
      status: 'failed',
      job_reason_failure: HTML_NESTED_TOO_DEEPLY_REASON,
    });
  });

  it("rebuilds the restarted AI deck with the user's template and note types", async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-settings', 'conversion-settings.json'),
      JSON.stringify({
        template: 'notionstyle',
        basic_model_name: 'My Basic',
        cloze_model_name: 'My Cloze',
        'style-changed-at': '1793000000',
      })
    );
    mockGenerateDeckInfo.mockResolvedValue([
      {
        name: 'Deck',
        image: '',
        style: null,
        id: 1,
        settings: {
          template: 'specialstyle',
          basicModelName: 'n2a-basic',
          clozeModelName: 'n2a-cloze',
          inputModelName: 'n2a-input',
          useNotionId: true,
        },
        cards: [{ name: 'q', back: 'a', tags: [], cloze: false, media: [] }],
      },
    ]);
    const exporterMock = vi.mocked(CustomExporter);
    exporterMock.mockClear();

    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;
    await service.restartClaudeJob(buildRestartRequest(), res);
    for (let i = 0; i < 200 && exporterMock.mock.results.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const configure = (
      exporterMock.mock.results[0].value as { configure: Mock }
    ).configure;
    for (let i = 0; i < 200 && configure.mock.calls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }

    await waitForRestartToSettle(db, 'job-obj-settings');

    const [decks] = configure.mock.calls[0] as [
      Array<{ settings: Record<string, unknown> }>,
    ];
    expect(decks[0].settings).toMatchObject({
      template: 'notionstyle',
      basicModelName: 'My Basic',
      clozeModelName: 'My Cloze',
      inputModelName: 'n2a-input',
      useNotionId: true,
      styleChangedAt: 1793000000,
    });
  });

  it("attaches the user's saved custom templates to a restarted AI deck", async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-settings', 'conversion-settings.json'),
      JSON.stringify({ template: 'custom', basic_model_name: 'My Basic' })
    );
    mockGenerateDeckInfo.mockResolvedValue([
      {
        name: 'Deck',
        image: '',
        style: null,
        id: 1,
        settings: { template: 'specialstyle', basicModelName: 'n2a-basic' },
        cards: [{ name: 'q', back: 'a', tags: [], cloze: false, media: [] }],
      },
    ]);
    const customBasic = {
      parent: 'n2a-basic',
      name: 'My Basic',
      front: '<b>{{Front}}</b>',
      back: '{{Back}}',
      styling: '.card { color: teal; }',
      storageKey: 'n2a-basic',
    };
    const attachCustomTemplates = vi.fn(
      async (_owner: string, settings: { n2aBasic?: unknown }) => {
        settings.n2aBasic = customBasic;
      }
    );
    const exporterMock = vi.mocked(CustomExporter);
    exporterMock.mockClear();

    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps({
        settings: {
          attachCustomTemplates,
        } as unknown as ISettingsRepository,
      })
    );
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;
    await service.restartClaudeJob(buildRestartRequest(), res);
    for (let i = 0; i < 200 && exporterMock.mock.results.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const configure = (
      exporterMock.mock.results[0].value as { configure: Mock }
    ).configure;
    for (let i = 0; i < 200 && configure.mock.calls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(attachCustomTemplates).toHaveBeenCalledWith(
      '42',
      expect.objectContaining({ template: 'custom' })
    );
    await waitForRestartToSettle(db, 'job-obj-settings');

    const [decks] = configure.mock.calls[0] as [
      Array<{ settings: Record<string, unknown> }>,
    ];
    expect(decks[0].settings).toMatchObject({
      template: 'custom',
      basicModelName: 'My Basic',
      n2aBasic: customBasic,
    });
  });

  it('does not treat the persisted settings file as a media file', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-settings', 'conversion-settings.json'),
      JSON.stringify({ 'card-size': 'short' })
    );

    const args = await restartAndWaitForGenerate();

    expect(args[1]).toEqual([]);
  });

  it('restarts with defaults when no settings file was persisted', async () => {
    await insertDoneJob();

    const args = await restartAndWaitForGenerate();

    expect(args[0]).toBe('<html><body>Q/A</body></html>');
    expect(args[2]).toBeUndefined();
    expect(args[7]).toMatchObject({ isPaying: true, userId: 42 });
  });

  it('restarts with defaults when the settings file is corrupt', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-settings', 'conversion-settings.json'),
      'not json {'
    );

    const args = await restartAndWaitForGenerate();

    expect(args[0]).toBe('<html><body>Q/A</body></html>');
    expect(args[2]).toBeUndefined();
  });
});

describe('UploadService.restartClaudeJob — a saved PowerPoint conversion', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  const jobId = 'job-obj-pptx';
  let db: Knex;
  let workspaceBase: string;

  function slideUnit(overrides: Partial<SlideUnit>): SlideUnit {
    return {
      id: 'slide-1',
      visibleText: '',
      speakerNotes: '',
      role: 'body',
      title: '',
      paragraphs: [],
      chromeParagraphs: [],
      textWithChrome: [],
      hasPicture: false,
      ...overrides,
    };
  }

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-pptx-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    const workspaceDir = path.join(workspaceBase, jobId);
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(workspaceDir, 'pdf-1'), { recursive: true });
    const pages = [1, 2].map((n) =>
      path.join(workspaceDir, 'pdf-1', `Lecture%203.pdf-page${n}-${n}.png`)
    );
    for (const page of pages) fs.writeFileSync(page, 'png');
    fs.writeFileSync(
      path.join(workspaceDir, 'Lecture%203.pptx.html'),
      combineSlidesIntoHTML(
        [
          slideUnit({ title: 'Mitosis', paragraphs: ['Prophase'] }),
          slideUnit({
            id: 'slide-2',
            role: 'image',
            hasPicture: true,
            chromeParagraphs: ['Cell Biology', '2'],
          }),
        ],
        pages,
        'Lecture%203.pdf',
        workspaceDir
      )
    );
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('hands Claude saved slide image srcs that decode to the media files it offers', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: jobId,
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });
    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const generateCalled = new Promise<unknown[]>((resolve) => {
      mockGenerateDeckInfo.mockImplementation((...args: unknown[]) => {
        resolve(args);
        return new Promise(() => {});
      });
    });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.restartClaudeJob(
      { params: { jobId }, body: {} } as unknown as express.Request,
      res
    );
    const [html, mediaFiles] = (await generateCalled) as [string, string[]];

    const srcs = [...html.matchAll(/<img src="([^"]+)"/g)].map((match) =>
      decodeURIComponent(match[1])
    );
    expect(srcs).toEqual([
      'pdf-1/Lecture%203.pdf-page1-1.png',
      'pdf-1/Lecture%203.pdf-page2-2.png',
    ]);
    expect(mediaFiles).toEqual(expect.arrayContaining(srcs));
  });
});

describe('UploadService.restartClaudeJob — replays the PDF-image-fallback flag', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let db: Knex;
  let workspaceBase: string;

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-fallback-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    fs.rmSync(path.join(workspaceBase, 'job-obj-fallback'), {
      recursive: true,
      force: true,
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-fallback');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'scan.pdf.html'),
      '<html><body><img src="scan.pdf/page-1.png" /></body></html>'
    );
    const pageImagesDir = path.join(workspaceDir, 'scan.pdf');
    fs.mkdirSync(pageImagesDir, { recursive: true });
    fs.writeFileSync(
      path.join(pageImagesDir, 'page-1.png'),
      Buffer.from('png')
    );
  });

  afterEach(async () => {
    await db.destroy();
  });

  function buildRestartRequest() {
    return {
      params: { jobId: 'job-obj-fallback' },
      body: {},
    } as unknown as express.Request;
  }

  async function insertDoneJob() {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-fallback',
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });
  }

  async function restartAndWaitForGenerate(): Promise<unknown[]> {
    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const generateCalled = new Promise<unknown[]>((resolve) => {
      mockGenerateDeckInfo.mockImplementation((...args: unknown[]) => {
        resolve(args);
        return new Promise(() => {});
      });
    });
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;
    await service.restartClaudeJob(buildRestartRequest(), res);
    return generateCalled;
  }

  it('passes pdfImageFallback for a file listed in the fallback marker', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-fallback', 'conversion-fallback.json'),
      JSON.stringify(['scan.pdf.html'])
    );

    const args = await restartAndWaitForGenerate();

    expect(args[7]).toMatchObject({
      isPaying: true,
      userId: 42,
      pdfImageFallback: {
        mediaBaseDir: path.join(workspaceBase, 'job-obj-fallback'),
      },
    });
  });

  it('attaches page images by default when no embed-images preference is persisted', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-fallback', 'conversion-fallback.json'),
      JSON.stringify(['scan.pdf.html'])
    );

    const args = await restartAndWaitForGenerate();

    expect(
      (args[7] as { pdfImageFallback: { attachPageImages: boolean } })
        .pdfImageFallback.attachPageImages
    ).toBe(true);
  });

  it('omits page images when persisted settings turn embed-images off', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-fallback', 'conversion-fallback.json'),
      JSON.stringify(['scan.pdf.html'])
    );
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-fallback', 'conversion-settings.json'),
      JSON.stringify({ 'embed-images': 'false' })
    );

    const args = await restartAndWaitForGenerate();

    expect(
      (args[7] as { pdfImageFallback: { attachPageImages: boolean } })
        .pdfImageFallback.attachPageImages
    ).toBe(false);
  });

  it('does not pass pdfImageFallback when no marker was persisted', async () => {
    await insertDoneJob();

    const args = await restartAndWaitForGenerate();

    expect(
      (args[7] as { pdfImageFallback?: unknown }).pdfImageFallback
    ).toBeUndefined();
  });

  it('does not pass pdfImageFallback when the marker is corrupt', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-fallback', 'conversion-fallback.json'),
      'not json {'
    );

    const args = await restartAndWaitForGenerate();

    expect(
      (args[7] as { pdfImageFallback?: unknown }).pdfImageFallback
    ).toBeUndefined();
  });

  it('does not treat the fallback marker file as a media file', async () => {
    await insertDoneJob();
    fs.writeFileSync(
      path.join(workspaceBase, 'job-obj-fallback', 'conversion-fallback.json'),
      JSON.stringify(['scan.pdf.html'])
    );

    const args = await restartAndWaitForGenerate();

    // Workspace-relative, matching the HTML's <img src="scan.pdf/page-1.png">.
    // The bare basename this used to assert could never match that nested src
    // on the non-fallback resolution path; the marker file stays excluded.
    expect(args[1]).toEqual(['scan.pdf/page-1.png']);
  });
});

describe('UploadService.handleUpload — claude flag does not bypass the card limit', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [{ name: 'deck', cardCount: 30 }],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  });

  function buildJobRepo(): { repo: JobRepository; create: Mock } {
    const create = vi.fn().mockResolvedValue(undefined);
    return {
      repo: {
        create,
        updateJobStatus: vi.fn().mockResolvedValue(undefined),
        findJobById: vi.fn().mockResolvedValue({ id: 7 }),
        deleteJob: vi.fn().mockResolvedValue(undefined),
      } as unknown as JobRepository,
      create,
    };
  }

  it('routes a free user with the claude flag through the sync path and enforces the limit', async () => {
    const usersRepo = buildUsersRepo({
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 80, month_started_at: new Date() }),
    });
    const incrementSpy = usersRepo.incrementCardUsage as Mock;
    const { repo: jobRepo, create } = buildJobRepo();

    const service = new UploadService(
      buildRepository(),
      jobRepo,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const built = buildResponse();
    let redirectedTo: string | null = null;
    (built.res.redirect as unknown as Mock).mockImplementation(
      (url: string) => {
        redirectedTo = url;
        return built.res;
      }
    );
    (built.res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, built.res);

    expect(create).not.toHaveBeenCalled();
    expect(built.capturedStatus()).not.toBe(202);
    expect(redirectedTo).toEqual(cardLimitWall(80));
    expect(incrementSpy).not.toHaveBeenCalled();
  });

  it('serves a free user with the claude flag a sync deck when under the limit', async () => {
    const usersRepo = buildUsersRepo({
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 10, month_started_at: new Date() }),
    });
    const incrementSpy = usersRepo.incrementCardUsage as Mock;
    const { repo: jobRepo, create } = buildJobRepo();

    const service = new UploadService(
      buildRepository(),
      jobRepo,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res, capturedStatus, capturedSend } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(create).not.toHaveBeenCalled();
    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).not.toBeNull();
    expect(incrementSpy).toHaveBeenCalledWith(42, 30);
  });

  it('keeps the async path for a paying user with the claude flag', async () => {
    const usersRepo = buildUsersRepo();
    const { repo: jobRepo, create } = buildJobRepo();

    const service = new UploadService(
      buildRepository(),
      jobRepo,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({ body: { 'claude-ai-flashcards': 'true' } });
    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.handleUpload(req, res);

    expect(create).toHaveBeenCalled();
    expect(capturedStatus()).toBe(202);
    expect(capturedJson()).toEqual({ jobId: 'test-ws-id' });
  });

  it('persists the conversion settings body into the workspace for restarts', async () => {
    const previousLocation = mockWorkspaceLocation;
    mockWorkspaceLocation = fs.mkdtempSync(
      path.join(os.tmpdir(), 'ws-settings-persist-')
    );
    try {
      const usersRepo = buildUsersRepo();
      const { repo: jobRepo } = buildJobRepo();

      const service = new UploadService(
        buildRepository(),
        jobRepo,
        usersRepo,
        ...fakeUploadServiceDeps()
      );
      const req = buildRequest({
        body: {
          'claude-ai-flashcards': 'true',
          'user-instructions': 'Summarize each slide into one dense card',
          'card-size': 'detailed',
          'ai-comprehensive': 'true',
        },
      });
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;
      (res.locals as Record<string, unknown>).subscriber = true;

      await service.handleUpload(req, res);

      expect(capturedStatus()).toBe(202);
      const saved = JSON.parse(
        fs.readFileSync(
          path.join(mockWorkspaceLocation, 'conversion-settings.json'),
          'utf8'
        )
      );
      expect(saved).toMatchObject({
        'user-instructions': 'Summarize each slide into one dense card',
        'card-size': 'detailed',
        'ai-comprehensive': 'true',
      });
    } finally {
      fs.rmSync(mockWorkspaceLocation, { recursive: true, force: true });
      mockWorkspaceLocation = previousLocation;
    }
  });
});

describe('UploadService.handleUpload — a PDF from a pass holder without an account', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockGenerateAiPreview.mockReset();
    // Every flag on, the AI preview included: only the pass keeps it away.
    mockGetFeatureFlag.mockResolvedValue(true);
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  function passHolderPdfUpload(execute: Mock, body: Record<string, string>) {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    const create = vi.fn().mockResolvedValue(undefined);
    const service = new UploadService(
      buildRepository(),
      { create } as unknown as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [
        {
          originalname: 'slides.pdf',
          mimetype: 'application/pdf',
          size: 2048,
          path: '/tmp/slides.pdf',
          buffer: Buffer.from('%PDF-1.4 slides'),
        },
      ],
      body,
      headers: { 'x-pass-token': 'cs_pass' },
      cookies: { anon_id: 'visitor-with-pass' },
    } as unknown as Partial<express.Request>);
    const built = buildResponse();
    Object.assign(built.res.locals, { subscriber: true, anonymousPassId: 31 });
    return { service, req, create, ...built };
  }

  it('asks about the PDF on the sync path, with no job and no AI preview', async () => {
    const execute = vi
      .fn()
      .mockRejectedValue(
        new Error(
          buildPdfFallbackChoiceSentinel({ reason: 'no_text', pageCount: 12 })
        )
      );
    const { service, req, res, create, capturedStatus, capturedJson } =
      passHolderPdfUpload(execute, {
        'claude-ai-flashcards': 'true',
        'pdf-fallback': 'ask',
      });

    trackMock.mockClear();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(409);
    expect(capturedJson()).toEqual({
      code: 'choose_pdf_mode',
      reason: 'no_text',
      page_count: 12,
    });
    const [paying, , settings] = execute.mock.calls[0];
    expect(paying).toBe(true);
    expect(settings.claudeAIFlashcards).toBe(true);
    expect(settings.pdfFallback).toBe('ask');
    expect(create).not.toHaveBeenCalled();
    expect(mockGenerateAiPreview).not.toHaveBeenCalled();
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'conversion_failed')
    ).toHaveLength(1);
    expect(
      trackMock.mock.calls.find(([name]) => name === 'conversion_failed')?.[1]
    ).toMatchObject({ props: { reason: 'pdf_choice_pending' } });
  });

  it.each([
    {
      deck: 'a deck Claude wrote, AI on',
      ai: 'true',
      pdfFallbackMode: undefined,
    },
    {
      deck: 'a page-image deck, AI off',
      ai: 'false',
      pdfFallbackMode: 'pairs',
    },
  ])(
    'sends X-Pdf-Fallback only with a page-image mode: $deck',
    async ({ ai, pdfFallbackMode }) => {
      const execute = vi.fn().mockResolvedValue({
        packages: [{ name: 'slides', cardCount: 7, pdfFallbackMode }],
        warnings: [],
      });
      const { service, req, res, create, capturedStatus } = passHolderPdfUpload(
        execute,
        {
          'claude-ai-flashcards': ai,
          'pdf-fallback': 'pairs',
        }
      );

      await service.handleUpload(req, res);

      expect(capturedStatus()).toBe(200);
      expect(create).not.toHaveBeenCalled();
      const sent = (res.set as Mock).mock.calls.find(
        ([name]) => name === 'X-Pdf-Fallback'
      );
      expect(sent?.[1]).toBe(pdfFallbackMode);
    }
  );

  it('answers 400 empty_content when Claude makes no cards from the page images', async () => {
    const execute = vi.fn().mockRejectedValue(
      Object.assign(new Error(EMPTY_CONTENT_UPLOAD_MESSAGE), {
        name: 'EmptyContentError',
      })
    );
    const { service, req, res, capturedStatus, capturedJson } =
      passHolderPdfUpload(execute, {
        'claude-ai-flashcards': 'true',
        'pdf-fallback': 'pairs',
      });

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      code: 'empty_content',
      message: EMPTY_CONTENT_UPLOAD_MESSAGE,
    });
  });
});

describe('UploadService.restartClaudeJob — card-limit enforcement', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let db: Knex;
  let workspaceBase: string;

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-limit-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    mockStorageUploadFile.mockClear();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-limit');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'page.html'),
      '<html><body>Q/A</body></html>'
    );
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function waitForFailedJob(): Promise<{
    status: string;
    job_reason_failure: string;
  }> {
    for (let i = 0; i < 200; i++) {
      const row = await db('jobs')
        .where({ object_id: 'job-obj-limit' })
        .first();
      if (row?.status === 'failed') {
        return row as { status: string; job_reason_failure: string };
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('job never reached failed status');
  }

  it('fails a free user restart over the monthly limit with a monthly_limit reason and no delivery', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-limit',
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });
    mockGenerateDeckInfo.mockResolvedValue([
      {
        name: 'Deck',
        cards: new Array(150).fill({ front: 'q', back: 'a' }),
      },
    ]);
    const usersRepo = buildUsersRepo({
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 80, month_started_at: new Date() }),
    });
    const incrementSpy = usersRepo.incrementCardUsage as Mock;

    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = {
      params: { jobId: 'job-obj-limit' },
      body: {},
    } as unknown as express.Request;
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.restartClaudeJob(req, res);

    const failed = await waitForFailedJob();
    const reason = JSON.parse(failed.job_reason_failure) as {
      code: string;
      cards_used: number;
      limit: number;
    };
    expect(reason.code).toBe('monthly_limit');
    expect(reason.cards_used).toBe(80);
    expect(reason.limit).toBe(100);
    expect(incrementSpy).not.toHaveBeenCalled();
    expect(mockStorageUploadFile).not.toHaveBeenCalled();
  });
});

describe('UploadService.restartClaudeJob — mid-loop credit trip with salvage', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let db: Knex;
  let workspaceBase: string;

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-salvage-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    mockStorageUploadFile.mockClear();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    const workspaceDir = path.join(workspaceBase, 'job-obj-salvage');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'page.html'),
      '<html><body>Q/A</body></html>'
    );
    fs.writeFileSync(path.join(workspaceDir, 'deck.apkg'), Buffer.from('apkg'));
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function waitForUpload(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      if (mockStorageUploadFile.mock.calls.length > 0) {
        return;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it('ships the cards salvaged before the trip instead of discarding them', async () => {
    await db('jobs').insert({
      owner: '42',
      object_id: 'job-obj-salvage',
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });
    mockGenerateDeckInfo.mockRejectedValue(
      new AiCreditsTrippedWithSalvage([
        { name: 'Deck', cards: [{ front: 'q', back: 'a' }] },
      ] as unknown as DeckInfo[])
    );

    const service = new UploadService(
      buildRepository(),
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = {
      params: { jobId: 'job-obj-salvage' },
      body: {},
    } as unknown as express.Request;
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await service.restartClaudeJob(req, res);
    await waitForUpload();
    await waitForRestartToSettle(db, 'job-obj-salvage');

    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
  });
});

describe('UploadService.restartClaudeJob — a file Claude declined', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let db: Knex;
  let workspaceBase: string;
  const objectId = 'job-obj-declined';

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(
      path.join(os.tmpdir(), 'restart-declined-base-')
    );
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockGenerateDeckInfo.mockReset();
    mockStorageUploadFile.mockClear();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
    });
    const workspaceDir = path.join(workspaceBase, objectId);
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'kept.html'),
      '<html><body>Kept page</body></html>'
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'declined.html'),
      '<html><body>Declined page</body></html>'
    );
    fs.writeFileSync(path.join(workspaceDir, 'deck.apkg'), Buffer.from('apkg'));
    await db('jobs').insert({
      owner: '42',
      object_id: objectId,
      title: 'Deck',
      type: 'claude',
      status: 'done',
      last_edited_time: new Date(),
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function restart(
    repository: IUploadRepository = buildRepository()
  ): Promise<void> {
    const service = new UploadService(
      repository,
      new JobRepository(db),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = {
      params: { jobId: objectId },
      body: {},
    } as unknown as express.Request;
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;
    await service.restartClaudeJob(req, res);
    await waitForRestartToSettle(db, objectId);
  }

  it('ships the other file when Claude declines one of two', async () => {
    mockGenerateDeckInfo.mockImplementation(async (html: string) => {
      if (html.includes('Declined page')) throw new ClaudeRefusalError();
      return [
        { name: 'Deck', cards: [{ name: 'q', back: 'a' }] },
      ] as unknown as DeckInfo[];
    });

    await restart();

    expect(mockGenerateDeckInfo).toHaveBeenCalledTimes(2);
    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
  });

  it('names the declined file on My decks after the restart', async () => {
    mockGenerateDeckInfo.mockImplementation(async (html: string) => {
      if (html.includes('Declined page')) throw new ClaudeRefusalError();
      return [
        { name: 'Deck', cards: [{ name: 'q', back: 'a' }] },
      ] as unknown as DeckInfo[];
    });
    const repository = buildRepository();
    const update = vi.spyOn(repository, 'update');

    await restart(repository);

    expect(update).toHaveBeenCalledWith(
      42,
      'deck.apkg',
      expect.any(String),
      expect.any(Number),
      null,
      { skippedAiFiles: [{ name: 'declined.html', reason: 'declined' }] }
    );
  });

  it('fails with the refusal when the other file makes no cards', async () => {
    mockGenerateDeckInfo.mockImplementation(async (html: string) => {
      if (html.includes('Declined page')) throw new ClaudeRefusalError();
      return [];
    });

    await restart();

    const row = await db('jobs').where({ object_id: objectId }).first();
    expect(row.status).toBe('failed');
    expect(row.job_reason_failure).toBe(CLAUDE_REFUSAL_USER_MESSAGE);
    expect(mockStorageUploadFile).not.toHaveBeenCalled();
  });

  it('ships the other file when one holds only images', async () => {
    mockGenerateDeckInfo.mockImplementation(async (html: string) => {
      if (html.includes('Declined page')) throw new ImageOnlyContentError();
      return [
        { name: 'Deck', cards: [{ name: 'q', back: 'a' }] },
      ] as unknown as DeckInfo[];
    });

    await restart();

    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
  });

  it('still fails the restart when a scanned PDF had no readable page images', async () => {
    mockGenerateDeckInfo.mockImplementation(async (html: string) => {
      if (html.includes('Declined page')) {
        throw new EmptyContentError(EMPTY_CONTENT_UPLOAD_MESSAGE);
      }
      return [
        { name: 'Deck', cards: [{ name: 'q', back: 'a' }] },
      ] as unknown as DeckInfo[];
    });

    await restart();

    const row = await db('jobs').where({ object_id: objectId }).first();
    expect(row.status).toBe('failed');
    expect(mockStorageUploadFile).not.toHaveBeenCalled();
  });

  it('fails a one-file restart Claude declined with the refusal copy', async () => {
    fs.rmSync(path.join(workspaceBase, objectId, 'kept.html'));
    mockGenerateDeckInfo.mockRejectedValue(new ClaudeRefusalError());

    await restart();

    const row = await db('jobs').where({ object_id: objectId }).first();
    expect(row.status).toBe('failed');
    expect(row.job_reason_failure).toBe(CLAUDE_REFUSAL_USER_MESSAGE);
    expect(mockGenerateDeckInfo).toHaveBeenCalledTimes(1);
  });

  it('still fails the restart on an outage in one file', async () => {
    mockGenerateDeckInfo.mockImplementation(async (html: string) => {
      if (html.includes('Declined page')) throw new Error('overloaded');
      return [
        { name: 'Deck', cards: [{ name: 'q', back: 'a' }] },
      ] as unknown as DeckInfo[];
    });

    await restart();

    const row = await db('jobs').where({ object_id: objectId }).first();
    expect(row.status).toBe('failed');
    expect(mockStorageUploadFile).not.toHaveBeenCalled();
  });
});

describe('UploadService.handleUpload — signup_origin attribution', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  function mockSingleDeck(cardCount: number) {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ packages: [{ name: 'deck', cardCount }] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  function firstTouchCookie(landingPath: string) {
    return JSON.stringify({ landingPath });
  }

  it('stamps the resolved signup_origin on upload_started and conversion_succeeded from the first_touch cookie', async () => {
    mockSingleDeck(12);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { first_touch: firstTouchCookie('/pricing') },
    } as Partial<express.Request>);
    const { res, capturedStatus } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(trackMock).toHaveBeenCalledWith(
      'upload_started',
      expect.objectContaining({
        props: expect.objectContaining({ signup_origin: '/pricing' }),
      })
    );
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ signup_origin: '/pricing' }),
      })
    );
  });

  it('stamps the resolved signup_origin on conversion_failed for an over-limit upload', async () => {
    mockSingleDeck(30);
    const usersRepo = buildUsersRepo({
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 80, month_started_at: new Date() }),
    });

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      cookies: { first_touch: firstTouchCookie('/photo-to-deck') },
    } as Partial<express.Request>);
    const { res } = buildResponse();
    (res.redirect as unknown as Mock).mockReturnValue(res);
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'monthly_limit',
          signup_origin: '/photo-to-deck',
        }),
      })
    );
  });

  it('stamps signup_origin=null when the request carries no first_touch cookie', async () => {
    mockSingleDeck(12);

    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'upload_started',
      expect.objectContaining({
        props: expect.objectContaining({ signup_origin: null }),
      })
    );
  });
});

describe('UploadService.handleUpload — in-flight duplicate guard', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockWorkspaceId = 'guard-ws-id';
  });

  function buildJobRepo(): JobRepository {
    return {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;
  }

  function buildService() {
    return new UploadService(
      buildRepository(),
      buildJobRepo(),
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
  }

  function buildAiRequest(contents: string, name = 'chapter.pdf') {
    return buildRequest({
      files: [
        {
          originalname: name,
          mimetype: 'application/pdf',
          size: contents.length,
          buffer: Buffer.from(contents),
        },
      ],
      body: { 'claude-ai-flashcards': 'true' },
    } as unknown as Partial<express.Request>);
  }

  function buildPayingResponse() {
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).owner = 42;
    (built.res.locals as Record<string, unknown>).patreon = true;
    return built;
  }

  it('rejects a second identical upload while the first is still converting', async () => {
    let finishFirst: (() => void) | undefined;
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn(
          () =>
            new Promise((resolve) => {
              finishFirst = () => resolve({ packages: [] });
            })
        ),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = buildService();
    const firstRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('same bytes'), firstRes.res);
    expect(firstRes.capturedStatus()).toBe(202);

    const secondRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('same bytes'), secondRes.res);

    expect(secondRes.capturedStatus()).toBe(409);
    expect(secondRes.capturedJson()).toMatchObject({
      code: 'conversion_in_flight',
    });
    expect(MockGeneratePackagesUseCase).toHaveBeenCalledTimes(1);

    finishFirst?.();
  });

  it('allows different content to convert concurrently', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn(() => new Promise(() => {})),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = buildService();
    const firstRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('doc one'), firstRes.res);
    const secondRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('doc two'), secondRes.res);

    expect(firstRes.capturedStatus()).toBe(202);
    expect(secondRes.capturedStatus()).toBe(202);
  });

  describe('behind the upload cleanup', () => {
    let uploadDir: string;
    let server: http.Server;
    let url: string;
    let jobReads: Promise<string[]>[];
    let releaseJobs: () => void;

    beforeEach(async () => {
      uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'async-hand-off-'));
      jobReads = [];
      const jobsMayRead = new Promise<void>((resolve) => {
        releaseJobs = resolve;
      });
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return {
          execute: vi.fn((_paying: boolean, files: UploadedFile[]) => {
            jobReads.push(
              jobsMayRead.then(() =>
                Promise.all(
                  files.map((file) =>
                    fs.promises.readFile(file.path ?? '', 'utf8')
                  )
                )
              )
            );
            return new Promise(() => {});
          }),
        } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
      });
      const service = buildService();
      const app = express();
      app.post(
        '/api/upload/file',
        (_req, res, next) => {
          res.locals.owner = 42;
          res.locals.patreon = true;
          next();
        },
        removeUnclaimedUploads(uploadDir),
        multer({ dest: uploadDir }).array('pakker'),
        async (req, res) => {
          await service.handleUpload(req, res);
        }
      );
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const { port } = server.address() as AddressInfo;
      url = `http://127.0.0.1:${port}/api/upload/file`;
    });

    afterEach(async () => {
      releaseJobs();
      await Promise.allSettled(jobReads);
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(uploadDir, { recursive: true, force: true });
    });

    function aiUpload(contents: string) {
      const body = new FormData();
      body.append('pakker', new Blob([contents]), 'chapter.pdf');
      body.append('claude-ai-flashcards', 'true');
      return fetch(url, { method: 'POST', body });
    }

    it('keeps the files of an accepted job until the job has read them', async () => {
      const response = await aiUpload('accepted bytes');

      expect(response.status).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fs.readdirSync(uploadDir)).toHaveLength(1);
      releaseJobs();
      expect(await Promise.all(jobReads)).toEqual([['accepted bytes']]);
    });

    it('removes the files of a duplicate refused while the first job runs', async () => {
      const first = await aiUpload('same bytes');
      expect(first.status).toBe(202);
      const [firstFile] = fs.readdirSync(uploadDir);

      const duplicate = await aiUpload('same bytes');

      expect(duplicate.status).toBe(409);
      await vi.waitFor(() => {
        expect(fs.readdirSync(uploadDir)).toEqual([firstFile]);
      });
    });
  });

  it('releases the guard when the conversion finishes, allowing a re-upload', async () => {
    let finishFirst: (() => void) | undefined;
    MockGeneratePackagesUseCase.mockImplementationOnce(function () {
      return {
        execute: vi.fn(
          () =>
            new Promise((_, reject) => {
              finishFirst = () => reject(new EmptyDeckError());
            })
        ),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    }).mockImplementation(function () {
      return {
        execute: vi.fn(() => new Promise(() => {})),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = buildService();
    const firstRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('retry bytes'), firstRes.res);

    finishFirst?.();
    await new Promise((resolve) => setImmediate(resolve));

    const retryRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('retry bytes'), retryRes.res);
    expect(retryRes.capturedStatus()).toBe(202);
  });

  it('never blocks two different users uploading the same content', async () => {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn(() => new Promise(() => {})),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });

    const service = buildService();
    const firstRes = buildPayingResponse();
    await service.handleUpload(buildAiRequest('shared bytes'), firstRes.res);

    const otherUser = buildPayingResponse();
    (otherUser.res.locals as Record<string, unknown>).owner = 43;
    await service.handleUpload(buildAiRequest('shared bytes'), otherUser.res);

    expect(otherUser.capturedStatus()).toBe(202);
  });
});

describe('UploadService.handleUpload — image uploads route through vision', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  const ONE_BY_ONE_PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    trackMock.mockClear();
    mockWorkspaceId = 'image-ws-id';
  });

  function buildVisionUseCase(execute: Mock) {
    return { execute } as unknown as PhotoToFlashcardsUseCase;
  }

  function buildServiceWithVision(vision: PhotoToFlashcardsUseCase) {
    return new UploadService(
      buildRepository(),
      {
        create: vi.fn().mockResolvedValue(undefined),
      } as unknown as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ photoToFlashcards: vision })
    );
  }

  function buildImageRequest(overrides: Partial<express.Request> = {}) {
    return buildRequest({
      files: [
        {
          originalname: 'lecture-slide.png',
          mimetype: 'image/png',
          size: 2048,
          buffer: Buffer.from(ONE_BY_ONE_PNG_BASE64, 'base64'),
        },
      ],
      body: {},
      ...overrides,
    } as unknown as Partial<express.Request>);
  }

  function signedInResponse() {
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).owner = 42;
    return built;
  }

  it('converts a single-image upload through the vision pipeline and returns the apkg', async () => {
    const apkgPath = path.join(os.tmpdir(), `vision-upload-${Date.now()}.apkg`);
    const apkgBytes = Buffer.from('fake-apkg-bytes');
    fs.writeFileSync(apkgPath, apkgBytes);
    const execute = vi.fn().mockResolvedValue({
      apkgPath,
      cardCount: 7,
      estimatedCostUsd: 0.01,
      tileCount: 1,
      mcqCount: 0,
      mcqSkippedCount: 0,
    });
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res, capturedStatus, capturedSend } = signedInResponse();

    await service.handleUpload(buildImageRequest(), res);

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        imageBase64: ONE_BY_ONE_PNG_BASE64,
        mediaType: 'image/png',
        owner: '42',
        imageDimensions: { width: 1, height: 1 },
        usageSurface: 'photo_to_deck_upload',
      })
    );
    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).toEqual(apkgBytes);
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({ userId: 42 })
    );
  });

  it('records an image it cannot decode as one empty-deck failure', async () => {
    const service = buildServiceWithVision(buildVisionUseCase(vi.fn()));
    const { res } = signedInResponse();

    await service.handleUpload(
      buildImageRequest({
        files: [
          {
            originalname: 'lecture-slide.png',
            mimetype: 'image/png',
            size: 16,
            buffer: Buffer.from('not an image at all'),
          },
        ],
      } as unknown as Partial<express.Request>),
      res
    );

    const failures = trackMock.mock.calls.filter(
      ([name]) => name === 'conversion_failed'
    );
    expect(failures).toEqual([
      [
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({
            reason: 'empty_deck',
            empty_reason: 'no_content',
          }),
        }),
      ],
    ]);
  });

  it('names the deck as an attachment, which sets the streamed type, and sets no type of its own', async () => {
    const apkgPath = path.join(os.tmpdir(), `vision-type-${Date.now()}.apkg`);
    fs.writeFileSync(apkgPath, Buffer.from('fake-apkg-bytes'));
    const execute = vi.fn().mockResolvedValue({
      apkgPath,
      cardCount: 7,
      estimatedCostUsd: 0.01,
      tileCount: 1,
      mcqCount: 0,
      mcqSkippedCount: 0,
    });
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res } = signedInResponse();

    await service.handleUpload(buildImageRequest(), res);

    expect(res.attachment).toHaveBeenCalledWith('/lecture-slide');
    expect(res.set).not.toHaveBeenCalledWith('Content-Type', expect.anything());
  });

  it('surfaces the vision quota error with its status instead of a silent failure', async () => {
    const quotaError = Object.assign(
      new Error(
        "Free plan is 5 photos per month. You've used 5. Paid plans include AI credits for more."
      ),
      { status: 429, used: 5, limit: 5 }
    );
    const execute = vi.fn().mockRejectedValue(quotaError);
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res, capturedStatus, capturedJson } = signedInResponse();

    await service.handleUpload(buildImageRequest(), res);

    expect(capturedStatus()).toBe(429);
    const body = capturedJson() as {
      code: string;
      message: string;
      limit?: number;
    };
    expect(body.code).toBe('image_conversion_failed');
    expect(body.limit).toBe(5);
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'image_429' }),
      })
    );
  });

  it('answers a readable photo that yields no cards with 422 no_cards_generated, not unreadable', async () => {
    const execute = vi.fn().mockRejectedValue(makeNoCardsGeneratedError());
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res, capturedStatus, capturedJson } = signedInResponse();

    await service.handleUpload(buildImageRequest(), res);

    expect(execute).toHaveBeenCalledWith(
      expect.not.objectContaining({ mode: expect.anything() })
    );
    expect(capturedStatus()).toBe(422);
    expect(capturedJson()).toEqual({
      code: 'no_cards_generated',
      message:
        'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.',
    });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'image_no_cards_generated',
        }),
      })
    );
  });

  it('answers an expected vision failure on a signed-in image upload without logging an error', async () => {
    const parseError = Object.assign(
      new Error('We could not read cards from this photo.'),
      { name: 'ClaudeParseError' }
    );
    const execute = vi.fn().mockRejectedValue(parseError);
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res, capturedStatus, capturedJson } = signedInResponse();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await service.handleUpload(buildImageRequest(), res);

    const errorCalls = errorSpy.mock.calls.length;
    errorSpy.mockRestore();
    expect(errorCalls).toBe(0);
    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      code: 'unknown',
      message: 'We could not read cards from this photo.',
    });
  });

  it('answers a photo deck-builder crash on a signed-in image upload with its fixed message', async () => {
    const crash = new PythonExitError(
      'Something broke on our end building this deck. Try again. If it keeps failing, email support@2anki.net.',
      {
        kind: 'unknown',
        rawOutput: "FileNotFoundError: '/tmp/ws/What is photosynthesis.png'",
        code: 1,
      }
    );
    const execute = vi.fn().mockRejectedValue(crash);
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res, capturedStatus, capturedJson } = signedInResponse();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await service.handleUpload(buildImageRequest(), res);

    const logged = errorSpy.mock.calls.map((call) =>
      call.map(String).join(' ')
    );
    errorSpy.mockRestore();
    expect(capturedStatus()).toBe(500);
    expect(capturedJson()).toEqual({
      code: 'deck_builder_crash',
      message:
        'Something broke on our end building this deck. Try again. If it keeps failing, email support@2anki.net.',
    });
    expect(logged.join('\n')).not.toContain('photosynthesis');
  });

  describe('with the real photo use case and an empty vision reply', () => {
    const NO_CARDS =
      'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.';

    function realVisionUseCase() {
      const events = {
        countByNameForUser: vi.fn().mockResolvedValue(0),
      } as unknown as IEventsRepository;
      return new PhotoToFlashcardsUseCase(events);
    }

    beforeEach(() => {
      resetAiBudgetEdge();
      creditLedger.faked = true;
      mockVisionCreate.mockReset();
      mockVisionCreate.mockResolvedValue({
        model: 'claude-sonnet-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '[]' }],
        usage: { input_tokens: 100, output_tokens: 2 },
      });
    });

    afterEach(() => {
      creditLedger.faked = false;
      resetAiBudgetEdge();
      mockVisionCreate.mockReset();
    });

    it('answers a single-image upload with the no-cards 422 and makes no read', async () => {
      const service = buildServiceWithVision(realVisionUseCase());
      const { res, capturedStatus, capturedJson } = signedInResponse();

      await service.handleUpload(buildImageRequest(), res);

      expect(mockVisionCreate).toHaveBeenCalledTimes(1);
      expect(capturedStatus()).toBe(422);
      expect(capturedJson()).toEqual({
        code: 'no_cards_generated',
        message: NO_CARDS,
      });
      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          props: expect.objectContaining({
            reason: 'image_no_cards_generated',
          }),
        })
      );
      expect(trackMock.mock.calls.map(([name]) => name)).not.toContain(
        'photo_options_offered'
      );
    });

    it('refuses a single-image upload once the AI credits are spent and makes no model call', async () => {
      spendEveryCredit();
      const service = buildServiceWithVision(realVisionUseCase());
      const { res, capturedStatus, capturedJson } = signedInResponse();

      await service.handleUpload(buildImageRequest(), res);

      expect(capturedStatus()).toBe(402);
      expect(capturedJson()).toMatchObject({ code: 'ai_credits_exhausted' });
      expect(aiBudgetEdge.readUserIds).toEqual(expect.arrayContaining([42]));
      expect(mockVisionCreate).not.toHaveBeenCalled();
    });

    it('answers MCP convert_to_deck with an image URL with the no-cards error and makes no read', async () => {
      const download = vi.spyOn(instrumentedAxios, 'get').mockResolvedValue({
        data: Buffer.from(ONE_BY_ONE_PNG_BASE64, 'base64'),
      } as never);
      const uploadService = buildServiceWithVision(realVisionUseCase());
      const tools = new McpToolsService(
        { getJobsByOwner: vi.fn(async () => []) },
        {} as DownloadService,
        {} as ApkgPreviewService,
        (req, res) => uploadService.handleUpload(req, res),
        {} as StorageHandler,
        { persist: vi.fn() } as unknown as DeckPersistence,
        {} as PhotoToFlashcardsUseCase,
        buildUsersRepo(),
        {
          holdForPlan: (owner, file, cardCount, cardOptions, requestId) =>
            uploadService.holdConnectorDeckForPlan(
              owner,
              file,
              cardCount,
              cardOptions,
              requestId
            ),
          hasWaitingHold: async () => false,
          holdPartForPlan: async () => null,
        },
        'https://mcp.test'
      );

      const result = await tools.convertToDeck(
        { url: 'https://example.com/slide.png' },
        '42',
        { owner: 42 }
      );
      download.mockRestore();

      expect(mockVisionCreate).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        kind: 'error',
        code: 'no_cards_generated',
        message: NO_CARDS,
      });
    });
  });

  it('leaves an anonymous image upload on the image_only_no_text floor and never calls vision', async () => {
    const execute = vi.fn();
    const service = buildServiceWithVision(buildVisionUseCase(execute));
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(buildImageRequest(), res);

    expect(execute).not.toHaveBeenCalled();
    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe(
      'image_only_no_text'
    );
  });
});

describe('UploadService.handleUpload — stored card options', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  const guidEntries = [
    { blockId: 'block-a', sourcePageId: 'page-1', guid: 'block-guid-a' },
  ];

  function buildGuidLedger() {
    return {
      getAllForOwner: vi.fn().mockResolvedValue({ 'block-a': 'old-guid' }),
      getUploadIdentityForOwner: vi.fn().mockResolvedValue({}),
      record: vi.fn().mockResolvedValue(undefined),
      reissue: vi.fn().mockResolvedValue(undefined),
    };
  }

  function mockOneDeck() {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [{ name: 'deck', cardCount: 1, guidEntries }],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  it('re-keys through a stored block-id-identity the body never sent', async () => {
    mockOneDeck();
    const guidLedger = buildGuidLedger();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardOptions: vi
          .fn()
          .mockResolvedValue({ 'block-id-identity': 'true' }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(guidLedger.reissue).toHaveBeenCalledWith(42, guidEntries);
  });

  it('lets a stored block-id-identity beat a stale false from the browser', async () => {
    mockOneDeck();
    const guidLedger = buildGuidLedger();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardOptions: vi
          .fn()
          .mockResolvedValue({ 'block-id-identity': 'true' }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest({
      body: { 'block-id-identity': 'false' },
    } as Partial<express.Request>);
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(guidLedger.reissue).toHaveBeenCalledWith(42, guidEntries);
    expect(guidLedger.record).not.toHaveBeenCalled();
  });

  it('fills an ordinary option the body omits from the stored options', async () => {
    mockOneDeck();
    const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardOptions: vi.fn().mockResolvedValue({ template: 'custom' }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({
        settings: { attachCustomTemplates } as unknown as ISettingsRepository,
      })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(attachCustomTemplates).toHaveBeenCalledWith(
      '42',
      expect.objectContaining({ template: 'custom' })
    );
  });

  it('applies a stored promote-nested-toggles to a connector upload that does not send it', async () => {
    mockOneDeck();
    const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardOptions: vi
          .fn()
          .mockResolvedValue({ 'promote-nested-toggles': 'true' }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({
        settings: { attachCustomTemplates } as unknown as ISettingsRepository,
      })
    );
    const req = buildRequest();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).mcp_auth = true;

    await service.handleUpload(req, res);

    expect(attachCustomTemplates).toHaveBeenCalledWith(
      '42',
      expect.objectContaining({ promoteNestedToggles: true })
    );
  });

  it.each([
    { from: 'the app', stored: 'true', expected: true },
    { from: 'the app', stored: 'false', expected: false },
    { from: 'the connector', stored: 'true', expected: true },
    { from: 'the connector', stored: 'false', expected: false },
  ])(
    'applies a stored claude-ai-flashcards $stored to an upload from $from that does not send it',
    async ({ from, stored, expected }) => {
      mockOneDeck();
      const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
      let settle: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const service = new UploadService(
        buildRepository(),
        {
          create: vi.fn().mockResolvedValue(undefined),
          updateJobStatus: vi.fn(async (_id, _owner, status: string) => {
            if (status === 'failed' || status === 'done') settle();
          }),
          findJobById: vi.fn().mockResolvedValue({ id: 7 }),
          deleteJob: vi.fn().mockResolvedValue(undefined),
          deleteRunningJob: vi.fn().mockResolvedValue(1),
        } as unknown as JobRepository,
        buildUsersRepo({
          getCardOptions: vi
            .fn()
            .mockResolvedValue({ 'claude-ai-flashcards': stored }),
        } as unknown as Partial<UsersRepository>),
        ...fakeUploadServiceDeps({
          settings: { attachCustomTemplates } as unknown as ISettingsRepository,
        })
      );
      const req = buildRequest({
        body: from === 'the app' ? { source: 'app' } : {},
      } as Partial<express.Request>);
      const { res } = buildResponse();
      Object.assign(res.locals as Record<string, unknown>, {
        owner: 42,
        subscriber: true,
        mcp_auth: from === 'the connector',
      });

      await service.handleUpload(req, res);
      if (expected) await settled;

      expect(attachCustomTemplates).toHaveBeenCalledWith(
        '42',
        expect.objectContaining({ claudeAIFlashcards: expected })
      );
    }
  );

  it('lets the browser win for an ordinary option it did send', async () => {
    mockOneDeck();
    const attachCustomTemplates = vi.fn().mockResolvedValue(undefined);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardOptions: vi.fn().mockResolvedValue({ template: 'stored' }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({
        settings: { attachCustomTemplates } as unknown as ISettingsRepository,
      })
    );
    const req = buildRequest({
      body: { template: 'custom' },
    } as Partial<express.Request>);
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await service.handleUpload(req, res);

    expect(attachCustomTemplates).toHaveBeenCalledWith(
      '42',
      expect.objectContaining({ template: 'custom' })
    );
  });

  it('carries the stored style change time into an MCP conversion', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1793275200 * 1000);
    try {
      const execute = vi.fn().mockResolvedValue({
        packages: [{ name: 'deck', cardCount: 1, guidEntries }],
      });
      MockGeneratePackagesUseCase.mockImplementation(function () {
        return { execute } as unknown as InstanceType<
          typeof GeneratePackagesUseCase
        >;
      });
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo({
          getCardOptions: vi.fn().mockResolvedValue({
            'font-size': '32',
            'style-changed-at': '1793000000',
          }),
        } as unknown as Partial<UsersRepository>),
        ...fakeUploadServiceDeps({})
      );
      const req = buildRequest({
        body: {
          deckName: 'MCP deck',
          ...mcpOptionsToCardSettings({ noteType: 'basic' }),
        },
      } as Partial<express.Request>);
      const { res } = buildResponse();
      Object.assign(res.locals as Record<string, unknown>, {
        owner: 42,
        mcp_auth: true,
      });

      await service.handleUpload(req, res);

      expect(execute.mock.calls[0][2]).toMatchObject({
        fontSize: '32',
        styleChangedAt: 1793000000,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives a signed-out pass holder resuming an AI preview no style change time', async () => {
    const execute = vi.fn().mockResolvedValue({
      packages: [{ name: 'deck', cardCount: 1, guidEntries }],
    });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({})
    );
    const file = {
      originalname: 'notes.html',
      size: 13,
      buffer: Buffer.from('<html></html>'),
    } as unknown as Parameters<
      UploadService['convertStoredFileWithAiForPass']
    >[1];

    await service.convertStoredFileWithAiForPass(7, file, 'req-1');

    expect(execute.mock.calls[0][2]).toMatchObject({
      claudeAIFlashcards: true,
      styleChangedAt: 0,
    });
  });

  it('never reads stored options for an anonymous upload', async () => {
    mockOneDeck();
    const getCardOptions = vi
      .fn()
      .mockResolvedValue({ 'block-id-identity': 'true' });
    const guidLedger = buildGuidLedger();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({ getCardOptions } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({ guidLedger })
    );
    const req = buildRequest();
    const { res } = buildResponse();

    await service.handleUpload(req, res);

    expect(getCardOptions).not.toHaveBeenCalled();
    expect(guidLedger.reissue).not.toHaveBeenCalled();
  });
});

describe('UploadService.handleSyncUpload — persisted copy for a signed-in owner', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    mockStorageUploadFile.mockClear();
    trackMock.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [{ name: 'deck', cardCount: 12 }],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  });

  function exposedHeaders(res: express.Response): string {
    const call = (res.set as Mock).mock.calls.find(
      ([name]) => name === 'Access-Control-Expose-Headers'
    );
    return call?.[1] ?? '';
  }

  it('persists the built deck, records an uploads row, and advertises the key', async () => {
    const update = vi.fn().mockResolvedValue([]);
    const usersRepo = buildUsersRepo();
    const service = new UploadService(
      { ...buildRepository(), update },
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedSend } = buildResponse();
    res.locals.owner = 42;
    res.locals.requestId = 'req-4271';

    await service.handleUpload(req, res);

    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
    const [key, body] = mockStorageUploadFile.mock.calls[0] as [string, Buffer];
    expect(key).toMatch(/\.apkg$/);
    expect(body).toEqual(Buffer.from('fake-apkg'));
    expect(update).toHaveBeenCalledWith(
      42,
      'deck',
      key,
      expect.any(Number),
      null,
      { droppedImageCount: 0, imageDropReason: null }
    );
    expect(res.set).toHaveBeenCalledWith('X-Download-Key', key);
    expect(exposedHeaders(res)).toContain('X-Download-Key');
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledTimes(1);
  });

  it('keeps streaming for an anonymous upload without persisting or advertising a key', async () => {
    const update = vi.fn().mockResolvedValue([]);
    const service = new UploadService(
      { ...buildRepository(), update },
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedSend } = buildResponse();

    await service.handleUpload(req, res);

    expect(mockStorageUploadFile).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(res.set).not.toHaveBeenCalledWith(
      'X-Download-Key',
      expect.anything()
    );
    expect(exposedHeaders(res)).not.toContain('X-Download-Key');
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
  });

  it('still sends the deck when the copy cannot be persisted', async () => {
    mockStorageUploadFile.mockRejectedValueOnce(new Error('storage down'));
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest();
    const { res, capturedStatus, capturedSend } = buildResponse();
    res.locals.owner = 42;

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
    expect(res.set).not.toHaveBeenCalledWith(
      'X-Download-Key',
      expect.anything()
    );
  });
});

describe('UploadService.handleSyncUpload — anonymous recovery copy (#4651)', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  const token = '3f2b8c1e-9a4d-4e7f-8b21-5c6d7e8f9a0b';

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    mockStorageUploadFile.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          packages: [{ name: 'deck', cardCount: 12 }],
          warnings: [],
        }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  });

  function buildService() {
    return new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
  }

  it('stores the finished deck under the key the visitor can rebuild', async () => {
    const req = buildRequest({
      cookies: { anon_id: 'anon-recover' },
      headers: { 'x-recovery-token': token },
    });
    const { res, capturedSend } = buildResponse();

    await buildService().handleUpload(req, res);

    expect(mockStorageUploadFile).toHaveBeenCalledWith(
      anonRecoveryKey('anon-recover', token),
      Buffer.from('fake-apkg')
    );
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
  });

  it.each([
    ['no token header', { cookies: { anon_id: 'anon-recover' }, headers: {} }],
    [
      'a malformed token',
      {
        cookies: { anon_id: 'anon-recover' },
        headers: { 'x-recovery-token': '../held/x' },
      },
    ],
    ['no anon_id cookie', { headers: { 'x-recovery-token': token } }],
  ])('stores nothing with %s', async (_label, overrides) => {
    const req = buildRequest(overrides as Partial<express.Request>);
    const { res, capturedSend } = buildResponse();

    await buildService().handleUpload(req, res);

    expect(mockStorageUploadFile).not.toHaveBeenCalled();
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
  });

  it('stores no recovery copy for a signed-in owner', async () => {
    const req = buildRequest({
      cookies: { anon_id: 'anon-recover' },
      headers: { 'x-recovery-token': token },
    });
    const { res } = buildResponse();
    res.locals.owner = 42;

    await buildService().handleUpload(req, res);

    const keys = mockStorageUploadFile.mock.calls.map(([key]) => key);
    expect(keys).not.toContain(anonRecoveryKey('anon-recover', token));
  });

  it('still sends the deck when the recovery copy cannot be stored', async () => {
    mockStorageUploadFile.mockRejectedValueOnce(new Error('storage down'));
    const req = buildRequest({
      cookies: { anon_id: 'anon-recover' },
      headers: { 'x-recovery-token': token },
    });
    const { res, capturedStatus, capturedSend } = buildResponse();

    await buildService().handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
  });
});

describe('UploadService.saveRecoveredDeck — a signed-out deck moved to the account (#5042)', () => {
  beforeEach(() => {
    mockStorageUploadFile.mockClear();
    mockStorageUniqify.mockClear();
  });

  function buildServiceWith(repository: IUploadRepository) {
    return new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
  }

  it('stores the deck under an owner key and adds it to My decks', async () => {
    const repository = buildRepository();
    const update = vi.spyOn(repository, 'update');
    const apkg = Buffer.from('fake-apkg');

    const key = await buildServiceWith(repository).saveRecoveredDeck(
      '7',
      'Biology.apkg',
      apkg,
      'req-1'
    );

    expect(key).toBe('test-key.apkg');
    expect(mockStorageUniqify).toHaveBeenCalledWith('req-1', '7', 200, 'apkg');
    expect(mockStorageUploadFile).toHaveBeenCalledWith('test-key.apkg', apkg);
    expect(update).toHaveBeenCalledWith(
      7,
      'Biology.apkg',
      'test-key.apkg',
      expect.any(Number),
      null,
      { droppedImageCount: 0, imageDropReason: null }
    );
  });

  it('returns no key when the deck cannot be stored', async () => {
    mockStorageUploadFile.mockRejectedValueOnce(new Error('storage down'));
    const repository = buildRepository();
    const update = vi.spyOn(repository, 'update');

    const key = await buildServiceWith(repository).saveRecoveredDeck(
      '7',
      'Biology.apkg',
      Buffer.from('fake-apkg'),
      undefined
    );

    expect(key).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('UploadService.handleUpload — image drops without a vision path (#4400)', () => {
  const imageFile = (name: string) =>
    ({
      originalname: name,
      mimetype: 'image/png',
      size: 2048,
      path: `/tmp/${name}`,
    }) as unknown as Express.Multer.File;

  it('answers an anonymous photo drop with the Photo to Deck pointer before any parse', async () => {
    const execute = vi.fn().mockResolvedValue({ packages: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [imageFile('lecture-page.png')],
      cookies: { anon_id: 'anon-photo', cookie_consent: 'granted' },
    } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe(
      'image_only_no_text'
    );
    expect(execute).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
    expect(trackMock).toHaveBeenCalledWith(
      'image_only_no_text_shown',
      expect.objectContaining({ anonymousId: 'anon-photo' })
    );
  });

  it('answers a signed-in multi-photo drop the same way instead of parsing', async () => {
    const execute = vi.fn().mockResolvedValue({ packages: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const req = buildRequest({
      files: [imageFile('one.png'), imageFile('two.png')],
    } as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();
    res.locals.owner = 42;

    await service.handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect((capturedJson() as { code: string }).code).toBe(
      'image_only_no_text'
    );
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('resolveUploadWarning — a file Claude made no cards from', () => {
  it('names the file and why', () => {
    expect(
      resolveUploadWarning(
        ['ai-file-failed:declined:lecture.pdf', 'stray-cloze:2'],
        null
      )
    ).toBe(
      'No cards from lecture.pdf: the AI declined it, so reword or remove the part it would not answer. The other files are in your deck.'
    );
  });

  it('ranks the credits stop first', () => {
    expect(
      resolveUploadWarning(
        ['ai-file-failed:declined:lecture.pdf', 'ai-credits-exhausted'],
        null
      )
    ).toBe(resolveUploadWarning(['ai-credits-exhausted'], null));
  });

  it('never shows the code for a file whose name mentions a password', () => {
    expect(
      resolveUploadWarning(
        ['ai-file-failed:declined:password-protected notes.pdf'],
        null
      )
    ).toBe(
      'No cards from password-protected notes.pdf: the AI declined it, so reword or remove the part it would not answer. The other files are in your deck.'
    );
  });
});

describe('resolveUploadWarning — stray cloze markup', () => {
  it('turns the coded count into user copy, summing across decks', () => {
    expect(resolveUploadWarning(['stray-cloze:2', 'stray-cloze:1'], null)).toBe(
      '3 cards contain cloze syntax like {{c1::text}} but cloze mode is off, so the braces show on the card. Turn on cloze mode and convert again.'
    );
  });

  it('uses the singular for one card', () => {
    expect(resolveUploadWarning(['stray-cloze:1'], null)).toMatch(
      /^1 card contains cloze syntax/
    );
  });

  it('keeps the markdown heuristic warning ahead of stray cloze', () => {
    expect(
      resolveUploadWarning(['stray-cloze:1', 'markdown-heuristic'], null)
    ).toMatch(/heuristic detection/);
  });
});

describe('resolveUploadWarning — package over the AnkiWeb sync limit', () => {
  it('turns the coded size into the sync warning and ranks it first', () => {
    expect(
      resolveUploadWarning(
        ['markdown-heuristic', 'apkg-over-100mb:210.4'],
        null
      )
    ).toBe(
      "This deck is 210.4 MB. AnkiWeb won't sync packages over 100 MB, so split it into smaller decks before syncing."
    );
  });
});

describe('resolveUploadWarning — notes sharing a guid', () => {
  it('turns the coded count into user copy, summing across packages', () => {
    expect(
      resolveUploadWarning(['duplicate-guid:2', 'duplicate-guid:1'], null)
    ).toMatch(/^3 cards are exact duplicates/);
  });

  it('ranks below the sync-size warning and above the markdown heuristic', () => {
    expect(
      resolveUploadWarning(['duplicate-guid:1', 'apkg-over-100mb:210.4'], null)
    ).toMatch(/^This deck is 210.4 MB/);
    expect(
      resolveUploadWarning(
        ['markdown-heuristic', 'stray-cloze:2', 'duplicate-guid:1'],
        null
      )
    ).toMatch(/^1 card is an exact duplicate/);
  });
});

describe('resolveUploadWarning — AI credits exhausted', () => {
  it('falls back to the no-reset line when the balance read fails (null)', () => {
    const text = resolveUploadWarning(
      ['markdown-heuristic', 'ai-credits-exhausted'],
      null
    );
    expect(text).toMatch(/built without AI/);
    expect(text).not.toMatch(/free/);
    expect(text).not.toMatch(/reset/);
    expect(text).not.toMatch(/90 days/);
  });

  it('points a subscription plan at its own reset, never a free one', () => {
    const text = resolveUploadWarning(
      ['markdown-heuristic', 'ai-credits-exhausted'],
      'period'
    );
    expect(text).toMatch(/built without AI/);
    expect(text).not.toMatch(/free/);
    expect(text).toMatch(/Or wait for your plan's credits to reset\./);
  });

  it('promises a pass holder no reset, since a pass does not reset', () => {
    const text = resolveUploadWarning(
      ['markdown-heuristic', 'ai-credits-exhausted'],
      'pass'
    );
    expect(text).toMatch(/built without AI/);
    expect(text).not.toMatch(/free/);
    expect(text).not.toMatch(/reset/);
    expect(text).not.toMatch(/90 days/);
  });

  it('says a partly recovered zip may be missing files', () => {
    expect(resolveUploadWarning([ZIP_PARTLY_RECOVERED_WARNING], null)).toBe(
      ZIP_PARTLY_RECOVERED_WARNING_TEXT
    );
  });

  it.each([
    ['an oversize deck', 'apkg-over-100mb:210.4', /AnkiWeb won't sync/],
    ['a locked PDF', 'This PDF is password-protected.', /password-protected/],
    [
      'an AI-skipped file',
      'ai-file-failed:declined:lecture.pdf',
      /lecture\.pdf/,
    ],
  ])(
    'keeps %s ahead of the partly recovered note',
    (_label, warning, shown) => {
      expect(
        resolveUploadWarning([ZIP_PARTLY_RECOVERED_WARNING, warning], null)
      ).toMatch(shown);
    }
  );

  it('keeps the credits text ahead of the partly recovered note', () => {
    expect(
      resolveUploadWarning(
        [ZIP_PARTLY_RECOVERED_WARNING, 'ai-credits-exhausted'],
        null
      )
    ).toBe(resolveUploadWarning(['ai-credits-exhausted'], null));
  });

  it.each([
    ['duplicate cards', 'duplicate-guid:2'],
    ['Markdown parsing', 'markdown-heuristic'],
    ['stray cloze markers', 'stray-cloze:2'],
  ])('puts the partly recovered note ahead of %s', (_label, warning) => {
    expect(
      resolveUploadWarning([warning, ZIP_PARTLY_RECOVERED_WARNING], null)
    ).toBe(ZIP_PARTLY_RECOVERED_WARNING_TEXT);
  });

  it('says how many photos AI left unread when a zip hits a read cap', () => {
    expect(
      resolveUploadWarning(['zip-photo-reads-capped:zip:200:5:200'], null)
    ).toBe(
      zipPhotoReadsCappedWarningText({
        limit: 'zip',
        read: 200,
        notRead: 5,
        cap: 200,
      })
    );
  });

  it('puts the partly recovered note ahead of the photo read cap', () => {
    expect(
      resolveUploadWarning(
        ['zip-photo-reads-capped:zip:200:5:200', ZIP_PARTLY_RECOVERED_WARNING],
        null
      )
    ).toBe(ZIP_PARTLY_RECOVERED_WARNING_TEXT);
  });

  it('puts the photo read cap ahead of duplicate cards', () => {
    expect(
      resolveUploadWarning(
        ['duplicate-guid:2', 'zip-photo-reads-capped:month:0:2:2000'],
        null
      )
    ).toMatch(/AI image reads are used up/);
  });

  it('keeps the partly recovered text within the Latin-1 warning header', () => {
    expect(/^[\x20-\x7e]+$/.test(ZIP_PARTLY_RECOVERED_WARNING_TEXT)).toBe(true);
  });

  it('keeps the oversize warning ahead of the credits notice', () => {
    expect(
      resolveUploadWarning(
        ['ai-credits-exhausted', 'apkg-over-100mb:210.4'],
        null
      )
    ).toMatch(/AnkiWeb won't sync/);
  });

  it('keeps the locked-PDF notice ahead of the credits notice', () => {
    expect(
      resolveUploadWarning(
        ['ai-credits-exhausted', 'This PDF is password-protected.'],
        null
      )
    ).toMatch(/password-protected/);
  });
});

describe('UploadService.handleUpload — failure events for the success-rate tile', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
  });

  function failWith(error: Error) {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(error),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  function buildService(jobRepository: JobRepository = {} as JobRepository) {
    return new UploadService(
      buildRepository(),
      jobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
  }

  const conversionFailedReasons = () =>
    trackMock.mock.calls
      .filter(([name]) => name === 'conversion_failed')
      .map(([, payload]) => payload.props.reason);

  it.each([
    [
      'a parser crash',
      Object.assign(new Error('parser crashed'), { code: 'PARSER_CRASH' }),
      'parser_crash',
    ],
    [
      'a worker timeout',
      Object.assign(new Error('worker timed out'), { code: 'WORKER_TIMEOUT' }),
      'worker_timeout',
    ],
    ['an unclassified error', new Error('something broke'), 'unknown'],
  ])(
    'records %s from a synchronous upload as conversion_failed',
    async (_label, error, reason) => {
      failWith(error);
      const req = buildRequest({
        cookies: { anon_id: 'anon-failed', cookie_consent: 'granted' },
      } as Partial<express.Request>);
      const { res } = buildResponse();

      await buildService().handleUpload(req, res);

      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          anonymousId: 'anon-failed',
          userId: null,
          props: expect.objectContaining({ reason, source: 'upload' }),
        })
      );
    }
  );

  it('records a missing pdfinfo binary as pdf_unreadable, because that is our tooling failing', async () => {
    failWith(new Error('pdfinfo_spawn_failed: ENOENT'));
    const { res } = buildResponse();

    await buildService().handleUpload(buildRequest(), res);

    expect(conversionFailedReasons()).toEqual(['pdf_unreadable']);
  });

  it.each([
    ['a corrupt PDF', 'pdfinfo_failed code=1'],
    ['an unreadable docx', 'docx_parse_failed: not a zip'],
    [
      'an Anki package uploaded as a source file',
      '"x.apkg" is already an Anki deck.',
    ],
  ])(
    'does not count %s, which is a problem with the user file',
    async (_label, message) => {
      failWith(new Error(message));
      const { res } = buildResponse();

      await buildService().handleUpload(buildRequest(), res);

      expect(conversionFailedReasons()).toEqual([]);
    }
  );

  it.each([
    'ImageOnlyContentError',
    'DeckTooLargeError',
    'ClaudeParseError',
    'ClaudeLargeSectionError',
    'PythonZeroCardsError',
  ])(
    'does not count %s once the worker has rebuilt it as a plain error',
    async (name) => {
      failWith(Object.assign(new Error('rebuilt by the worker'), { name }));
      const { res } = buildResponse();

      await buildService().handleUpload(buildRequest(), res);

      expect(conversionFailedReasons()).toEqual([]);
    }
  );

  it('answers a damaged zip rebuilt by the worker with its own code, and does not count it', async () => {
    failWith(
      Object.assign(new Error(DAMAGED_ZIP_MESSAGE), {
        name: 'IncompleteZipError',
      })
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await buildService().handleUpload(buildRequest(), res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      code: 'zip_damaged',
      message: DAMAGED_ZIP_MESSAGE,
    });
    expect(conversionFailedReasons()).toEqual([]);
  });

  it('answers a signed-out pass holder whose conversion Claude declined with the refusal copy, and does not count it', async () => {
    failWith(
      Object.assign(new Error(CLAUDE_REFUSAL_USER_MESSAGE), {
        name: 'ClaudeRefusalError',
      })
    );
    const { res, capturedStatus, capturedJson } = buildResponse();
    Object.assign(res.locals, { subscriber: true, anonymousPassId: 31 });
    const req = buildRequest({
      body: { 'claude-ai-flashcards': 'true' },
      headers: { 'x-pass-token': 'cs_pass' },
      cookies: { anon_id: 'visitor-with-pass' },
    } as unknown as Partial<express.Request>);

    await buildService().handleUpload(req, res);

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toEqual({
      code: 'claude_refusal',
      message: CLAUDE_REFUSAL_USER_MESSAGE,
    });
    expect(conversionFailedReasons()).toEqual([]);
  });

  it.each([
    [
      'a client that hung up mid upload',
      Object.assign(new Error('request aborted'), {
        type: 'entity.parse.failed',
      }),
    ],
    [
      'a file with no content',
      Object.assign(new Error('nothing to convert'), {
        name: 'EmptyContentError',
      }),
    ],
  ])('does not count %s as a technical failure', async (_label, error) => {
    failWith(error);
    const { res } = buildResponse();

    await buildService().handleUpload(buildRequest(), res);

    expect(conversionFailedReasons()).toEqual([]);
  });

  describe('asynchronous AI uploads', () => {
    function buildJobRepo(): JobRepository {
      return {
        create: vi.fn().mockResolvedValue(undefined),
        updateJobStatus: vi.fn().mockResolvedValue(undefined),
      } as unknown as JobRepository;
    }

    function buildAiRequest() {
      return buildRequest({
        files: [
          {
            originalname: 'chapter.pdf',
            mimetype: 'application/pdf',
            size: 10,
            buffer: Buffer.from('bytes'),
          },
        ],
        body: { 'claude-ai-flashcards': 'true' },
      } as unknown as Partial<express.Request>);
    }

    function buildPayingResponse() {
      const built = buildResponse();
      (built.res.locals as Record<string, unknown>).owner = 42;
      (built.res.locals as Record<string, unknown>).patreon = true;
      return built;
    }

    const settle = () => new Promise((resolve) => setImmediate(resolve));

    it('records an unexpected background failure for the signed-in owner', async () => {
      failWith(
        Object.assign(new Error('parser crashed'), { code: 'PARSER_CRASH' })
      );
      const { res } = buildPayingResponse();

      await buildService(buildJobRepo()).handleUpload(buildAiRequest(), res);
      await settle();

      expect(trackMock).toHaveBeenCalledWith(
        'conversion_failed',
        expect.objectContaining({
          userId: 42,
          props: expect.objectContaining({ reason: 'parser_crash' }),
        })
      );
    });

    it('does not count an empty deck as a technical failure', async () => {
      failWith(new EmptyDeckError());
      const { res } = buildPayingResponse();

      await buildService(buildJobRepo()).handleUpload(buildAiRequest(), res);
      await settle();

      expect(conversionFailedReasons()).toEqual([]);
    });

    it.each([
      'ImageOnlyContentError',
      'ClaudeParseError',
      'ClaudeLargeSectionError',
    ])(
      'does not count %s once the worker has rebuilt it as a plain error',
      async (name) => {
        failWith(Object.assign(new Error('rebuilt by the worker'), { name }));
        const { res } = buildPayingResponse();

        await buildService(buildJobRepo()).handleUpload(buildAiRequest(), res);
        await settle();

        expect(conversionFailedReasons()).toEqual([]);
      }
    );

    it('stores the refusal copy on the job when Claude declines a background conversion', async () => {
      failWith(
        Object.assign(new Error(CLAUDE_REFUSAL_USER_MESSAGE), {
          name: 'ClaudeRefusalError',
        })
      );
      const jobRepository = buildJobRepo();
      const { res } = buildPayingResponse();

      await buildService(jobRepository).handleUpload(buildAiRequest(), res);
      await settle();

      expect(jobRepository.updateJobStatus).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        'failed',
        CLAUDE_REFUSAL_USER_MESSAGE
      );
      expect(conversionFailedReasons()).toEqual([]);
    });

    it('stores the too-large copy on the job when the background conversion runs out of memory', async () => {
      failWith(
        new ConversionChildCrashedError({
          exitCode: null,
          signal: 'SIGABRT',
          lastRssBytes: 1_100_000_000,
          reason: 'conversion_process_crashed',
        })
      );
      const jobRepository = buildJobRepo();
      const { res } = buildPayingResponse();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await buildService(jobRepository).handleUpload(buildAiRequest(), res);
      await settle();
      errorSpy.mockRestore();

      expect(jobRepository.updateJobStatus).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        'failed',
        CONVERSION_OUT_OF_MEMORY_REASON
      );
      expect(conversionFailedReasons()).toEqual(['conversion_out_of_memory']);
    });

    it('fails a background job stopped at the run limit with the time-budget copy', async () => {
      failWith(new ConversionTimedOutError(1));
      const jobRepository = buildJobRepo();
      const { res } = buildPayingResponse();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await buildService(jobRepository).handleUpload(buildAiRequest(), res);
      await settle();
      errorSpy.mockRestore();

      expect(jobRepository.updateJobStatus).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        'failed',
        'This conversion took longer than the time budget. Try splitting the file into smaller pieces, or remove very large embedded images.'
      );
      expect(conversionFailedReasons()).toEqual(['worker_timeout']);
    });

    it('records a credits error that lost its class across the worker boundary as ai_credits_exhausted', async () => {
      failWith(
        Object.assign(new Error("You're out of AI credits."), {
          name: 'AiCreditsExhaustedError',
        })
      );
      const { res } = buildPayingResponse();

      await buildService(buildJobRepo()).handleUpload(buildAiRequest(), res);
      await settle();

      expect(conversionFailedReasons()).toEqual(['ai_credits_exhausted']);
    });
  });

  it('adds no second event for a credits error the synchronous path already tracked', async () => {
    failWith(new AiCreditsExhaustedError());
    const { res } = buildResponse();

    await buildService().handleUpload(buildRequest(), res);

    expect(conversionFailedReasons()).toEqual([]);
  });
});

describe('UploadService.handleSyncUpload — anonymous partial delivery', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  const TREATMENT_ID = 'anon-held';

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockStorageUploadFile.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  function buildEligibleRequest(anonId?: string): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'study-notes.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/study-notes.html',
          buffer: Buffer.from('<html>study notes</html>'),
        },
      ],
      ...(anonId ? { cookies: { anon_id: anonId } } : {}),
    } as Partial<express.Request>);
  }

  function mockPartial(
    packages: Array<{ name: string; cardCount: number; cardsLeftOut?: number }>,
    cardsHeldBack?: number
  ) {
    const execute = vi
      .fn()
      .mockResolvedValue({ packages, warnings: [], cardsHeldBack });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    return execute;
  }

  function responseWithRedirect() {
    const built = buildResponse();
    let redirectedTo: string | null = null;
    (built.res.redirect as unknown as Mock).mockImplementation(
      (url: string) => {
        redirectedTo = url;
        return built.res;
      }
    );
    return { ...built, redirectedTo: () => redirectedTo };
  }

  function headerValue(
    res: express.Response,
    name: string
  ): string | undefined {
    const call = (res.set as Mock).mock.calls.find(
      ([headerName]) => headerName === name
    );
    return call?.[1] as string | undefined;
  }

  function exposedHeaders(res: express.Response): string {
    return headerValue(res, 'Access-Control-Expose-Headers') ?? '';
  }

  function conversionSucceededProps(): Record<string, unknown> {
    const call = trackMock.mock.calls.find(
      ([name]) => name === 'conversion_succeeded'
    );
    return (call?.[1] as { props: Record<string, unknown> }).props;
  }

  function conversionFailedProps(): Record<string, unknown> {
    const call = trackMock.mock.calls.find(
      ([name]) => name === 'conversion_failed'
    );
    return (call?.[1] as { props: Record<string, unknown> }).props;
  }

  function serviceUnderTest(heldDeck?: InMemoryHeldDeckRepository) {
    return new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps(heldDeck ? { heldDeck } : {})
    );
  }

  it('holds an over-cap anonymous upload with every feature flag off', async () => {
    mockGetFeatureFlag.mockResolvedValue(false);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toEqual({
      kind: 'held',
      cardCount: 21,
      cardsHeldBack: 9,
      totalCards: 30,
      deckName: 'deck',
      savedForHours: 24,
    });
    expect(conversionSucceededProps()).toMatchObject({ held: true });
    expect(conversionSucceededProps()).not.toHaveProperty('arm');
    expect(mockGetFeatureFlag).not.toHaveBeenCalledWith(
      'anonymous_partial_delivery',
      expect.anything()
    );
  });

  function heldPdfRequest(pdfFallback: string): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'scanned-notes.pdf',
          mimetype: 'application/pdf',
          size: 1024,
          path: '/tmp/scanned-notes.pdf',
          buffer: Buffer.from('%PDF-1.4 scanned'),
        },
      ],
      body: { 'pdf-fallback': pdfFallback },
      cookies: { anon_id: TREATMENT_ID },
    } as unknown as Partial<express.Request>);
  }

  it.each(['single', 'pairs'] as const)(
    'holds a signed-out PDF made as %s with that layout, and the claim rebuilds it',
    async (layout) => {
      mockGetFeatureFlag.mockResolvedValue(false);
      const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedJson } = buildResponse();

      await serviceUnderTest(heldDeck).handleUpload(
        heldPdfRequest(layout),
        res
      );

      expect(capturedJson()).toMatchObject({ kind: 'held' });
      expect(heldDeck.rows).toHaveLength(1);
      expect(heldDeck.rows[0].card_options).toEqual({ 'pdf-fallback': layout });

      execute.mockClear();
      await serviceUnderTest(heldDeck).convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        false,
        null,
        'claim',
        heldDeck.rows[0].card_options
      );

      expect(execute.mock.calls[0][2]).toMatchObject({
        pdfFallback: layout,
        claudeAIFlashcards: false,
      });
    }
  );

  it('stores the held-back count on the My decks row of a claimed deck cut again', async () => {
    mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const update = vi.fn().mockResolvedValue([] as Uploads[]);
    const service = new UploadService(
      { ...buildRepository(), update },
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck: new InMemoryHeldDeckRepository() })
    );

    await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      true,
      null,
      'claim',
      null
    );

    expect(update).toHaveBeenCalledWith(
      4242,
      'deck',
      expect.any(String),
      expect.any(Number),
      null,
      { droppedImageCount: 0, imageDropReason: null, cardsHeldBack: 9 }
    );
  });

  it('never holds a PDF question, so the claim of a deck made while asking builds page pairs', async () => {
    mockGetFeatureFlag.mockResolvedValue(false);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const { res } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(heldPdfRequest('ask'), res);

    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0].card_options).toBeNull();

    execute.mockClear();
    await serviceUnderTest(heldDeck).convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'claim',
      heldDeck.rows[0].card_options
    );

    expect(execute.mock.calls[0][2]).toMatchObject({ pdfFallback: 'pairs' });
  });

  it('says how many answerless lines the cap left out and still marks the cut as partial', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21, cardsLeftOut: 13 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(heldDeck.rows).toHaveLength(0);
    expect(res.set).toHaveBeenCalledWith('X-Cards-Left-Out', '13');
    expect(res.set).not.toHaveBeenCalledWith(
      'X-Cards-Held-Back',
      expect.anything()
    );
    expect(conversionSucceededProps()).toMatchObject({
      card_limit_partial: true,
      cards_held_back: 0,
      cards_left_out: 13,
    });
  });

  it('serves the capped deck with no account step when no cut card has an answer', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toBeNull();
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('records the answerless lines left out beside the cards held for sign-up', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21, cardsLeftOut: 4 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedJson()).toMatchObject({ kind: 'held', cardsHeldBack: 13 });
    expect(capturedJson()).not.toHaveProperty('cardsLeftOut');
    expect(conversionSucceededProps()).toMatchObject({
      card_limit_partial: true,
      cards_held_back: 13,
      cards_left_out: 4,
      held: true,
    });
  });

  it('holds the deck behind an account step', async () => {
    everyFlagOnButThePassFirstTest();
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus, capturedJson, capturedSend } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toEqual({
      kind: 'held',
      cardCount: 21,
      cardsHeldBack: 13,
      totalCards: 34,
      deckName: 'deck',
      savedForHours: 24,
    });
    expect(capturedSend()).toBeNull();
    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
    const [storageKey, bytes] = mockStorageUploadFile.mock.calls[0];
    expect(storageKey).toMatch(/^held\//);
    expect(bytes).toEqual(Buffer.from('<html>study notes</html>'));
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      anon_id: TREATMENT_ID,
      card_count: 21,
      cards_held_back: 13,
      claimed_at: null,
    });
    expect(heldDeck.rows[0].storage_key).toMatch(/^held\//);
    const props = conversionSucceededProps();
    expect(props).toMatchObject({
      card_limit_partial: true,
      cards_held_back: 13,
      held: true,
    });
    expect(props).not.toHaveProperty('arm');
    expect(props.card_count_bucket).toBe(toCardCountBucket(34));
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      'paywall_shown',
      expect.anything()
    );
  });

  it('names the held deck without its file extension and says how many hours it stays saved', async () => {
    mockGetFeatureFlag.mockResolvedValue(false);
    mockPartial([{ name: 'Pharmacology Ch. 4.apkg', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedJson()).toMatchObject({
      kind: 'held',
      deckName: 'Pharmacology Ch. 4',
      savedForHours: 24,
    });
    const row = heldDeck.rows[0];
    const savedForMs =
      new Date(row.expires_at).getTime() - new Date(row.created_at).getTime();
    expect(Math.round(savedForMs / (60 * 60 * 1000))).toBe(24);
  });

  it('names a held upload that made several decks after the uploaded file, not its first deck', async () => {
    mockGetFeatureFlag.mockResolvedValue(false);
    mockPartial(
      [
        { name: 'Week 1.apkg', cardCount: 11 },
        { name: 'Week 2.apkg', cardCount: 10 },
      ],
      13
    );
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedJson()).toMatchObject({
      kind: 'held',
      deckName: 'study-notes',
    });
  });

  it('marks an over-a-month held deck for the Day Pass card', async () => {
    mockGetFeatureFlag.mockResolvedValue(false);
    mockPartial([{ name: 'deck', cardCount: 21 }], 120);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toEqual({
      kind: 'held',
      cardCount: 21,
      cardsHeldBack: 120,
      totalCards: 141,
      deckName: 'deck',
      savedForHours: 24,
      dayPassCard: true,
    });
  });

  it('appends the card count to the wall with every flag row off', async () => {
    mockGetFeatureFlag.mockResolvedValue(false);
    mockPartial([{ name: 'deck', cardCount: 130 }]);
    const req = buildEligibleRequest();
    const { res, redirectedTo } = responseWithRedirect();

    await serviceUnderTest().handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=130');
  });

  it('appends the card count to the wall even when flag reads fail', async () => {
    mockGetFeatureFlag.mockRejectedValue(new Error('db down'));
    mockPartial([{ name: 'deck', cardCount: 130 }]);
    const req = buildEligibleRequest();
    const { res, redirectedTo } = responseWithRedirect();

    await serviceUnderTest().handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=130');
  });

  it('appends the card count to the wall when the pass-first flag is on', async () => {
    mockGetFeatureFlag.mockImplementation((key: unknown) =>
      Promise.resolve(key === 'limit_wall_pass_first')
    );
    mockPartial([{ name: 'deck', cardCount: 130 }]);
    const req = buildEligibleRequest();
    const { res, redirectedTo } = responseWithRedirect();

    await serviceUnderTest().handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=130');
  });

  it('holds a single zip upload', async () => {
    everyFlagOnButThePassFirstTest();
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildRequest({
      files: [
        {
          originalname: 'study-notes.zip',
          mimetype: 'application/zip',
          size: 2048,
          path: '/tmp/study-notes.zip',
          buffer: Buffer.from('PK\x03\x04 zip bytes'),
        },
      ],
      cookies: { anon_id: TREATMENT_ID },
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toEqual({
      kind: 'held',
      cardCount: 21,
      cardsHeldBack: 13,
      totalCards: 34,
      deckName: 'deck',
      savedForHours: 24,
    });
    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
    const [, bytes] = mockStorageUploadFile.mock.calls[0];
    expect(bytes).toEqual(Buffer.from('PK\x03\x04 zip bytes'));
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      anon_id: TREATMENT_ID,
      filename: 'study-notes.zip',
      card_count: 21,
      cards_held_back: 13,
      claimed_at: null,
    });
  });

  it('does not expose the storage key to the client', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedJson } = buildResponse();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(JSON.stringify(capturedJson())).not.toContain('held/');
    expect(JSON.stringify(capturedJson())).not.toContain(
      heldDeck.rows[0].storage_key
    );
  });

  it('keeps only the newest unclaimed hold per anon and deletes the superseded object', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockStorageDelete.mockClear();
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = serviceUnderTest(heldDeck);

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );
    expect(heldDeck.rows).toHaveLength(1);
    const firstKey = heldDeck.rows[0].storage_key;

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );

    const unclaimed = heldDeck.rows.filter((row) => row.claimed_at == null);
    expect(unclaimed).toHaveLength(1);
    expect(unclaimed[0].storage_key).not.toBe(firstKey);
    expect(mockStorageDelete).toHaveBeenCalledWith(firstKey);
  });

  it('does not delete a claimed hold when a new one is written for the anon', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockStorageDelete.mockClear();
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = serviceUnderTest(heldDeck);

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );
    const claimedKey = heldDeck.rows[0].storage_key;
    await heldDeck.markClaimed(heldDeck.rows[0].id as number, 7, new Date());

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );

    expect(heldDeck.rows).toHaveLength(2);
    expect(mockStorageDelete).not.toHaveBeenCalledWith(claimedKey);
  });

  it('walls a new hold once the per-IP daily cap is reached', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const limiter = new InMemoryRateLimiter({
      windowMs: 60_000,
      perKeyMax: 1,
      globalMax: 100,
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck }),
      limiter
    );

    const first = buildResponse();
    await service.handleUpload(buildEligibleRequest(TREATMENT_ID), first.res);
    expect(first.capturedStatus()).toBe(200);
    expect(heldDeck.rows).toHaveLength(1);

    const second = responseWithRedirect();
    await service.handleUpload(buildEligibleRequest(TREATMENT_ID), second.res);
    expect(second.redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(heldDeck.rows).toHaveLength(1);
    expect(conversionFailedProps()).toMatchObject({ reason: 'anonymous_cap' });
    expect(conversionFailedProps()).not.toHaveProperty('arm');
  });

  function requestFromIp(forwardedFor: string): express.Request {
    const req = buildEligibleRequest(TREATMENT_ID);
    (req as unknown as { headers: Record<string, string> }).headers = {
      'x-forwarded-for': forwardedFor,
    };
    return req;
  }

  it('shares one per-IP bucket across addresses in the same IPv6 /64', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const limiter = new InMemoryRateLimiter({
      windowMs: 60_000,
      perKeyMax: 1,
      globalMax: 100,
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck }),
      limiter
    );

    const first = buildResponse();
    await service.handleUpload(requestFromIp('2001:db8:1:2::1'), first.res);
    expect(first.capturedStatus()).toBe(200);

    const second = responseWithRedirect();
    await service.handleUpload(
      requestFromIp('2001:db8:1:2:aaaa::9'),
      second.res
    );
    expect(second.redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(heldDeck.rows).toHaveLength(1);
  });

  it('logs the global-budget wall separately from the per-IP cap', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const limiter = new InMemoryRateLimiter({
      windowMs: 60_000,
      perKeyMax: 10,
      globalMax: 1,
    });
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck }),
      limiter
    );
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    try {
      await service.handleUpload(
        requestFromIp('198.51.100.1'),
        buildResponse().res
      );
      const second = responseWithRedirect();
      await service.handleUpload(requestFromIp('198.51.100.2'), second.res);

      expect(second.redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
      const messages = infoSpy.mock.calls.map(([message]) => message);
      expect(messages).toContain(
        '[UploadService] held deck throttled by global daily budget'
      );
      expect(messages).not.toContain(
        '[UploadService] held deck throttled by per-IP daily cap'
      );
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('keeps a claimed hold and its file when a claim lands mid-prune', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockStorageDelete.mockClear();
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = serviceUnderTest(heldDeck);

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );
    const first = heldDeck.rows[0];
    await heldDeck.markClaimed(first.id as number, 7, new Date());

    vi.spyOn(heldDeck, 'findUnclaimedByAnonId').mockResolvedValueOnce([
      { id: first.id as number, storageKey: first.storage_key },
    ]);

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );

    expect(heldDeck.rows.some((row) => row.id === first.id)).toBe(true);
    expect(mockStorageDelete).not.toHaveBeenCalledWith(first.storage_key);
  });

  it('walls instead of 500ing when the unclaimed lookup fails', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    vi.spyOn(heldDeck, 'findUnclaimedByAnonId').mockRejectedValueOnce(
      new Error('db down')
    );
    const service = serviceUnderTest(heldDeck);
    const { res, redirectedTo } = responseWithRedirect();

    await service.handleUpload(buildEligibleRequest(TREATMENT_ID), res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('still returns the held deck when the best-effort prune fails', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockStorageDelete.mockClear();
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = serviceUnderTest(heldDeck);

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );
    vi.spyOn(heldDeck, 'deleteUnclaimedByIds').mockRejectedValueOnce(
      new Error('db down')
    );
    const { res, capturedStatus, capturedJson } = buildResponse();

    await service.handleUpload(buildEligibleRequest(TREATMENT_ID), res);

    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toMatchObject({ kind: 'held' });
    const newest = heldDeck.rows[heldDeck.rows.length - 1];
    expect(newest.claimed_at).toBeNull();
    expect(mockStorageDelete).not.toHaveBeenCalledWith(newest.storage_key);
  });

  it('logs an orphan count when a superseded object fails to delete', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockStorageDelete.mockClear();
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = serviceUnderTest(heldDeck);

    await service.handleUpload(
      buildEligibleRequest(TREATMENT_ID),
      buildResponse().res
    );
    const firstKey = heldDeck.rows[0].storage_key;
    mockStorageDelete.mockResolvedValueOnce(false);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { res, capturedStatus } = buildResponse();
      await service.handleUpload(buildEligibleRequest(TREATMENT_ID), res);

      expect(capturedStatus()).toBe(200);
      expect(mockStorageDelete).toHaveBeenCalledWith(firstKey);
      expect(warnSpy).toHaveBeenCalledWith(
        '[UploadService] superseded held objects left in storage',
        expect.objectContaining({ count: 1 })
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('never writes a signup hold under an anon_id forged as a plan key', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest('plan:42');
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(capturedSend()).toBeNull();
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('never writes a signup hold under an anon_id forged as a preview key', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest('preview:victim');
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(capturedSend()).toBeNull();
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('falls back to the wall when the held file cannot be stored', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    mockStorageUploadFile.mockRejectedValueOnce(new Error('no credentials'));
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(capturedSend()).toBeNull();
    expect(heldDeck.rows).toHaveLength(0);
    expect(conversionFailedProps()).toMatchObject({ reason: 'anonymous_cap' });
    expect(conversionFailedProps()).not.toHaveProperty('arm');
  });

  it('refuses to charge usage when the claimed deck cannot be persisted', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }]);
    mockStorageUploadFile.mockRejectedValueOnce(new Error('no credentials'));
    const usersRepo = buildUsersRepo();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps({})
    );
    const heldFile = {
      fieldname: 'file',
      originalname: 'notes.html',
      encoding: '7bit',
      mimetype: 'application/octet-stream',
      size: 13,
      buffer: Buffer.from('<html></html>'),
      key: 'held/abc',
    } as unknown as Parameters<UploadService['convertHeldFileForOwner']>[1];

    await expect(
      service.convertHeldFileForOwner(
        '4242',
        heldFile,
        false,
        null,
        'req-1',
        null
      )
    ).rejects.toThrow('Could not persist the claimed deck');

    expect(usersRepo.incrementCardUsage).not.toHaveBeenCalled();
  });

  function mockPackagesWithWarnings(
    packages: Array<{ name: string; cardCount: number }>,
    warnings: string[]
  ) {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages, warnings }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  function heldSourceFile() {
    return {
      fieldname: 'file',
      originalname: 'notes.html',
      encoding: '7bit',
      mimetype: 'application/octet-stream',
      size: 13,
      buffer: Buffer.from('<html></html>'),
      key: 'held/abc',
    } as unknown as Parameters<UploadService['convertHeldFileForOwner']>[1];
  }

  it('does not carry the partly recovered note onto a held claim, which has nowhere to show it', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPackagesWithWarnings(
      [{ name: 'deck', cardCount: 3 }],
      [ZIP_PARTLY_RECOVERED_WARNING]
    );
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck: new InMemoryHeldDeckRepository() })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      true,
      null,
      'req-1',
      null,
      { previewCap: 21, heldCards: 0 }
    );

    expect(result).toMatchObject({ cardCount: 3 });
    expect(result).not.toHaveProperty('warnings');
    expect(result).not.toHaveProperty('warning');
  });

  it('cuts a preview-capped claim to 21 cards and saves the rest for a plan', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 163);
    const heldDeck = new InMemoryHeldDeckRepository();
    const usersRepo = buildUsersRepo();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      null,
      { previewCap: 21, heldCards: 184 }
    );

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 21 });
    expect(result).toMatchObject({
      cardCount: 21,
      cardsHeldBack: 163,
      heldForPlan: true,
    });
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      anon_id: planHoldKey('4242'),
      filename: 'notes.html',
      card_count: 21,
      cards_held_back: 163,
    });
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(4242, 21);
  });

  it.each([
    ['a preview-capped claim', { previewCap: 21, heldCards: 184 }],
    ['a claim cut to the free month', undefined],
  ])('says how many answerless lines %s left out', async (_case, options) => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21, cardsLeftOut: 6 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      null,
      options
    );

    expect(result).toMatchObject({ cardCount: 21, cardsLeftOut: 6 });
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('saves nothing for a plan when a paying claim builds the whole deck', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 50 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      true,
      null,
      'req-1',
      null
    );

    expect(result).not.toHaveProperty('heldForPlan');
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('does not hold a capped claim again when no cut card has an answer', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      null,
      { previewCap: 21, heldCards: 184 }
    );

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 21 });
    expect(result).toMatchObject({
      cardCount: 21,
      cardsHeldBack: 0,
      heldForPlan: false,
    });
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('cuts a preview-capped claim to what is left of the month when under 21', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 174);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardUsage: vi
          .fn()
          .mockResolvedValue({ cards_used: 90, month_started_at: new Date() }),
      }),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      null,
      { previewCap: 21, heldCards: 184 }
    );

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
    expect(result).toMatchObject({ cardCount: 10, heldForPlan: true });
    expect(heldDeck.rows[0]).toMatchObject({ cards_held_back: 174 });
  });

  it.each([
    [
      'takes the saved option when the hold has no nested-toggle choice',
      {},
      true,
    ],
    [
      'keeps the choice the hold was made with',
      { 'promote-nested-toggles': 'false' },
      false,
    ],
  ])(
    'claims a held deck after the folded-toggle offer saved the option: %s',
    async (_case, heldCardOptions, promoted) => {
      const execute = mockPartial([{ name: 'deck', cardCount: 7 }]);
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo({
          getCardOptions: vi
            .fn()
            .mockResolvedValue({ 'promote-nested-toggles': 'true' }),
        } as unknown as Partial<UsersRepository>),
        ...fakeUploadServiceDeps({})
      );

      await service.convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        true,
        null,
        'req-1',
        heldCardOptions
      );

      expect(execute.mock.calls[0][2]).toMatchObject({
        promoteNestedToggles: promoted,
      });
    }
  );

  it('cuts a free claim built with the saved option to what the account has left', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardOptions: vi
          .fn()
          .mockResolvedValue({ 'promote-nested-toggles': 'true' }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      {},
      { previewCap: 21, heldCards: 30 }
    );

    expect(execute.mock.calls[0][2]).toMatchObject({
      promoteNestedToggles: true,
    });
    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 21 });
    expect(result).toMatchObject({
      cardCount: 21,
      cardsHeldBack: 9,
      heldForPlan: true,
    });
  });

  it('saves the deck for a pass before refusing a preview claim with no free cards left', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 184 }]);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({
        getCardUsage: vi
          .fn()
          .mockResolvedValue({ cards_used: 100, month_started_at: new Date() }),
        getCardOptions: vi.fn().mockResolvedValue({
          'font-size': '32',
          'basic-reversed': 'true',
          'claude-ai-flashcards': 'true',
          email: 'learner@example.com',
        }),
      } as unknown as Partial<UsersRepository>),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    await expect(
      service.convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        false,
        null,
        'req-1',
        null,
        { previewCap: 21, heldCards: 184 }
      )
    ).rejects.toBeInstanceOf(MonthlyLimitError);

    expect(execute).not.toHaveBeenCalled();
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      anon_id: planHoldKey('4242'),
      card_count: 0,
      cards_held_back: 184,
    });
    expect(heldDeck.rows[0].card_options).toEqual({
      'font-size': '32',
      'basic-reversed': 'true',
    });
  });

  it('claims a held PDF for a paying owner with nothing stored without the Claude PDF default', async () => {
    const execute = mockPartial([{ name: 'deck', cardCount: 5 }]);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo({ getCardOptions: vi.fn().mockResolvedValue(null) }),
      ...fakeUploadServiceDeps({})
    );

    await service.convertHeldFileForOwner(
      '4242',
      {
        ...heldSourceFile(),
        originalname: 'lecture.pdf',
        mimetype: 'application/pdf',
      },
      true,
      null,
      'req-1',
      null
    );

    expect(execute.mock.calls[0][2]).toMatchObject({
      claudeAIFlashcards: false,
    });
  });

  it('builds a pass claim with Claude and image quiz off whatever the options ask', async () => {
    const execute = mockPartial([{ name: 'deck', cardCount: 5 }]);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({})
    );

    await service.convertHeldFileForPass(
      7,
      heldSourceFile(),
      {
        'claude-ai-flashcards': 'true',
        'image-quiz-html-to-anki': 'true',
        'basic-reversed': 'true',
      },
      'req-1'
    );

    expect(execute.mock.calls[0][2]).toMatchObject({
      claudeAIFlashcards: false,
      imageQuizHtmlToAnki: false,
      basicReversed: true,
    });
  });

  it('reports the preview as not saved when the plan hold cannot be stored', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 163);
    const heldDeck = new InMemoryHeldDeckRepository();
    vi.spyOn(heldDeck, 'insert').mockRejectedValueOnce(new Error('db down'));
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      null,
      { previewCap: 21, heldCards: 184 }
    );

    expect(result).toMatchObject({ cardCount: 21, heldForPlan: false });
  });

  it('keeps the monthly allowance and saves the answered rest for a plan without a preview cap', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 100 }], 84);
    const heldDeck = new InMemoryHeldDeckRepository();
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );

    const result = await service.convertHeldFileForOwner(
      '4242',
      heldSourceFile(),
      false,
      null,
      'req-1',
      null
    );

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 100 });
    expect(result).toMatchObject({
      cardCount: 100,
      cardsHeldBack: 84,
      heldForPlan: true,
    });
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      anon_id: planHoldKey('4242'),
      card_count: 100,
      cards_held_back: 84,
    });
  });

  it('carries the stored style change time into a claimed held file', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1793275200 * 1000);
    try {
      mockGetFeatureFlag.mockResolvedValue(true);
      const execute = mockPartial([{ name: 'deck', cardCount: 3 }]);
      const service = new UploadService(
        buildRepository(),
        {} as JobRepository,
        buildUsersRepo({
          getCardOptions: vi.fn().mockResolvedValue({
            'font-size': '32',
            'style-changed-at': '1793000000',
          }),
        } as unknown as Partial<UsersRepository>),
        ...fakeUploadServiceDeps({})
      );

      await service.convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        false,
        null,
        'req-1',
        null
      );

      expect(execute.mock.calls[0][2]).toMatchObject({
        fontSize: '32',
        styleChangedAt: 1793000000,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a treatment upload at or under 21 cards untouched', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 0);
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus } = buildResponse();

    await serviceUnderTest().handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(headerValue(res, 'X-Cards-Held-Back')).toBeUndefined();
    expect(exposedHeaders(res)).not.toContain('X-Cards-Held-Back');
    const props = conversionSucceededProps();
    expect(props).not.toHaveProperty('card_limit_partial');
    expect(props).not.toHaveProperty('arm');
  });

  it('delivers the whole deck to an anonymous visitor with a valid pass', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus, redirectedTo } = responseWithRedirect();
    res.locals.subscriber = true;

    await serviceUnderTest().handleUpload(req, res);

    expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    expect(redirectedTo()).toBeNull();
    expect(capturedStatus()).toBe(200);
    expect(headerValue(res, 'X-Cards-Held-Back')).toBeUndefined();
    const props = conversionSucceededProps();
    expect(props).not.toHaveProperty('card_limit_partial');
    expect(props).not.toHaveProperty('arm');
  });

  it('delivers an at-cap upload with no anonymous id unchanged with no held-back header', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }]);
    const req = buildEligibleRequest();
    const { res, capturedStatus } = buildResponse();

    await serviceUnderTest().handleUpload(req, res);

    expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    expect(capturedStatus()).toBe(200);
    expect(headerValue(res, 'X-Cards-Held-Back')).toBeUndefined();
    const props = conversionSucceededProps();
    expect(props).not.toHaveProperty('card_limit_partial');
    expect(props).not.toHaveProperty('arm');
  });

  it('refuses an over-cap upload with no anonymous id with the card-count bucket prop', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = buildEligibleRequest();
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await serviceUnderTest().handleUpload(req, res);

    expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=30');
    expect(capturedSend()).toBeNull();
    const props = conversionFailedProps();
    expect(props.reason).toBe('anonymous_cap');
    expect(props).not.toHaveProperty('arm');
    expect(props.card_count_bucket).toBe(toCardCountBucket(30));
  });

  it('holds an EEA first visit under the minted id but keeps it off the analytics events', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest();
    Object.assign(req, { ip: '193.99.144.80' });
    const { res, capturedStatus, capturedJson } = responseWithRedirect();
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toMatchObject({ kind: 'held', totalCards: 30 });
    expect(heldDeck.rows[0]).toMatchObject({ anon_id: 'anon-minted-now' });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_started',
      expect.objectContaining({ anonymousId: null })
    );
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        anonymousId: null,
        props: expect.objectContaining({ held: true }),
      })
    );
  });

  it('holds an over-cap upload whose anonymous id was minted on this request', async () => {
    everyFlagOnButThePassFirstTest();
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest();
    Object.assign(req, { ip: '8.8.8.8' });
    const { res, capturedStatus, capturedJson, redirectedTo } =
      responseWithRedirect();
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_started',
      expect.objectContaining({ anonymousId: 'anon-minted-now' })
    );
    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(redirectedTo()).toBeNull();
    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toEqual({
      kind: 'held',
      cardCount: 21,
      cardsHeldBack: 9,
      totalCards: 30,
      deckName: 'deck',
      savedForHours: 24,
      cookieMinted: true,
    });
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({
      anon_id: 'anon-minted-now',
      card_count: 21,
      cards_held_back: 9,
    });
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
  });

  it.each([
    ['a signed-in free user', { owner: 42 }, MONTHLY_CARD_LIMIT],
    ['a paying visitor', { subscriber: true }, undefined],
  ])(
    'never signup-holds an upload from %s on a request that minted an id',
    async (_label, locals, expectedCardLimit) => {
      everyFlagOnButTheSignedInWallSplit();
      const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
      const heldDeck = new InMemoryHeldDeckRepository();
      const req = buildEligibleRequest();
      const { res, capturedStatus, capturedJson } = buildResponse();
      Object.assign(res.locals, locals);
      setMintedAnonId(res, 'anon-minted-now');

      await serviceUnderTest(heldDeck).handleUpload(req, res);

      expect(execute.mock.calls[0][6].cardLimit).toBe(expectedCardLimit);
      expect(capturedStatus()).toBe(200);
      expect(capturedJson()).toBeNull();
      expect(heldDeck.rows).toHaveLength(0);
    }
  );

  describe('a throwaway-email account', () => {
    function flaggedUsersRepo(cards_used: number) {
      return buildUsersRepo({
        getCardUsage: vi.fn().mockResolvedValue({
          cards_used,
          month_started_at: new Date(),
          disposable_email: true,
        }),
      });
    }

    function flaggedService(cards_used: number) {
      return new UploadService(
        buildRepository(),
        {} as JobRepository,
        flaggedUsersRepo(cards_used),
        ...fakeUploadServiceDeps({})
      );
    }

    it('cuts a signed-in free upload at the per-deck cap and names it', async () => {
      everyFlagOnButTheSignedInWallSplit();
      const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
      const req = buildEligibleRequest();
      const { res } = buildResponse();
      res.locals.owner = 42;

      await flaggedService(30).handleUpload(req, res);

      expect(execute.mock.calls[0][6].cardLimit).toBe(ANONYMOUS_CARD_CAP);
      expect(headerValue(res, 'X-Deck-Card-Cap')).toBe(
        String(ANONYMOUS_CARD_CAP)
      );
      expect(exposedHeaders(res)).toContain('X-Deck-Card-Cap');
    });

    it('cuts a signed-in free upload to what the month has left once that is less than the cap', async () => {
      everyFlagOnButTheSignedInWallSplit();
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 20);
      const req = buildEligibleRequest();
      const { res } = buildResponse();
      res.locals.owner = 42;

      await flaggedService(90).handleUpload(req, res);

      expect(execute.mock.calls[0][6].cardLimit).toBe(10);
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('20');
      expect(headerValue(res, 'X-Deck-Card-Cap')).toBeUndefined();
    });

    it.each([
      ['wall', 42],
      ['control', 43],
    ] as const)(
      'delivers the per-deck cut in the %s arm of the signed-in wall split, with no exposure',
      async (arm, owner) => {
        mockGetFeatureFlag.mockResolvedValue(true);
        expect(resolveSignedInWallArm(String(owner), true)).toBe(arm);
        const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);
        const req = buildEligibleRequest();
        const { res } = buildResponse();
        res.locals.owner = owner;

        await flaggedService(30).handleUpload(req, res);

        expect(execute.mock.calls[0][6].cardLimit).toBe(ANONYMOUS_CARD_CAP);
        expect(
          trackMock.mock.calls.filter(
            ([event]) => event === 'signed_in_wall_split_exposed'
          )
        ).toEqual([]);
      }
    );

    it.each([
      ['a monthly plan', { subscriber: true }],
      ['an Auto Sync subscription', { subscriber: true, planSource: 'stripe' }],
      ['a pass', { subscriber: true, passKind: 'semester' }],
      ['lifetime access', { patreon: true }],
    ])(
      'builds every card, with no cap header, when the account has %s',
      async (_label, payingLocals) => {
        everyFlagOnButTheSignedInWallSplit();
        const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
        const req = buildEligibleRequest();
        const { res, capturedStatus } = buildResponse();
        Object.assign(res.locals, { owner: 42, ...payingLocals });

        await flaggedService(0).handleUpload(req, res);

        expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
        expect(capturedStatus()).toBe(200);
        expect(headerValue(res, 'X-Deck-Card-Cap')).toBeUndefined();
      }
    );

    it('converts a held file to what the month has left once that is less than the cap', async () => {
      mockGetFeatureFlag.mockResolvedValue(true);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 30);

      await flaggedService(90).convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        false,
        null,
        'req-1',
        null
      );

      expect(execute.mock.calls[0][6]).toMatchObject({
        cardLimit: 10,
      });
    });

    it('converts a held file to the per-deck cap and names it', async () => {
      mockGetFeatureFlag.mockResolvedValue(true);
      const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 9);

      const result = await flaggedService(30).convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        false,
        null,
        'req-1',
        null
      );

      expect(execute.mock.calls[0][6]).toMatchObject({
        cardLimit: ANONYMOUS_CARD_CAP,
      });
      expect(result).toMatchObject({
        cardsHeldBack: 9,
        deckCardCap: ANONYMOUS_CARD_CAP,
      });
    });

    it('converts a held file in full when the account pays', async () => {
      mockGetFeatureFlag.mockResolvedValue(true);
      const execute = mockPartial([{ name: 'deck', cardCount: 51 }]);

      await flaggedService(0).convertHeldFileForOwner(
        '4242',
        heldSourceFile(),
        true,
        null,
        'req-1',
        null
      );

      expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    });
  });

  it('records no minted id on a signed-in conversion, as MCP and cookieless web sessions send', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = buildEligibleRequest();
    const { res } = buildResponse();
    res.locals.owner = 42;
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(new InMemoryHeldDeckRepository()).handleUpload(
      req,
      res
    );

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_started',
      expect.objectContaining({ userId: 42, anonymousId: null })
    );
  });

  it('holds a first-visit AI upload over the cap, since the preview needs a cookie id', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockGenerateAiPreview.mockReset();
    mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildRequest({
      files: [
        {
          originalname: 'notes.md',
          mimetype: 'text/markdown',
          size: 20,
          buffer: Buffer.from('# Heading\n\nSome notes to study'),
        },
      ],
      body: { 'claude-ai-flashcards': 'true' },
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus, capturedJson } = buildResponse();
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(mockGenerateAiPreview).not.toHaveBeenCalled();
    expect(capturedStatus()).toBe(200);
    expect(capturedJson()).toMatchObject({ kind: 'held', totalCards: 30 });
    expect(heldDeck.rows[0]).toMatchObject({ anon_id: 'anon-minted-now' });
  });

  it('delivers a first-visit upload at the cap whole, with no hold', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 21 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest();
    const { res, capturedStatus, capturedSend } = buildResponse();
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
    expect(headerValue(res, 'X-Cards-Held-Back')).toBeUndefined();
    expect(heldDeck.rows).toHaveLength(0);
  });

  it('records a walled upload under the id minted on this request', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 13);
    mockStorageUploadFile.mockRejectedValueOnce(new Error('no credentials'));
    const req = buildEligibleRequest();
    Object.assign(req, { ip: '8.8.8.8' });
    const { res, redirectedTo } = responseWithRedirect();
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(new InMemoryHeldDeckRepository()).handleUpload(
      req,
      res
    );

    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=34');
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({ anonymousId: 'anon-minted-now' })
    );
  });

  it('holds under the cookie id when the request also minted one', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    mockPartial([{ name: 'deck', cardCount: 21 }], 9);
    const heldDeck = new InMemoryHeldDeckRepository();
    const req = buildEligibleRequest(TREATMENT_ID);
    const { res, capturedStatus } = buildResponse();
    setMintedAnonId(res, 'anon-minted-now');

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(capturedStatus()).toBe(200);
    expect(heldDeck.rows).toHaveLength(1);
    expect(heldDeck.rows[0]).toMatchObject({ anon_id: TREATMENT_ID });
  });

  it('keeps a multi-file upload on the refuse path with no held deck', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = buildRequest({
      files: [
        {
          originalname: 'week-one.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/week-one.html',
        },
        {
          originalname: 'week-two.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/week-two.html',
        },
      ],
      cookies: { anon_id: TREATMENT_ID },
    } as unknown as Partial<express.Request>);
    const heldDeck = new InMemoryHeldDeckRepository();
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await serviceUnderTest(heldDeck).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=30');
    expect(capturedSend()).toBeNull();
    expect(heldDeck.rows).toHaveLength(0);
    const props = conversionFailedProps();
    expect(props.reason).toBe('anonymous_cap');
    expect(props).not.toHaveProperty('arm');
  });

  it('walls a zip that did not truncate', async () => {
    mockGetFeatureFlag.mockResolvedValue(true);
    const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = buildRequest({
      files: [
        {
          originalname: 'study-notes.zip',
          mimetype: 'application/zip',
          size: 1024,
          path: '/tmp/study-notes.zip',
          buffer: Buffer.from('PK\x03\x04 zip bytes'),
        },
      ],
      cookies: { anon_id: TREATMENT_ID },
    } as unknown as Partial<express.Request>);
    const { res, capturedSend, redirectedTo } = responseWithRedirect();

    await serviceUnderTest().handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({
      cardLimit: ANONYMOUS_CARD_CAP,
    });
    expect(redirectedTo()).toBe('/limit?kind=anonymous&cards=30');
    expect(capturedSend()).toBeNull();
    const props = conversionFailedProps();
    expect(props.reason).toBe('anonymous_cap');
    expect(props).not.toHaveProperty('arm');
  });
});

describe('UploadService.handleSyncUpload — held deck after the preview cards test', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  const FORMER_TREATMENT_ID = 'anon-preview-1';
  const FORMER_CONTROL_ID = 'anon-preview-0';
  const TOKEN = '7d1e4c2a-5b3f-4a6e-9c8d-2f1e0a9b8c7d';
  const HELD_BODY = {
    kind: 'held',
    cardCount: 21,
    cardsHeldBack: 9,
    totalCards: 30,
    deckName: 'deck',
    savedForHours: 24,
  };

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockStorageUploadFile.mockClear();
    mockStorageUploadFile.mockResolvedValue(undefined);
    mockFirstApkg = Buffer.from('capped-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  function flagsOn(...keys: string[]) {
    mockGetFeatureFlag.mockImplementation((key: unknown) =>
      Promise.resolve(keys.includes(String(key)))
    );
  }

  function heldRequest(
    anonId: string,
    headers: Record<string, string> = { 'x-recovery-token': TOKEN }
  ): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'study-notes.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/study-notes.html',
          buffer: Buffer.from('<html>study notes</html>'),
        },
      ],
      cookies: { anon_id: anonId },
      headers,
    } as unknown as Partial<express.Request>);
  }

  function heldPackages(
    packages: Array<{ name: string; cardCount: number }> = [
      { name: 'deck', cardCount: 21 },
    ]
  ) {
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ packages, warnings: [], cardsHeldBack: 9 }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  }

  function serviceUnderTest(heldDeck = new InMemoryHeldDeckRepository()) {
    return new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );
  }

  function recoveryKeysStored(): string[] {
    return mockStorageUploadFile.mock.calls
      .map(([key]) => String(key))
      .filter((key) => key.startsWith('recover/'));
  }

  function heldEventProps(): Record<string, unknown> {
    const call = trackMock.mock.calls.find(
      ([name, payload]) =>
        name === 'conversion_succeeded' &&
        (payload as { props: { held?: boolean } }).props.held === true
    );
    return (call?.[1] as { props: Record<string, unknown> }).props;
  }

  it.each([
    ['the former treatment arm', FORMER_TREATMENT_ID],
    ['the former control arm', FORMER_CONTROL_ID],
  ])(
    'holds the full deck and keeps no first cards for a visitor in %s, even with the old flag row still on',
    async (_label, anonId) => {
      flagsOn('anonymous_preview_cards');
      heldPackages();
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedStatus, capturedJson } = buildResponse();

      await serviceUnderTest(heldDeck).handleUpload(heldRequest(anonId), res);

      expect(capturedStatus()).toBe(200);
      expect(capturedJson()).toEqual(HELD_BODY);
      expect(heldDeck.rows).toHaveLength(1);
      expect(heldDeck.rows[0].pass_first_arm).toBeNull();
      expect(recoveryKeysStored()).toEqual([]);
      expect(heldEventProps()).not.toHaveProperty('preview_cards_arm');
      expect(heldEventProps()).not.toHaveProperty('preview_cards_delivered');
      expect(heldEventProps()).not.toHaveProperty('pass_first_arm');
    }
  );

  it.each([
    ['pass-first', 'anon-split-1', 'pass_first'],
    ['control', 'anon-split-2', 'control'],
  ])(
    'holds the full deck the same way for the %s arm of the split test and names the arm',
    async (_label, anonId, arm) => {
      expect(resolvePassFirstArm(anonId, true)).toBe(arm);
      flagsOn(LIMIT_WALL_PASS_FIRST_FLAG);
      heldPackages();
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedStatus, capturedJson } = buildResponse();

      await serviceUnderTest(heldDeck).handleUpload(heldRequest(anonId), res);

      expect(capturedStatus()).toBe(200);
      expect(capturedJson()).toEqual({ ...HELD_BODY, passFirstArm: arm });
      expect(heldDeck.rows).toHaveLength(1);
      expect(heldDeck.rows[0].pass_first_arm).toBe(arm);
      expect(recoveryKeysStored()).toEqual([]);
      expect(heldEventProps()).toMatchObject({ pass_first_arm: arm });
    }
  );
});

describe('UploadService.respondToBrokenUpload', () => {
  function service() {
    return new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
  }

  it('records upload_incomplete with the multer error and answers the visitor', () => {
    trackMock.mockClear();
    const { res, capturedStatus, capturedJson } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    service().respondToBrokenUpload(
      buildRequest(),
      res,
      new Error('Unexpected end of form')
    );

    expect(capturedStatus()).toBe(400);
    expect(capturedJson()).toMatchObject({ code: 'upload_incomplete' });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({
          reason: 'upload_incomplete',
          upload_error: 'Error',
        }),
      })
    );
  });

  it('keeps the upload_incomplete event to its existing props', () => {
    trackMock.mockClear();
    const { res } = buildResponse();

    service().respondToBrokenUpload(
      buildRequest(),
      res,
      new Error('Unexpected end of form')
    );

    expect(Object.keys(trackMock.mock.calls[0][1].props).sort()).toEqual([
      'input_format',
      'reason',
      'signup_origin',
      'source',
      'upload_error',
    ]);
  });

  it('names a multer error by its code', () => {
    trackMock.mockClear();
    const { res } = buildResponse();
    const error = Object.assign(new Error('Unexpected field'), {
      code: 'LIMIT_UNEXPECTED_FILE',
    });

    service().respondToBrokenUpload(buildRequest(), res, error);

    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          upload_error: 'LIMIT_UNEXPECTED_FILE',
        }),
      })
    );
  });

  it('answers 500 and blames no connection when the disk write failed', () => {
    trackMock.mockClear();
    const { res, capturedStatus, capturedJson } = buildResponse();
    const error = Object.assign(new Error('no space left on device'), {
      code: 'ENOSPC',
    });

    service().respondToBrokenUpload(buildRequest(), res, error);

    expect(capturedStatus()).toBe(500);
    expect(capturedJson()).toMatchObject({ code: 'unknown' });
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'upload_store_failed',
          upload_error: 'ENOSPC',
        }),
      })
    );
  });

  it('records client_left and answers nobody once the visitor has gone', () => {
    trackMock.mockClear();
    const { res, capturedStatus } = buildResponse();
    (res as unknown as { destroyed: boolean }).destroyed = true;

    service().respondToBrokenUpload(
      buildRequest(),
      res,
      new Error('Request closed')
    );

    expect(capturedStatus()).toBe(0);
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'client_left' }),
      })
    );
  });
});

describe('UploadService.handleSyncUpload — signed-in monthly partial delivery', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;

  beforeAll(() => {
    process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-service-test');
  });

  afterAll(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  });

  beforeEach(() => {
    MockGeneratePackagesUseCase.mockClear();
    trackMock.mockClear();
    mockFirstApkg = Buffer.from('fake-apkg');
    mockWorkspaceId = 'test-ws-id';
  });

  function usersRepoAt(cardsUsed: number): UsersRepository {
    return buildUsersRepo({
      getCardUsage: vi.fn().mockResolvedValue({
        cards_used: cardsUsed,
        month_started_at: new Date(),
      }),
    });
  }

  function throwawayRepoAt(cardsUsed: number): UsersRepository {
    return buildUsersRepo({
      getCardUsage: vi.fn().mockResolvedValue({
        cards_used: cardsUsed,
        month_started_at: new Date(),
        disposable_email: true,
      }),
    });
  }

  it.each([
    ['a signed-out visitor', null, '/limit?kind=anonymous&cards=30'],
    [
      'a throwaway-email account',
      42,
      expect.stringMatching(
        /^\/limit\?kind=card_count&used=0&limit=100&reset_on=[^&]+&deck_cap=21$/
      ),
    ],
  ])(
    'refuses %s a zip of three 10-card decks as one conversion over 21 cards',
    async (_label, owner, wall) => {
      mockGetFeatureFlag.mockImplementation((key: unknown) =>
        Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG)
      );
      const usersRepo = throwawayRepoAt(0);
      mockPartial([
        { name: 'week-one', cardCount: 10 },
        { name: 'week-two', cardCount: 10 },
        { name: 'week-three', cardCount: 10 },
      ]);
      const { res, redirectedTo, capturedSend } = responseWithRedirect();
      if (owner != null) {
        (res.locals as Record<string, unknown>).owner = owner;
      }

      await serviceUnderTest(usersRepo).handleUpload(buildRequest(), res);

      expect(redirectedTo()).toEqual(wall);
      expect(capturedSend()).toBeNull();
      expect(usersRepo.incrementCardUsage).not.toHaveBeenCalled();
      const paywallProps = trackMock.mock.calls
        .filter(([event]) => event === 'paywall_shown')
        .map(([, payload]) => (payload as { props: object }).props);
      expect(paywallProps).toHaveLength(1);
      expect(paywallProps[0]).not.toHaveProperty('wall_split_arm');
    }
  );

  function singleFileRequest(originalname: string): express.Request {
    return buildRequest({
      files: [
        {
          originalname,
          mimetype: 'text/html',
          size: 1024,
          path: `/tmp/${originalname}`,
        },
      ],
    } as unknown as Partial<express.Request>);
  }

  function mockPartial(
    packages: Array<{
      name: string;
      cardCount: number;
      cherrySkippedCount?: number;
      cardsLeftOut?: number;
    }>,
    cardsHeldBack?: number
  ) {
    const execute = vi
      .fn()
      .mockResolvedValue({ packages, warnings: [], cardsHeldBack });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    return execute;
  }

  function responseWithRedirect() {
    const built = buildResponse();
    let redirectedTo: string | null = null;
    (built.res.redirect as unknown as Mock).mockImplementation(
      (url: string) => {
        redirectedTo = url;
        return built.res;
      }
    );
    return { ...built, redirectedTo: () => redirectedTo };
  }

  function headerValue(
    res: express.Response,
    name: string
  ): string | undefined {
    const call = (res.set as Mock).mock.calls.find(
      ([headerName]) => headerName === name
    );
    return call?.[1] as string | undefined;
  }

  function exposedHeaders(res: express.Response): string {
    return headerValue(res, 'Access-Control-Expose-Headers') ?? '';
  }

  function conversionSucceededProps(): Record<string, unknown> {
    const call = trackMock.mock.calls.find(
      ([name]) => name === 'conversion_succeeded'
    );
    return (call?.[1] as { props: Record<string, unknown> }).props;
  }

  function serviceUnderTest(
    usersRepo: UsersRepository,
    heldDeck?: InMemoryHeldDeckRepository
  ) {
    return new UploadService(
      buildRepository(),
      {} as JobRepository,
      usersRepo,
      ...fakeUploadServiceDeps(heldDeck ? { heldDeck } : {})
    );
  }

  function heldUploads() {
    return mockStorageUploadFile.mock.calls.filter(([key]) =>
      String(key).startsWith('held/')
    );
  }

  function partialRequestWithBytes(): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'study-notes.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/study-notes.html',
          buffer: Buffer.from('<html>study notes</html>'),
        },
      ],
    } as unknown as Partial<express.Request>);
  }

  it('delivers the deck, holds nothing and says how many answerless lines the limit left out', async () => {
    mockStorageUploadFile.mockClear();
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    mockPartial([{ name: 'deck', cardCount: 10, cardsLeftOut: 6 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo, heldDeck).handleUpload(
      partialRequestWithBytes(),
      res
    );

    expect(capturedStatus()).toBe(200);
    expect(heldUploads()).toHaveLength(0);
    expect(headerValue(res, 'X-Cards-Left-Out')).toBe('6');
    expect(headerValue(res, 'X-Cards-Held-Back')).toBeUndefined();
    expect(exposedHeaders(res)).toContain('X-Cards-Left-Out');
    expect(conversionSucceededProps()).toMatchObject({
      card_limit_partial: true,
      cards_left_out: 6,
    });
    expect(conversionSucceededProps()).not.toHaveProperty('held_for_plan');
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 10);
  });

  it('holds the answered cards for a plan and still counts the answerless lines left out', async () => {
    mockStorageUploadFile.mockClear();
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    mockPartial([{ name: 'deck', cardCount: 10, cardsLeftOut: 2 }], 5);
    const heldDeck = new InMemoryHeldDeckRepository();
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo, heldDeck).handleUpload(
      partialRequestWithBytes(),
      res
    );

    expect(capturedStatus()).toBe(200);
    expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
    expect(headerValue(res, 'X-Cards-Left-Out')).toBe('2');
    expect(headerValue(res, 'X-Held-For-Plan')).toBe('1');
    expect(conversionSucceededProps()).toMatchObject({
      card_limit_partial: true,
      cards_held_back: 5,
      cards_left_out: 2,
      held_for_plan: true,
    });
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 10);
  });

  it.each([
    ['single', { 'pdf-fallback': 'single' }],
    ['pairs', { 'pdf-fallback': 'pairs' }],
    ['ask', null],
  ])(
    'holds a PDF answered as %s for a plan with only a concrete layout',
    async (pdfFallback, heldOptions) => {
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;

      await serviceUnderTest(usersRepo, heldDeck).handleUpload(
        buildRequest({
          files: [
            {
              originalname: 'scanned-notes.pdf',
              mimetype: 'application/pdf',
              size: 1024,
              path: '/tmp/scanned-notes.pdf',
              buffer: Buffer.from('%PDF-1.4 scanned'),
            },
          ],
          body: { 'pdf-fallback': pdfFallback },
        } as unknown as Partial<express.Request>),
        res
      );

      expect(heldDeck.rows).toHaveLength(1);
      expect(heldDeck.rows[0].card_options).toEqual(heldOptions);
    }
  );

  it('holds the source file under the owner for a week so a plan can unlock the full deck', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-18T12:00:00Z'));
    try {
      mockStorageUploadFile.mockClear();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedStatus, capturedSend } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;

      await serviceUnderTest(usersRepo, heldDeck).handleUpload(
        partialRequestWithBytes(),
        res
      );

      expect(capturedStatus()).toBe(200);
      expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
      expect(heldUploads()).toHaveLength(1);
      const [storageKey, bytes] = heldUploads()[0];
      expect(bytes).toEqual(Buffer.from('<html>study notes</html>'));
      expect(heldDeck.rows).toHaveLength(1);
      expect(heldDeck.rows[0]).toMatchObject({
        storage_key: storageKey,
        anon_id: 'plan:42',
        filename: 'study-notes.html',
        card_count: 10,
        cards_held_back: 5,
        claimed_at: null,
      });
      expect(heldDeck.rows[0].expires_at).toEqual(
        new Date('2026-10-25T12:00:00Z')
      );
      expect(headerValue(res, 'X-Held-For-Plan')).toBe('1');
      expect(exposedHeaders(res)).toContain('X-Held-For-Plan');
      expect(conversionSucceededProps()).toMatchObject({
        card_limit_partial: true,
        cards_held_back: 5,
        held_for_plan: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('still delivers the partial deck when the source cannot be held', async () => {
    mockStorageUploadFile.mockClear();
    mockStorageUploadFile.mockImplementation(async (key: string) => {
      if (key.startsWith('held/')) throw new Error('no credentials');
    });
    try {
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedStatus, capturedSend } = buildResponse();
      (res.locals as Record<string, unknown>).owner = 42;

      await serviceUnderTest(usersRepo, heldDeck).handleUpload(
        partialRequestWithBytes(),
        res
      );

      expect(capturedStatus()).toBe(200);
      expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
      expect(heldDeck.rows).toHaveLength(0);
      expect(headerValue(res, 'X-Held-For-Plan')).toBeUndefined();
      expect(conversionSucceededProps()).not.toHaveProperty('held_for_plan');
      expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 10);
    } finally {
      mockStorageUploadFile.mockReset();
      mockStorageUploadFile.mockResolvedValue(undefined);
    }
  });

  it('holds nothing when the deck fits the remaining allowance', async () => {
    mockStorageUploadFile.mockClear();
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    mockPartial([{ name: 'deck', cardCount: 10 }], 0);
    const heldDeck = new InMemoryHeldDeckRepository();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo, heldDeck).handleUpload(
      partialRequestWithBytes(),
      res
    );

    expect(heldUploads()).toHaveLength(0);
    expect(heldDeck.rows).toHaveLength(0);
    expect(headerValue(res, 'X-Held-For-Plan')).toBeUndefined();
  });

  it('still says how many toggles Cherry-pick left out on a partial deck held for a plan', async () => {
    mockStorageUploadFile.mockClear();
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    mockPartial([{ name: 'deck', cardCount: 10, cherrySkippedCount: 6 }], 5);
    const heldDeck = new InMemoryHeldDeckRepository();
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo, heldDeck).handleUpload(
      partialRequestWithBytes(),
      res
    );

    expect(headerValue(res, 'X-Held-For-Plan')).toBe('1');
    expect(headerValue(res, 'X-Cherry-Skipped-Count')).toBe('6');
    expect(exposedHeaders(res)).toContain('X-Cherry-Skipped-Count');
  });

  it('truncates a free user over their remaining allowance to a partial deck', async () => {
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
    const req = singleFileRequest('study-notes.html');
    const { res, capturedStatus, capturedSend } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
    expect(capturedStatus()).toBe(200);
    expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
    expect(headerValue(res, 'X-Card-Count')).toBe('10');
    expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
    expect(exposedHeaders(res)).toContain('X-Cards-Held-Back');
    const props = conversionSucceededProps();
    expect(props).toMatchObject({
      card_limit_partial: true,
      cards_held_back: 5,
    });
    expect(props).not.toHaveProperty('arm');
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 10);
    expect(trackMock).not.toHaveBeenCalledWith(
      'conversion_failed',
      expect.anything()
    );
    expect(trackMock).not.toHaveBeenCalledWith(
      'paywall_shown',
      expect.anything()
    );
  });

  it('leaves a deck that fits the remaining allowance untouched', async () => {
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 0);
    const req = singleFileRequest('study-notes.html');
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
    expect(capturedStatus()).toBe(200);
    expect(headerValue(res, 'X-Cards-Held-Back')).toBeUndefined();
    expect(exposedHeaders(res)).not.toContain('X-Cards-Held-Back');
    const props = conversionSucceededProps();
    expect(props).not.toHaveProperty('card_limit_partial');
    expect(props).not.toHaveProperty('arm');
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 10);
  });

  it('truncates a single zip export the same way as a single file', async () => {
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
    const req = buildRequest({
      files: [
        {
          originalname: 'export.zip',
          mimetype: 'application/zip',
          size: 1024,
          path: '/tmp/export.zip',
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
    expect(capturedStatus()).toBe(200);
    expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 10);
  });

  it('still refuses a zip whose cards were not cut to the allowance', async () => {
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
    mockPartial([{ name: 'deck', cardCount: 30 }], 0);
    const req = buildRequest({
      files: [
        {
          originalname: 'export.zip',
          mimetype: 'application/zip',
          size: 1024,
          path: '/tmp/export.zip',
        },
      ],
    } as unknown as Partial<express.Request>);
    const { res, capturedSend, redirectedTo } = responseWithRedirect();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo).handleUpload(req, res);

    expect(redirectedTo()).toEqual(cardLimitWall(90));
    expect(capturedSend()).toBeNull();
    expect(usersRepo.incrementCardUsage).not.toHaveBeenCalled();
  });

  it('hard-refuses when the user has zero remaining allowance', async () => {
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT);
    const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = singleFileRequest('study-notes.html');
    const { res, capturedSend, redirectedTo } = responseWithRedirect();
    (res.locals as Record<string, unknown>).owner = 42;

    await serviceUnderTest(usersRepo).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    expect(redirectedTo()).toEqual(cardLimitWall(100));
    expect(capturedSend()).toBeNull();
    expect(usersRepo.incrementCardUsage).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith(
      'paywall_shown',
      expect.objectContaining({
        props: expect.objectContaining({ kind: 'card_count' }),
      })
    );
  });

  it.each([
    [
      'a multi-file upload',
      [
        {
          originalname: 'week-one.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/week-one.html',
        },
        {
          originalname: 'week-two.html',
          mimetype: 'text/html',
          size: 1024,
          path: '/tmp/week-two.html',
        },
      ],
    ],
  ])(
    'keeps %s on the hard-refuse path with no cardLimit',
    async (_label, files) => {
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
      const req = buildRequest({
        files,
      } as unknown as Partial<express.Request>);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = 42;

      await serviceUnderTest(usersRepo).handleUpload(req, res);

      expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
      expect(redirectedTo()).toEqual(cardLimitWall(90));
    }
  );

  it('never truncates a paying user over the allowance', async () => {
    const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT * 2);
    const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
    const req = singleFileRequest('study-notes.html');
    const { res, capturedStatus } = buildResponse();
    (res.locals as Record<string, unknown>).owner = 42;
    (res.locals as Record<string, unknown>).subscriber = true;

    await serviceUnderTest(usersRepo).handleUpload(req, res);

    expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
    expect(capturedStatus()).toBe(200);
    expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(42, 30);
  });
  describe('while the signed-in wall split runs', () => {
    const WALL_ARM_OWNER = 42;
    const CONTROL_ARM_OWNER = 43;

    function splitOn() {
      mockGetFeatureFlag.mockImplementation((key: unknown) =>
        Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG)
      );
    }

    function tracked(name: string): Array<Record<string, unknown>> {
      return trackMock.mock.calls
        .filter(([event]) => event === name)
        .map(([, payload]) => payload as Record<string, unknown>);
    }

    function trackedProps(name: string): Array<Record<string, unknown>> {
      return tracked(name).map(
        (payload) => payload.props as Record<string, unknown>
      );
    }

    function multiFileRequest(): express.Request {
      return buildRequest({
        files: ['week-one.html', 'week-two.html'].map((originalname) => ({
          originalname,
          mimetype: 'text/html',
          size: 1024,
          path: `/tmp/${originalname}`,
        })),
      } as unknown as Partial<express.Request>);
    }

    beforeEach(() => {
      creditLedger.purchasedCredits = 0;
    });

    afterEach(() => {
      creditLedger.purchasedCredits = null;
    });

    it('sits in the arms the tests below rely on', () => {
      expect(resolveSignedInWallArm(WALL_ARM_OWNER, true)).toBe('wall');
      expect(resolveSignedInWallArm(CONTROL_ARM_OWNER, true)).toBe('control');
    });

    it('keeps a pack holder in the wall arm on the cards that fit, outside the test', async () => {
      splitOn();
      creditLedger.purchasedCredits = 250;
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.html'),
        res
      );

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(capturedStatus()).toBe(200);
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
      expect(conversionSucceededProps()).not.toHaveProperty('wall_split_arm');
    });

    it('names no arm on the wall a pack holder with no cards left gets', async () => {
      splitOn();
      creditLedger.purchasedCredits = 250;
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT);
      mockPartial([{ name: 'deck', cardCount: 30 }]);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.html'),
        res
      );

      expect(redirectedTo()).toEqual(cardLimitWall(100));
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count' },
      ]);
    });

    it('records no exposure and no arm while the flag is off', async () => {
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.html'),
        res
      );

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(capturedStatus()).toBe(200);
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
      expect(conversionSucceededProps()).not.toHaveProperty('wall_split_arm');
    });

    it('leaves the arm off the wall while the flag is off', async () => {
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT);
      mockPartial([{ name: 'deck', cardCount: 30 }]);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.html'),
        res
      );

      expect(redirectedTo()).toEqual(cardLimitWall(100));
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count' },
      ]);
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });

    it('gives the wall arm the limit wall instead of the cards that fit', async () => {
      splitOn();
      mockStorageUploadFile.mockClear();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 15 }]);
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedSend, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo, heldDeck).handleUpload(
        partialRequestWithBytes(),
        res
      );

      expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
      expect(redirectedTo()).toEqual(cardLimitWall(90));
      expect(capturedSend()).toBeNull();
      expect(usersRepo.incrementCardUsage).not.toHaveBeenCalled();
      expect(heldUploads()).toHaveLength(0);
      expect(heldDeck.rows).toHaveLength(0);
      expect(tracked('signed_in_wall_split_exposed')).toEqual([
        {
          userId: WALL_ARM_OWNER,
          props: { wall_split_arm: 'wall', outcome: 'wall', source: 'upload' },
        },
      ]);
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count', wall_split_arm: 'wall' },
      ]);
      expect(trackedProps('conversion_failed')).toEqual([
        expect.objectContaining({ reason: 'monthly_limit' }),
      ]);
      expect(tracked('conversion_succeeded')).toEqual([]);
    });

    it('keeps the control arm on the cards that fit and the held file', async () => {
      splitOn();
      mockStorageUploadFile.mockClear();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const heldDeck = new InMemoryHeldDeckRepository();
      const { res, capturedStatus, capturedSend } = buildResponse();
      (res.locals as Record<string, unknown>).owner = CONTROL_ARM_OWNER;

      await serviceUnderTest(usersRepo, heldDeck).handleUpload(
        partialRequestWithBytes(),
        res
      );

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(capturedStatus()).toBe(200);
      expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
      expect(headerValue(res, 'X-Held-For-Plan')).toBe('1');
      expect(heldDeck.rows).toHaveLength(1);
      expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(
        CONTROL_ARM_OWNER,
        10
      );
      expect(tracked('signed_in_wall_split_exposed')).toEqual([
        {
          userId: CONTROL_ARM_OWNER,
          props: {
            wall_split_arm: 'control',
            outcome: 'partial',
            source: 'upload',
          },
        },
      ]);
      expect(tracked('paywall_shown')).toEqual([]);
    });

    it.each([
      {
        arm: 'control',
        owner: CONTROL_ARM_OWNER,
        deck: { name: 'deck', cardCount: 10, cardsLeftOut: 6 },
        outcome: 'partial',
      },
      {
        arm: 'wall',
        owner: WALL_ARM_OWNER,
        deck: { name: 'deck', cardCount: 16 },
        outcome: 'wall',
      },
    ])(
      'records the $arm arm when only answerless lines pass the limit',
      async ({ arm, owner, deck, outcome }) => {
        splitOn();
        const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
        mockPartial([deck], 0);
        const { res } = responseWithRedirect();
        (res.locals as Record<string, unknown>).owner = owner;

        await serviceUnderTest(usersRepo).handleUpload(
          singleFileRequest('study-notes.html'),
          res
        );

        expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
          { wall_split_arm: arm, outcome, source: 'upload' },
        ]);
      }
    );

    it.each(['dropbox', 'google_drive'])(
      'gives the wall arm the limit wall for a file from %s',
      async (source) => {
        splitOn();
        const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
        const execute = mockPartial([{ name: 'deck', cardCount: 15 }]);
        const req = buildRequest({
          ...singleFileRequest('study-notes.html'),
          path: `/api/upload/${source}`,
        } as unknown as Partial<express.Request>);
        const { res, redirectedTo } = responseWithRedirect();
        (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

        await serviceUnderTest(usersRepo).handleUpload(req, res);

        expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
        expect(redirectedTo()).toEqual(cardLimitWall(90));
        expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
          { wall_split_arm: 'wall', outcome: 'wall', source },
        ]);
      }
    );

    it.each(['dropbox', 'google_drive'])(
      'keeps the control arm on the cards that fit for a file from %s',
      async (source) => {
        splitOn();
        const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
        const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
        const req = buildRequest({
          ...singleFileRequest('study-notes.html'),
          path: `/api/upload/${source}`,
        } as unknown as Partial<express.Request>);
        const { res, capturedStatus } = buildResponse();
        (res.locals as Record<string, unknown>).owner = CONTROL_ARM_OWNER;

        await serviceUnderTest(usersRepo).handleUpload(req, res);

        expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
        expect(capturedStatus()).toBe(200);
        expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
          { wall_split_arm: 'control', outcome: 'partial', source },
        ]);
      }
    );

    it('records the control arm once when its zip was not cut and hits the wall', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      mockPartial([{ name: 'deck', cardCount: 30 }], 0);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = CONTROL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(buildRequest(), res);

      expect(redirectedTo()).toEqual(cardLimitWall(90));
      expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
        { wall_split_arm: 'control', outcome: 'wall', source: 'upload' },
      ]);
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count', wall_split_arm: 'control' },
      ]);
    });

    it.each([
      ['wall', WALL_ARM_OWNER],
      ['control', CONTROL_ARM_OWNER],
    ])(
      'delivers a deck that fits whole in the %s arm with no exposure',
      async (_arm, owner) => {
        splitOn();
        const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
        mockPartial([{ name: 'deck', cardCount: 10 }], 0);
        const { res, capturedStatus, capturedSend } = buildResponse();
        (res.locals as Record<string, unknown>).owner = owner;

        await serviceUnderTest(usersRepo).handleUpload(
          singleFileRequest('study-notes.html'),
          res
        );

        expect(capturedStatus()).toBe(200);
        expect(capturedSend()).toEqual(Buffer.from('fake-apkg'));
        expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(owner, 10);
        expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
        expect(tracked('paywall_shown')).toEqual([]);
      }
    );

    it.each([
      ['wall', WALL_ARM_OWNER],
      ['control', CONTROL_ARM_OWNER],
    ])(
      'names the %s arm on the wall both arms get with no cards left, with no exposure',
      async (arm, owner) => {
        splitOn();
        const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT);
        mockPartial([{ name: 'deck', cardCount: 30 }]);
        const { res, redirectedTo } = responseWithRedirect();
        (res.locals as Record<string, unknown>).owner = owner;

        await serviceUnderTest(usersRepo).handleUpload(
          singleFileRequest('study-notes.html'),
          res
        );

        expect(redirectedTo()).toEqual(cardLimitWall(100));
        expect(trackedProps('paywall_shown')).toEqual([
          { source: 'upload', kind: 'card_count', wall_split_arm: arm },
        ]);
        expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
      }
    );

    it('names the arm on the wall a multi-file upload always gets, with no exposure', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      mockPartial([{ name: 'deck', cardCount: 30 }]);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(multiFileRequest(), res);

      expect(redirectedTo()).toEqual(cardLimitWall(90));
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count', wall_split_arm: 'wall' },
      ]);
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });

    it('keeps a connector call in the wall arm on the cards that fit', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;
      (res.locals as Record<string, unknown>).mcp_auth = true;

      await serviceUnderTest(usersRepo).handleUpload(
        partialRequestWithBytes(),
        res
      );

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(capturedStatus()).toBe(200);
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });

    it('leaves the arm off a connector call that hits the wall', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT);
      mockPartial([{ name: 'deck', cardCount: 30 }]);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;
      (res.locals as Record<string, unknown>).mcp_auth = true;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.html'),
        res
      );

      expect(redirectedTo()).toEqual(cardLimitWall(100));
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count' },
      ]);
    });

    it('keeps a native app upload in the wall arm on the cards that fit', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const req = singleFileRequest('study-notes.html');
      req.body = { source: 'app' };
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(req, res);

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(capturedStatus()).toBe(200);
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });

    it.each([
      ['wall', WALL_ARM_OWNER, { name: 'deck', cardCount: 15 }, undefined],
      ['control', CONTROL_ARM_OWNER, { name: 'deck', cardCount: 10 }, 5],
    ] as const)(
      'gives a throwaway-email account cut by the month what the %s arm gives every free account',
      async (arm, owner, deck, heldBack) => {
        splitOn();
        const usersRepo = throwawayRepoAt(MONTHLY_CARD_LIMIT - 10);
        const execute = mockPartial([deck], heldBack);
        const { res, redirectedTo } = responseWithRedirect();
        (res.locals as Record<string, unknown>).owner = owner;

        await serviceUnderTest(usersRepo).handleUpload(
          singleFileRequest('study-notes.html'),
          res
        );

        expect(headerValue(res, 'X-Deck-Card-Cap')).toBeUndefined();
        if (arm === 'wall') {
          expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
          expect(redirectedTo()).toEqual(cardLimitWall(90));
        } else {
          expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
          expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
        }
        expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
          {
            wall_split_arm: arm,
            outcome: arm === 'wall' ? 'wall' : 'partial',
            source: 'upload',
          },
        ]);
        expect(trackedProps('paywall_shown')).toEqual(
          arm === 'wall'
            ? [{ source: 'upload', kind: 'card_count', wall_split_arm: 'wall' }]
            : []
        );
      }
    );

    it.each([
      [30, ANONYMOUS_CARD_CAP, '9'],
      [MONTHLY_CARD_LIMIT - 10, 10, '20'],
    ])(
      'cuts a native app upload from a throwaway-email account at %i used to %i cards in the wall arm',
      async (cardsUsed, cardLimit, heldBack) => {
        splitOn();
        const usersRepo = throwawayRepoAt(cardsUsed);
        const execute = mockPartial(
          [{ name: 'deck', cardCount: cardLimit }],
          Number(heldBack)
        );
        const req = singleFileRequest('study-notes.html');
        req.body = { source: 'app' };
        const { res, capturedStatus } = buildResponse();
        (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

        await serviceUnderTest(usersRepo).handleUpload(req, res);

        expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit });
        expect(capturedStatus()).toBe(200);
        expect(headerValue(res, 'X-Cards-Held-Back')).toBe(heldBack);
        expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
      }
    );

    it('keeps a Word file uploaded on the page on the cards that fit in the wall arm', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.docx'),
        res
      );

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(capturedStatus()).toBe(200);
      expect(headerValue(res, 'X-Cards-Held-Back')).toBe('5');
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });

    it('leaves the arm off the wall for a Word file uploaded on the page', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT);
      mockPartial([{ name: 'deck', cardCount: 30 }]);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.docx'),
        res
      );

      expect(redirectedTo()).toEqual(cardLimitWall(100));
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'upload', kind: 'card_count' },
      ]);
    });

    it('gives the wall arm the limit wall for a Word file from Dropbox', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      mockPartial([{ name: 'deck', cardCount: 15 }]);
      const req = buildRequest({
        ...singleFileRequest('study-notes.docx'),
        path: '/api/upload/dropbox',
      } as unknown as Partial<express.Request>);
      const { res, redirectedTo } = responseWithRedirect();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;

      await serviceUnderTest(usersRepo).handleUpload(req, res);

      expect(redirectedTo()).toEqual(cardLimitWall(90));
      expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
        { wall_split_arm: 'wall', outcome: 'wall', source: 'dropbox' },
      ]);
    });

    it('still cuts a held deck claimed by an account in the wall arm to the cards that fit', async () => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT - 10);
      const execute = mockPartial([{ name: 'deck', cardCount: 10 }], 5);
      const [file] = partialRequestWithBytes().files as UploadedFile[];

      const claimed = await serviceUnderTest(usersRepo).convertHeldFileForOwner(
        String(WALL_ARM_OWNER),
        file,
        false,
        null,
        'request-1',
        null
      );

      expect(execute.mock.calls[0][6]).toMatchObject({ cardLimit: 10 });
      expect(claimed).toMatchObject({ cardCount: 10, cardsHeldBack: 5 });
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });

    it.each([
      ['a subscriber or pass holder', 'subscriber'],
      ['a lifetime account', 'patreon'],
    ])('never walls %s in the wall arm', async (_account, paidBy) => {
      splitOn();
      const usersRepo = usersRepoAt(MONTHLY_CARD_LIMIT * 2);
      const execute = mockPartial([{ name: 'deck', cardCount: 30 }]);
      const { res, capturedStatus } = buildResponse();
      (res.locals as Record<string, unknown>).owner = WALL_ARM_OWNER;
      (res.locals as Record<string, unknown>)[paidBy] = true;

      await serviceUnderTest(usersRepo).handleUpload(
        singleFileRequest('study-notes.html'),
        res
      );

      expect(execute.mock.calls[0][6]).not.toHaveProperty('cardLimit');
      expect(capturedStatus()).toBe(200);
      expect(usersRepo.incrementCardUsage).toHaveBeenCalledWith(
        WALL_ARM_OWNER,
        30
      );
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
    });
  });
});

describe('UploadService.convertHeldFileForPass', () => {
  afterEach(() => {
    mockFirstApkg = null;
  });

  function heldFile() {
    return {
      fieldname: 'file',
      originalname: 'notes.html',
      encoding: '7bit',
      mimetype: 'application/octet-stream',
      size: 13,
      buffer: Buffer.from('<html></html>'),
      key: 'held/abc',
    } as unknown as Parameters<UploadService['convertHeldFileForPass']>[1];
  }

  function mockPackages(packages: Array<{ name: string; cardCount: number }>) {
    const execute = vi.fn().mockResolvedValue({ packages, warnings: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
    return execute;
  }

  it('builds every card as a paying pass holder, metered against the pass, with AI off', async () => {
    const execute = mockPackages([{ name: 'notes', cardCount: 150 }]);
    mockFirstApkg = Buffer.from('APKG');
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({})
    );

    const result = await service.convertHeldFileForPass(
      7,
      heldFile(),
      { 'basic-reversed': 'true', 'claude-ai-flashcards': 'true' },
      'req-1'
    );

    expect(result).toEqual({
      apkg: Buffer.from('APKG'),
      cardCount: 150,
      deckName: 'notes',
    });
    const [paying, files, settings, , , ownerId, options] =
      execute.mock.calls[0];
    expect(paying).toBe(true);
    expect(files[0].originalname).toBe('notes.html');
    expect(settings).toMatchObject({
      basicReversed: true,
      claudeAIFlashcards: false,
    });
    expect(ownerId).toBeNull();
    expect(options).toEqual({ requestId: 'req-1', anonymousPassId: 7 });
  });

  it('throws EmptyDeckError when the rebuilt deck has no cards', async () => {
    mockPackages([{ name: 'notes', cardCount: 0 }]);
    const service = new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({})
    );

    await expect(
      service.convertHeldFileForPass(7, heldFile(), {}, 'req-1')
    ).rejects.toBeInstanceOf(EmptyDeckError);
  });
});

describe('walkMediaFiles', () => {
  it('returns workspace-relative paths so nested media keep their folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-media-'));
    fs.mkdirSync(path.join(dir, 'folderA'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'root.png'), 'a');
    fs.writeFileSync(path.join(dir, 'folderA', 'image.png'), 'b');
    fs.writeFileSync(path.join(dir, 'page.html'), '<html></html>');
    fs.writeFileSync(path.join(dir, 'guids.json'), '[]');

    const media = walkMediaFiles(dir).sort();

    expect(media).toEqual(['folderA/image.png', 'root.png']);
  });
});

import {
  releaseCreditMarker,
  resetCreditMarkers,
  takeCreditMarker,
} from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';

describe('UploadService.handleUpload — the free AI credits gift', () => {
  let tmpDir: string;
  let infoSpy: MockInstance;

  const giftGrant = {
    id: 3,
    userId: 42,
    credits: 100,
    claimedAt: new Date('2026-11-25T10:00:00.000Z'),
    expiresAt: new Date('2099-11-27T10:00:00.000Z'),
  };

  function giftReaders(options: {
    enabled?: boolean;
    grant?: typeof giftGrant | null;
    spendUsd?: number;
    planSpent?: boolean;
  }) {
    return () => ({
      isEnabled: async () => options.enabled ?? true,
      findGrant: async () =>
        options.grant === undefined ? giftGrant : options.grant,
      giftCostSince: async () => options.spendUsd ?? 0,
      now: () => new Date('2026-11-25T12:00:00.000Z'),
      planSpent: async () => options.planSpent ?? false,
      startGrant: async () => null,
    });
  }

  function jobRepository(): JobRepository {
    return {
      create: vi.fn().mockResolvedValue(undefined),
      updateJobStatus: vi.fn().mockResolvedValue(undefined),
      findJobById: vi.fn().mockResolvedValue({ id: 7 }),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;
  }

  function aiRequest(): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'lecture.html',
          mimetype: 'text/html',
          size: 4096,
          path: '/tmp/lecture.html',
        } as unknown as Express.Multer.File,
      ],
      body: { 'claude-ai-flashcards': 'true' },
    });
  }

  function signedIn(subscriber: boolean) {
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).owner = 42;
    (built.res.locals as Record<string, unknown>).subscriber = subscriber;
    return built;
  }

  function serviceWith(
    jobs: JobRepository,
    readers: ReturnType<typeof giftReaders>
  ) {
    return new UploadService(
      buildRepository(),
      jobs,
      buildUsersRepo(),
      ...fakeUploadServiceDeps(),
      undefined,
      readers
    );
  }

  let execute: Mock;

  beforeEach(() => {
    resetCreditMarkers();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gift-ws-'));
    mockWorkspaceLocation = tmpDir;
    mockWorkspaceId = 'gift-ws-id';
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    execute = vi.fn().mockResolvedValue({ packages: [], warnings: [] });
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return { execute } as unknown as InstanceType<
        typeof GeneratePackagesUseCase
      >;
    });
  });

  afterEach(() => {
    infoSpy.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sends a free account with gift credits to the Claude job, on the gift alone and still unpaid', async () => {
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(false);

    await serviceWith(jobs, giftReaders({})).handleUpload(aiRequest(), res);

    expect(capturedStatus()).toBe(202);
    expect(jobs.create).toHaveBeenCalledWith(
      'gift-ws-id',
      '42',
      expect.any(String),
      'claude'
    );
    const [paying, , , , , userId, context] = execute.mock.calls[0];
    expect(paying).toBe(false);
    expect(userId).toBe(42);
    expect(context).toMatchObject({ aiGift: 'only', cardLimit: 100 });
  });

  it('sends a free account with gift credits and no cards left this month to the Claude job, the month capping only cards Claude does not make', async () => {
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(false);
    const service = new UploadService(
      buildRepository(),
      jobs,
      buildUsersRepo({
        getCardUsage: vi.fn().mockResolvedValue({
          cards_used: MONTHLY_CARD_LIMIT,
          month_started_at: new Date(),
        }),
      }),
      ...fakeUploadServiceDeps(),
      undefined,
      giftReaders({})
    );

    await service.handleUpload(aiRequest(), res);

    expect(capturedStatus()).toBe(202);
    expect(jobs.create).toHaveBeenCalledWith(
      'gift-ws-id',
      '42',
      expect.any(String),
      'claude'
    );
    const [, , , , , , context] = execute.mock.calls[0];
    expect(context).toMatchObject({ aiGift: 'only', cardLimit: 0 });
  });

  function sendsCards() {
    mockFirstApkg = Buffer.from('fake-apkg');
    execute.mockResolvedValue({
      packages: [{ name: 'lecture', cardCount: 12 }],
      warnings: [],
    });
  }

  function renamed(request: express.Request, name: string) {
    (request.files as Array<{ originalname: string }>)[0].originalname = name;
    return request;
  }

  function sendsCardsOnSyncPath() {
    mockFirstApkg = Buffer.from('fake-apkg');
  }

  it("builds a spent gift's upload with the standard parser and the credits notice", async () => {
    sendsCards();
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(false);

    await serviceWith(jobs, giftReaders({ spendUsd: 1 })).handleUpload(
      aiRequest(),
      res
    );

    expect(capturedStatus()).not.toBe(202);
    expect(jobs.create).not.toHaveBeenCalled();
    expect(res.set).toHaveBeenCalledWith(
      'X-Warning-Code',
      'ai-credits-exhausted'
    );
  });

  it('runs one gift-only conversion per account at a time; a second gets the standard parser and the busy notice', async () => {
    const jobs = jobRepository();
    let finish: () => void = () => undefined;
    execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ packages: [], warnings: [] });
        })
    );
    const service = serviceWith(jobs, giftReaders({}));
    const first = signedIn(false);
    await service.handleUpload(aiRequest(), first.res);
    expect(first.capturedStatus()).toBe(202);

    sendsCards();
    const second = signedIn(false);
    await service.handleUpload(renamed(aiRequest(), 'other.html'), second.res);

    expect(second.capturedStatus()).not.toBe(202);
    expect(jobs.create).toHaveBeenCalledTimes(1);
    expect(second.res.set).toHaveBeenCalledWith(
      'X-Warning-Code',
      'ai-gift-busy'
    );
    expect(second.res.set).toHaveBeenCalledWith(
      'X-Warning',
      'Another conversion is using your free AI credits. This deck was made without AI. Try again when the other one finishes.'
    );

    finish();
    await new Promise((resolve) => setImmediate(resolve));
    const third = signedIn(false);
    await service.handleUpload(renamed(aiRequest(), 'third.html'), third.res);
    expect(third.capturedStatus()).toBe(202);
  });

  it('reads the gift only when the upload asked for Claude cards', async () => {
    sendsCards();
    const readers = vi.fn(giftReaders({}));
    const { res } = signedIn(false);
    const request = aiRequest();
    request.body = {};

    await serviceWith(jobRepository(), readers).handleUpload(request, res);

    expect(readers).not.toHaveBeenCalled();
  });

  it('keeps a free account on the free path while the switch is off, even holding a gift', async () => {
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(false);

    await serviceWith(jobs, giftReaders({ enabled: false })).handleUpload(
      aiRequest(),
      res
    );

    expect(capturedStatus()).not.toBe(202);
    expect(jobs.create).not.toHaveBeenCalled();
  });

  it('leaves a paying account whose plan has credits untouched: no gift, no marker', async () => {
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(true);

    await serviceWith(jobs, giftReaders({ planSpent: false })).handleUpload(
      aiRequest(),
      res
    );

    expect(capturedStatus()).toBe(202);
    const [paying, , , , , , context] = execute.mock.calls[0];
    expect(paying).toBe(true);
    expect(context).not.toHaveProperty('aiGift');
    expect(takeCreditMarker(42)).not.toBeNull();
  });

  it('lets a paying account whose plan is spent draw on the gift while it holds the marker', async () => {
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(true);

    await serviceWith(jobs, giftReaders({ planSpent: true })).handleUpload(
      aiRequest(),
      res
    );

    expect(capturedStatus()).toBe(202);
    const [, , , , , , context] = execute.mock.calls[0];
    expect(context).toMatchObject({ aiGift: 'fallback' });
  });

  it('runs a spent-plan paying upload as it does with no credits when another gift conversion holds the marker', async () => {
    const held = takeCreditMarker(42);
    const jobs = jobRepository();
    const { res, capturedStatus } = signedIn(true);

    await serviceWith(jobs, giftReaders({ planSpent: true })).handleUpload(
      aiRequest(),
      res
    );

    expect(capturedStatus()).toBe(202);
    const [, , , , , , context] = execute.mock.calls[0];
    expect(context).not.toHaveProperty('aiGift');
    releaseCreditMarker(held);
  });

  it('starts exactly one gift-funded job when two uploads arrive together', async () => {
    const jobs = jobRepository();
    execute.mockImplementation((...args: unknown[]) =>
      (args[6] as { aiGift?: string } | undefined)?.aiGift === 'only'
        ? new Promise(() => undefined)
        : Promise.resolve({
            packages: [{ name: 'lecture', cardCount: 12 }],
            warnings: [],
          })
    );
    sendsCardsOnSyncPath();
    const service = serviceWith(jobs, giftReaders({}));
    const first = signedIn(false);
    const second = signedIn(false);

    await Promise.all([
      service.handleUpload(renamed(aiRequest(), 'one.html'), first.res),
      service.handleUpload(renamed(aiRequest(), 'two.html'), second.res),
    ]);

    const giftJobs = execute.mock.calls.filter(
      ([, , , , , , context]) => context?.aiGift === 'only'
    );
    expect(giftJobs).toHaveLength(1);
    expect(jobs.create).toHaveBeenCalledTimes(1);
  });

  function imageRequest(): express.Request {
    return buildRequest({
      files: [
        {
          originalname: 'slide.png',
          mimetype: 'image/png',
          size: 2048,
          buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            'base64'
          ),
        } as unknown as Express.Multer.File,
      ],
      body: { 'claude-ai-flashcards': 'true' },
    });
  }

  it.each([
    ['a gift-only account', false, 'only'],
    ['a paying account whose plan is spent', true, 'fallback'],
  ])(
    'takes no gift marker for an image upload by %s, so a document upload at the same time still converts on the gift',
    async (_label, subscriber, mode) => {
      let finishImage: () => void = () => undefined;
      let imageStarted: () => void = () => undefined;
      const imageRunning = new Promise<void>((resolve) => {
        imageStarted = resolve;
      });
      const vision = {
        execute: vi.fn(() => {
          imageStarted();
          return new Promise((_resolve, reject) => {
            finishImage = () => reject(new Error('vision stopped'));
          });
        }),
      } as unknown as PhotoToFlashcardsUseCase;
      const jobs = jobRepository();
      const service = new UploadService(
        buildRepository(),
        jobs,
        buildUsersRepo(),
        ...fakeUploadServiceDeps({ photoToFlashcards: vision }),
        undefined,
        giftReaders({ planSpent: true })
      );
      const image = signedIn(subscriber);
      const imageUpload = service
        .handleUpload(imageRequest(), image.res)
        .catch(() => undefined);
      await imageRunning;

      const document = signedIn(subscriber);
      await service.handleUpload(aiRequest(), document.res);

      expect(document.capturedStatus()).toBe(202);
      const [, , , , , , context] = execute.mock.calls[0];
      expect(context).toMatchObject({ aiGift: mode });
      finishImage();
      await imageUpload;
    }
  );

  it.each(['notes.epub', 'outline.opml', 'export.xml', 'My Clippings.txt'])(
    'takes no gift marker for %s, which never reaches Claude',
    async (name) => {
      let markerFree: boolean | null = null;
      execute.mockImplementation(async () => {
        const marker = takeCreditMarker(42);
        markerFree = marker != null;
        releaseCreditMarker(marker);
        return { packages: [], warnings: [] };
      });
      const { res } = signedIn(false);

      await serviceWith(jobRepository(), giftReaders({}))
        .handleUpload(renamed(aiRequest(), name), res)
        .catch(() => undefined);

      expect(markerFree).toBe(true);
      const [, , , , , , context] = execute.mock.calls[0];
      expect(context ?? {}).not.toHaveProperty('aiGift');
    }
  );

  it('still takes the gift marker for a zip, whose contents are only known after extraction', async () => {
    let markerFree: boolean | null = null;
    execute.mockImplementation(async () => {
      const marker = takeCreditMarker(42);
      markerFree = marker != null;
      releaseCreditMarker(marker);
      return { packages: [], warnings: [] };
    });
    const { res, capturedStatus } = signedIn(false);

    await serviceWith(jobRepository(), giftReaders({})).handleUpload(
      renamed(aiRequest(), 'export.zip'),
      res
    );

    expect(capturedStatus()).toBe(202);
    expect(markerFree).toBe(false);
  });

  it('releases the marker when the upload stops before its job starts', async () => {
    const jobs = jobRepository();
    (jobs.create as Mock).mockRejectedValueOnce(new Error('insert failed'));
    const { res } = signedIn(false);

    await serviceWith(jobs, giftReaders({}))
      .handleUpload(aiRequest(), res)
      .catch(() => undefined);

    expect(takeCreditMarker(42)).not.toBeNull();
  });

  it('releases the marker when the same file is already converting', async () => {
    const jobs = jobRepository();
    execute.mockImplementationOnce(() => new Promise(() => undefined));
    const service = serviceWith(jobs, giftReaders({ planSpent: true }));
    const first = signedIn(true);
    await service.handleUpload(aiRequest(), first.res);
    const firstMarkerHeld = takeCreditMarker(42) == null;

    const second = signedIn(true);
    await service.handleUpload(aiRequest(), second.res);

    expect(firstMarkerHeld).toBe(true);
    expect(second.capturedStatus()).toBe(409);
  });
});

describe('UploadService.restartClaudeJob — the free AI credits gift', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let base: string;

  beforeEach(() => {
    resetCreditMarkers();
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'gift-restart-'));
    process.env.WORKSPACE_BASE = base;
    fs.mkdirSync(path.join(base, 'job-ws'));
    fs.writeFileSync(
      path.join(base, 'job-ws', 'page.html'),
      '<html><body>Q/A</body></html>'
    );
  });

  afterEach(() => {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(base, { recursive: true, force: true });
  });

  function restartJobs(): JobRepository {
    return {
      findJobById: vi
        .fn()
        .mockResolvedValue({ id: 1, object_id: 'job-ws', type: 'claude' }),
      restartJob: vi.fn().mockResolvedValue({ id: 1 }),
      updateJobStatus: vi.fn().mockResolvedValue(undefined),
      deleteJob: vi.fn().mockResolvedValue(undefined),
    } as unknown as JobRepository;
  }

  function restartReaders(planSpent: boolean) {
    return () => ({
      isEnabled: async () => true,
      findGrant: async () => ({
        id: 3,
        userId: 42,
        credits: 100,
        claimedAt: new Date('2026-11-25T10:00:00.000Z'),
        expiresAt: new Date('2099-11-27T10:00:00.000Z'),
      }),
      giftCostSince: async () => 0,
      now: () => new Date('2026-11-25T12:00:00.000Z'),
      planSpent: async () => planSpent,
      startGrant: async () => null,
    });
  }

  function restartRequest(): express.Request {
    return { params: { jobId: '1' } } as unknown as express.Request;
  }

  function restartResponse(subscriber: boolean) {
    const built = buildResponse();
    (built.res.locals as Record<string, unknown>).owner = 42;
    (built.res.locals as Record<string, unknown>).subscriber = subscriber;
    return built;
  }

  it.each([
    ['a gift-only account', false],
    ['a paying account on its gift', true],
  ])(
    'refuses a restart for %s while another conversion holds the gift',
    async (_label, subscriber) => {
      const held = takeCreditMarker(42);
      const jobs = restartJobs();
      const { res, capturedStatus, capturedJson } = restartResponse(subscriber);

      await new UploadService(
        buildRepository(),
        jobs,
        buildUsersRepo(),
        ...fakeUploadServiceDeps(),
        undefined,
        restartReaders(true)
      ).restartClaudeJob(restartRequest(), res);

      expect(capturedStatus()).toBe(409);
      expect(capturedJson()).toEqual({
        error:
          'Another conversion is using your free AI credits. This deck was made without AI. Try again when the other one finishes.',
        code: 'ai-gift-busy',
      });
      expect(jobs.restartJob).not.toHaveBeenCalled();
      releaseCreditMarker(held);
    }
  );

  it('holds the gift marker while a gift restart runs and frees it after', async () => {
    const jobs = restartJobs();
    let failed!: () => void;
    const settled = new Promise<void>((resolve) => {
      failed = resolve;
    });
    (jobs.updateJobStatus as Mock).mockImplementation(
      async (_id: string, _owner: string, status: string) => {
        if (status === 'failed') failed();
      }
    );
    const { res, capturedStatus } = restartResponse(false);

    await new UploadService(
      buildRepository(),
      jobs,
      buildUsersRepo(),
      ...fakeUploadServiceDeps(),
      undefined,
      restartReaders(false)
    ).restartClaudeJob(restartRequest(), res);

    expect(capturedStatus()).toBe(202);
    await settled;
    await new Promise((resolve) => setImmediate(resolve));
    expect(takeCreditMarker(42)).not.toBeNull();
  });

  it('does not refuse a gift-only restart for gift-busy while the switch is off, and makes no gift-paid call', async () => {
    const held = takeCreditMarker(42);
    fs.writeFileSync(
      path.join(base, 'job-ws', 'page.html'),
      '<html><body><p>Notes</p></body></html>'
    );
    mockGenerateDeckInfo.mockClear();
    const jobs = restartJobs();
    let failed!: (reason: string) => void;
    const failureReason = new Promise<string>((resolve) => {
      failed = resolve;
    });
    (jobs.updateJobStatus as Mock).mockImplementation(
      async (_id: string, _owner: string, status: string, reason: string) => {
        if (status === 'failed') failed(reason);
      }
    );
    const readers = restartReaders(false);
    const { res, capturedStatus } = restartResponse(false);

    await new UploadService(
      buildRepository(),
      jobs,
      buildUsersRepo(),
      ...fakeUploadServiceDeps(),
      undefined,
      () => ({ ...readers(), isEnabled: async () => false })
    ).restartClaudeJob(restartRequest(), res);

    expect(capturedStatus()).toBe(202);
    expect(jobs.restartJob).toHaveBeenCalledTimes(1);
    expect(await failureReason).toBe(
      jobFailureReasonFromError(new AiCreditsExhaustedError(), 'job-ws')
    );
    expect(mockGenerateDeckInfo).not.toHaveBeenCalled();
    expect(takeCreditMarker(42)).toBeNull();
    releaseCreditMarker(held);
  });

  it('leaves a paying restart whose plan has credits off the marker', async () => {
    const held = takeCreditMarker(42);
    const { res, capturedStatus } = restartResponse(true);

    await new UploadService(
      buildRepository(),
      restartJobs(),
      buildUsersRepo(),
      ...fakeUploadServiceDeps(),
      undefined,
      restartReaders(false)
    ).restartClaudeJob(restartRequest(), res);

    expect(capturedStatus()).toBe(202);
    releaseCreditMarker(held);
  });
});

describe('UploadService.hasConnectorPlanHold', () => {
  const NOW = new Date('2026-12-11T12:00:00Z');
  const IN_A_WEEK = new Date('2026-12-18T12:00:00Z');
  const AN_HOUR_AGO = new Date('2026-12-11T11:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function serviceWith(heldDeck: InMemoryHeldDeckRepository) {
    return new UploadService(
      buildRepository(),
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps({ heldDeck })
    );
  }

  async function storeHold(
    heldDeck: InMemoryHeldDeckRepository,
    anonId: string,
    expiresAt: Date
  ) {
    await heldDeck.insert({
      storageKey: 'held/source.md',
      anonId,
      filename: 'source.md',
      cardCount: 0,
      cardsHeldBack: 140,
      expiresAt,
      source: 'mcp',
    });
  }

  it('is true while the owner has a plan hold waiting', async () => {
    const heldDeck = new InMemoryHeldDeckRepository();
    await storeHold(heldDeck, 'plan:42', IN_A_WEEK);

    expect(await serviceWith(heldDeck).hasConnectorPlanHold('42')).toBe(true);
  });

  it.each<[string, [string, Date][]]>([
    ['no hold', []],
    ['only an expired hold', [['plan:42', AN_HOUR_AGO]]],
    ['only another owner’s hold', [['plan:43', IN_A_WEEK]]],
    ['only a sign-up hold under the same id', [['42', IN_A_WEEK]]],
  ])('is false with %s', async (_label, holds) => {
    const heldDeck = new InMemoryHeldDeckRepository();
    for (const [anonId, expiresAt] of holds) {
      await storeHold(heldDeck, anonId, expiresAt);
    }

    expect(await serviceWith(heldDeck).hasConnectorPlanHold('42')).toBe(false);
  });
});
