import { onTestFinished, vi, type Mock, type MockedClass } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';

vi.mock('../usecases/uploads/GeneratePackagesUseCase', () => ({
  __esModule: true,
  default: vi.fn(),
}));

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/htmlRead/readHtmlOffThread', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/htmlRead/readHtmlOffThread')>();
  return { ...actual, readHtmlOffThread: vi.fn(actual.readHtmlOffThread) };
});

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: () => Promise.resolve(false),
}));

const mockStorageUploadFile = vi.fn().mockResolvedValue(undefined);
vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      delete: vi.fn().mockResolvedValue(true),
      uploadFile: mockStorageUploadFile,
      uniqify: vi.fn().mockReturnValue('census-reach.apkg'),
    };
  }),
}));

import UploadService from './UploadService';
import GeneratePackagesUseCase from '../usecases/uploads/GeneratePackagesUseCase';
import { track } from './events/track';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { wordDocumentWithText } from '../test/fakes/chatWordDocuments';
import {
  conversionChildInProcess,
  gate,
} from '../test/fakes/conversionChildInProcess';
import { convertDocxToHTMLWithoutImages } from '../infrastracture/adapters/fileConversion/convertDocxToHTML';
import { AI_CREDITS_EXHAUSTED_WARNING_CODE } from '../lib/claude/aiCredits/uploadWarning';
import { READING_MAX_BYTES } from '../usecases/uploads/readEmptyUpload';
import {
  DOCX_MIME,
  extractAttachmentText,
} from '../usecases/chat/extractAttachmentText';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type Workspace from '../lib/parser/WorkSpace';
import * as htmlRead from '../lib/htmlRead/readHtmlOffThread';
import { hashIp, ipRateLimitBucket } from '../lib/rateLimit/ipHelpers';

const readSpy = htmlRead.readHtmlOffThread as Mock;

const trackMock = track as Mock;
const MockGeneratePackagesUseCase = GeneratePackagesUseCase as MockedClass<
  typeof GeneratePackagesUseCase
>;

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
let workspaceBase: string;

beforeAll(() => {
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'census-reach-'));
  process.env.WORKSPACE_BASE = workspaceBase;
});

afterAll(() => {
  if (originalWorkspaceBase == null) {
    delete process.env.WORKSPACE_BASE;
  } else {
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
  }
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

interface PackagesResult {
  packages: unknown[];
  warnings?: string[];
}

function conversionsAnswer(
  ...answers: ((ws: Workspace) => PackagesResult)[]
): void {
  let call = 0;
  MockGeneratePackagesUseCase.mockImplementation(function () {
    return {
      execute: vi.fn(
        async (
          _paying: boolean,
          _files: unknown,
          _settings: unknown,
          ws: Workspace
        ) => {
          const answer = answers[Math.min(call, answers.length - 1)];
          call += 1;
          return answer(ws);
        }
      ),
    } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
  });
}

const noCards = (): PackagesResult => ({ packages: [] });

function wordUpload(docx: Buffer): express.Request {
  return {
    files: [
      {
        originalname: 'notes.docx',
        mimetype: DOCX_MIME,
        size: docx.length,
        buffer: docx,
      },
    ],
    body: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
}

function recordingResponse(locals: Record<string, unknown> = {}) {
  const sent: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    locals,
    headersSent: false,
    set: () => res,
    status: (code: number) => {
      sent.status = code;
      return res;
    },
    json: (body: unknown) => {
      sent.body = body;
      return res;
    },
  };
  return { res: res as unknown as express.Response, sent };
}

function jobRepositoryReporting(
  onStatus: (status: string) => void,
  onDeleted: () => void = () => {}
): JobRepository {
  return {
    create: vi.fn().mockResolvedValue(undefined),
    updateJobStatus: vi.fn(
      async (_id: string, _owner: unknown, status: string) => {
        onStatus(status);
      }
    ),
    findJobById: vi.fn().mockResolvedValue({ id: 7 }),
    deleteJob: vi.fn(async () => {
      onDeleted();
    }),
    deleteRunningJob: vi.fn().mockResolvedValue(1),
  } as unknown as JobRepository;
}

function uploadService(
  jobRepository: JobRepository = {} as JobRepository
): UploadService {
  return new UploadService(
    {
      update: vi.fn().mockResolvedValue([]),
      deleteUpload: vi.fn().mockResolvedValue(1),
    } as unknown as IUploadRepository,
    jobRepository,
    {
      getCardOptions: () => Promise.resolve(null),
      getCardUsage: vi
        .fn()
        .mockResolvedValue({ cards_used: 0, month_started_at: new Date() }),
      incrementCardUsage: vi.fn().mockResolvedValue(1),
    } as unknown as UsersRepository,
    ...fakeUploadServiceDeps()
  );
}

function recordedCensusLines(): () => string[] {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  onTestFinished(() => info.mockRestore());
  return () =>
    info.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('  census='));
}

function incompressibleWordDocument(overBytes: number): Buffer {
  return wordDocumentWithText(crypto.randomBytes(overBytes).toString('base64'));
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe('UploadService.handleUpload, a sync Word upload with no cards that skips the reading', () => {
  beforeEach(() => {
    trackMock.mockClear();
  });

  it('logs no census line for the Word file when the AI credits ran out', async () => {
    const { childTasks } = conversionChildInProcess();
    const censusLines = recordedCensusLines();
    conversionsAnswer(() => ({
      packages: [],
      warnings: [AI_CREDITS_EXHAUSTED_WARNING_CODE],
    }));
    const { res, sent } = recordingResponse({ owner: 42 });

    await uploadService().handleUpload(
      wordUpload(wordDocumentWithText('The nephron filters blood.')),
      res
    );
    await settled();

    expect(sent.status).toBe(402);
    expect(trackMock).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'ai_credits_exhausted' }),
      })
    );
    expect(censusLines()).toEqual([]);
    expect(childTasks).not.toHaveBeenCalled();
  });

  it('logs no census line for a Word file over the reading budget', async () => {
    const { childTasks } = conversionChildInProcess();
    const censusLines = recordedCensusLines();
    conversionsAnswer(noCards);
    const docx = incompressibleWordDocument(READING_MAX_BYTES);
    expect(docx.length).toBeGreaterThan(READING_MAX_BYTES);
    const { res, sent } = recordingResponse({ owner: 42 });

    await uploadService().handleUpload(wordUpload(docx), res);
    await settled();

    expect(sent).toMatchObject({
      status: 400,
      body: { code: 'empty_export', reading: null },
    });
    expect(censusLines()).toEqual([]);
    expect(childTasks).not.toHaveBeenCalled();
  });

  it('logs no census line for the Word file of a paying upload whose Claude fallback makes cards', async () => {
    const { childTasks } = conversionChildInProcess();
    const censusLines = recordedCensusLines();
    conversionsAnswer(noCards, (ws) => {
      const apkgPath = path.join(ws.location, 'notes.apkg');
      fs.writeFileSync(apkgPath, Buffer.from('apkg'));
      return { packages: [{ name: 'notes', cardCount: 3, apkgPath }] };
    });
    let jobEnded!: () => void;
    const ended = new Promise<void>((resolve) => {
      jobEnded = resolve;
    });
    const jobRepository = jobRepositoryReporting((status) => {
      if (status === 'failed') jobEnded();
    }, jobEnded);
    const { res, sent } = recordingResponse({ owner: 42, subscriber: true });

    await uploadService(jobRepository).handleUpload(
      wordUpload(wordDocumentWithText('The nephron filters blood.')),
      res
    );
    await ended;
    await settled();

    expect(sent.status).toBe(202);
    expect(trackMock).toHaveBeenCalledWith(
      'ai_fallback_triggered',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'empty_deck' }),
      })
    );
    expect(mockStorageUploadFile).toHaveBeenCalledTimes(1);
    expect(jobRepository.updateJobStatus).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'failed',
      expect.anything()
    );
    expect(censusLines()).toEqual([]);
    expect(childTasks).not.toHaveBeenCalled();
  });
});

