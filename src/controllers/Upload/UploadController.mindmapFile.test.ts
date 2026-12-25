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

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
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

const EXPORT_AGAIN =
  'Export the map again from Brainstorms and upload the new file.';

let server: http.Server;
let baseUrl: string;
let uploadBase: string;
let workspaceBase: string;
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
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-mindmap-'));
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-mindmap-'));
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
      res.locals.requestId = 'mindmap-request';
      Object.assign(res.locals, { owner: 4343, patreon: false });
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
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
});

async function postMindmap(
  filename: string,
  content: string
): Promise<{ status: number; body: unknown }> {
  const form = new FormData();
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
  const contentType = response.headers.get('content-type') ?? '';
  const body = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  return { status: response.status, body };
}

describe('a Brainstorms file 2anki cannot read, uploaded to /api/upload/file', () => {
  it.each([
    [
      'text that is not JSON',
      '{not json',
      `Couldn't read this Brainstorms file. ${EXPORT_AGAIN}`,
    ],
    [
      'a top-level list',
      '[]',
      `This file isn't a Brainstorms map. ${EXPORT_AGAIN}`,
    ],
    [
      'a bare string',
      '"Root"',
      `This file isn't a Brainstorms map. ${EXPORT_AGAIN}`,
    ],
    [
      'no nodes',
      '{"edges":[]}',
      `This Brainstorms file is missing its nodes. ${EXPORT_AGAIN}`,
    ],
    [
      'no connections',
      '{"nodes":[]}',
      `This Brainstorms file is missing its connections. ${EXPORT_AGAIN}`,
    ],
    [
      'a node that is not an object',
      '{"nodes":["Root"],"edges":[]}',
      `This Brainstorms file has a node 2anki can't read. ${EXPORT_AGAIN}`,
    ],
    [
      'a connection that is not an object',
      '{"nodes":[],"edges":[7]}',
      `This Brainstorms file has a connection 2anki can't read. ${EXPORT_AGAIN}`,
    ],
  ])(
    'answers %s with a 400 that says how to fix it',
    async (_label, content, message) => {
      const result = await postMindmap('Map.brainstorms.json', content);

      expect(result).toEqual({
        status: 400,
        body: { code: 'unknown', message },
      });
    }
  );

  it('still builds the deck from a readable Brainstorms file', async () => {
    const result = await postMindmap(
      'Map.brainstorms.json',
      '{"nodes":[{"id":"1","label":"Root"},{"id":"2","label":"Child"}],"edges":[{"source":"1","target":"2"}]}'
    );

    expect(result).toEqual({ status: 200, body: 'mindmap-apkg' });
  });
});

describe('an OPML file with no outline, uploaded to /api/upload/file', () => {
  it.each([
    ['no body', '<opml version="2.0"><head></head></opml>'],
    ['text that is not XML', '<not valid xml<<'],
  ])(
    'answers %s with a 400 that says how to fix it',
    async (_label, content) => {
      const result = await postMindmap('Map.opml', content);

      expect(result).toEqual({
        status: 400,
        body: {
          code: 'unknown',
          message:
            "Couldn't find an outline in this OPML file. Export the mind map again as OPML and upload the new file.",
        },
      });
    }
  );

  it('still builds the deck from a readable OPML file', async () => {
    const result = await postMindmap(
      'Map.opml',
      '<opml version="2.0"><body><outline text="Root"><outline text="Child"/></outline></body></opml>'
    );

    expect(result).toEqual({ status: 200, body: 'mindmap-apkg' });
  });
});
