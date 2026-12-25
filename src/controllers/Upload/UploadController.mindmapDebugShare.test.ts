import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

vi.mock('@aws-sdk/client-s3', async (importActual) => {
  const actual = await importActual<typeof import('@aws-sdk/client-s3')>();
  class SilentS3Client {
    async send() {
      return {};
    }
  }
  return { ...actual, S3Client: SilentS3Client };
});

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

const deckBuilder = vi.hoisted(() => ({ crash: null as Error | null }));

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      if (deckBuilder.crash != null) {
        throw deckBuilder.crash;
      }
      const apkgPath = path.join(this.currentDirectory, 'mindmap.apkg');
      fs.writeFileSync(apkgPath, 'mindmap-apkg');
      return apkgPath;
    }
  },
}));

vi.mock('../../lib/conversionPool', async (importActual) => {
  const actual =
    await importActual<typeof import('../../lib/conversionPool')>();
  const worker = await import('../../usecases/uploads/worker');
  return {
    ...actual,
    runUploadGeneration: worker.runUploadGenerationInWorker,
  };
});

vi.mock('../../lib/claude/aiSpendGuard', async (importActual) => {
  const actual =
    await importActual<typeof import('../../lib/claude/aiSpendGuard')>();
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import UploadController from './UploadController';
import UploadService from '../../services/UploadService';
import type NotionService from '../../services/NotionService';
import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUploadRepository } from '../../data_layer/UploadRespository';
import type Uploads from '../../data_layer/public/Uploads';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';

let server: http.Server;
let baseUrl: string;
let uploadBase: string;
let workspaceBase: string;
let debugTmp: string;
const originalEnv = {
  UPLOAD_BASE: process.env.UPLOAD_BASE,
  SPACES_ENDPOINT: process.env.SPACES_ENDPOINT,
  SPACES_DEFAULT_BUCKET_NAME: process.env.SPACES_DEFAULT_BUCKET_NAME,
  SKIP_CREATE_DECK: process.env.SKIP_CREATE_DECK,
  WORKSPACE_BASE: process.env.WORKSPACE_BASE,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function inMemoryUsers(): UsersRepository {
  return {
    getCardUsage: () =>
      Promise.resolve({
        cards_used: 0,
        month_started_at: new Date('2026-12-01T00:00:00Z'),
      }),
    incrementCardUsage: () => Promise.resolve(1),
    addCardUsageWithinLimit: () => Promise.resolve(true),
    getCardOptions: () => Promise.resolve(null),
  } as unknown as UsersRepository;
}

function inMemoryUploads(): IUploadRepository {
  const unsupported = () => Promise.reject(new Error('not used by upload'));
  return {
    deleteUpload: () => Promise.resolve(1),
    getUploadsByOwner: () => Promise.resolve([] as Uploads[]),
    findByIdAndOwner: () => Promise.resolve(null),
    findConnectorDeckByObjectId: () => Promise.resolve(null),
    findByKey: () => Promise.resolve(null),
    findAllByObjectIdAndOwner: () => Promise.resolve([] as Uploads[]),
    update: () => Promise.resolve([] as Uploads[]),
    getLastUploadForUser: () => Promise.resolve(null),
    getLastReconvertibleUpload: () => Promise.resolve(null),
    findByOwnerAndDedupeKey: () => Promise.resolve(null),
    insertNativeDeck: unsupported,
    insertNotionDeck: unsupported,
    insertConvertedDeck: unsupported,
  };
}

function inMemoryJobs(): JobRepository {
  return {
    create: () => Promise.resolve(),
    updateJobStatus: () => Promise.resolve(),
    deleteJob: () => Promise.resolve(),
  } as unknown as JobRepository;
}

beforeAll(async () => {
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-mindmap-share-'));
  workspaceBase = fs.mkdtempSync(
    path.join(os.tmpdir(), 'workspace-mindmap-share-')
  );
  process.env.UPLOAD_BASE = uploadBase;
  process.env.WORKSPACE_BASE = workspaceBase;
  process.env.SPACES_ENDPOINT = 'https://mindmap-storage.invalid';
  process.env.SPACES_DEFAULT_BUCKET_NAME = 'mindmap-bucket';
  delete process.env.SKIP_CREATE_DECK;
  const app = express();
  app.use(cookieParser());
  app.post(
    '/api/upload/file',
    (_req, res, next) => {
      res.locals.requestId = 'mindmap-share-request';
      Object.assign(res.locals, { owner: 4345, patreon: false });
      next();
    },
    (req, res) => {
      const service = new UploadService(
        inMemoryUploads(),
        inMemoryJobs(),
        inMemoryUsers(),
        ...fakeUploadServiceDeps()
      );
      new UploadController(service, {} as unknown as NotionService).file(
        req,
        res
      );
    }
  );
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(uploadBase, { recursive: true, force: true });
  fs.rmSync(workspaceBase, { recursive: true, force: true });
  restoreEnv();
});

beforeEach(() => {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
  sendMail.mockClear();
  debugTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mindmap-debug-share-'));
  vi.stubEnv('TMPDIR', debugTmp);
  vi.stubEnv('NODE_ENV', 'production');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
  deckBuilder.crash = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(debugTmp, { recursive: true, force: true });
});

async function postSharedMindmap(
  filename: string,
  content: string
): Promise<number> {
  const form = new FormData();
  form.append('share-files-for-debugging', 'true');
  form.append(
    'pakker',
    new Blob([content], { type: 'application/octet-stream' }),
    filename
  );
  const response = await fetch(`${baseUrl}/api/upload/file`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
  });
  await response.arrayBuffer();
  return response.status;
}

const savedDebugFolders = () => {
  const debugDir = path.join(debugTmp, 'debug');
  return fs.existsSync(debugDir) ? fs.readdirSync(debugDir) : [];
};

describe('a mind map upload from a user who shares files for debugging', () => {
  it.each([
    [
      'a Brainstorms file that is not JSON',
      'Map.brainstorms.json',
      '{not json',
    ],
    ['an OPML file with no body', 'Map.opml', '<opml version="2.0"></opml>'],
  ])(
    'keeps no file and sends no error email for %s',
    async (_label, filename, content) => {
      const status = await postSharedMindmap(filename, content);

      expect(status).toBe(400);
      expect(savedDebugFolders()).toEqual([]);
      expect(sendMail).not.toHaveBeenCalled();
    }
  );

  it('still keeps the file and emails the error when the deck builder crashes', async () => {
    deckBuilder.crash = new Error('deck builder crashed');

    const status = await postSharedMindmap(
      'Map.opml',
      '<opml version="2.0"><body><outline text="Root"><outline text="Child"/></outline></body></opml>'
    );

    expect(status).not.toBe(200);
    expect(savedDebugFolders()).toHaveLength(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