describe('UploadService.handleUpload, an empty Word upload while a chat Word attachment holds the child', () => {
  it('answers at once with reading null and turns the census away as lane_busy', async () => {
    const chatAttachmentRunning = gate();
    const { childTasks } = conversionChildInProcess(async (data) => {
      await chatAttachmentRunning.opened;
      return convertDocxToHTMLWithoutImages(data);
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    onTestFinished(() => info.mockRestore());
    const chatDone = extractAttachmentText(
      [
        {
          mimeType: DOCX_MIME,
          data: wordDocumentWithText('A chat attachment.'),
          fileName: 'chat.docx',
        },
      ],
      7
    );
    await vi.waitFor(() => expect(childTasks).toHaveBeenCalledTimes(1));
    conversionsAnswer(noCards);
    const { res, sent } = recordingResponse({ owner: 42 });

    await uploadService().handleUpload(
      wordUpload(wordDocumentWithText('The nephron filters blood.')),
      res
    );

    expect(sent).toMatchObject({
      status: 400,
      body: { code: 'empty_export', reading: null },
    });
    expect(info).toHaveBeenCalledWith('[census] skipped a Word document', {
      reason: 'lane_busy',
    });
    expect(childTasks).toHaveBeenCalledTimes(1);
    chatAttachmentRunning.open();
    await expect(chatDone).resolves.toEqual([
      { fileName: 'chat.docx', text: 'A chat attachment.' },
    ]);
  });
});

describe('UploadService.handleUpload, an HTML upload with no cards', () => {
  function htmlUpload(ip: string): express.Request {
    const page = Buffer.from(
      '<html><body><p>The nephron filters blood.</p></body></html>'
    );
    return {
      ip,
      headers: {},
      files: [
        {
          originalname: 'notes.html',
          mimetype: 'text/html',
          size: page.length,
          buffer: page,
        },
      ],
      body: {},
      path: '/api/upload/file',
    } as unknown as express.Request;
  }

  it.each([
    ['a signed-in uploader by user id', { owner: 42 }, 'user:42'],
    [
      'a signed-out uploader by hashed address',
      {},
      `ip:${hashIp(ipRateLimitBucket('203.0.113.7'))}`,
    ],
  ])('reads the census of %s', async (_label, locals, key) => {
    readSpy.mockClear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    conversionsAnswer(noCards);
    const { res } = recordingResponse(locals);

    await uploadService().handleUpload(htmlUpload('203.0.113.7'), res);
    await settled();

    const owners = readSpy.mock.calls
      .filter(([task]) => task === 'census')
      .map(([, , owner]) => owner);
    expect(owners.length).toBeGreaterThan(0);
    expect(new Set(owners)).toEqual(new Set([key]));
  });
});
