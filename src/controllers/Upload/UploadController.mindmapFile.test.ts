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

const recordedEvents = vi.hoisted(() => [] as { name: string }[]);

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: (event: { name: string }) => {
      recordedEvents.push(event);
    },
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
  'Export the map again from Brainstorms using the JSON export option, then upload the new file.';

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

type JobEnd = { status: string; reason?: string };

const jobEnds = new Map<string, (end: JobEnd) => void>();
const endedJobs = new Map<string, JobEnd>();

function jobEnded(jobId: string): Promise<JobEnd> {
  const ended = endedJobs.get(jobId);
  if (ended != null) return Promise.resolve(ended);
  return new Promise((resolve) => jobEnds.set(jobId, resolve));
}

function recordingJobs(): JobRepository {
  return {
    create: () => Promise.resolve(),
    findJobById: (jobId: string) => Promise.resolve({ id: jobId }),
    updateJobStatus: (
      jobId: string,
      _owner: string,
      status: string,
      reason?: string
    ) => {
      if (status === 'failed') {
        endedJobs.set(jobId, { status, reason });
        jobEnds.get(jobId)?.({ status, reason });
      }
      return Promise.resolve();
    },
    deleteJob: (jobId: string) => {
      endedJobs.set(jobId, { status: 'stored' });
      jobEnds.get(jobId)?.({ status: 'stored' });
      return Promise.resolve();
    },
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
  app.post(
    '/api/upload/file/as-subscriber',
    (_req, res, next) => {
      res.locals.requestId = 'mindmap-background-request';
      Object.assign(res.locals, { owner: 4344, subscriber: true });
      next();
    },
    (req, res) => {
      const service = new UploadService(
        inMemoryUploads(),
        recordingJobs(),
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
  deckBuilder.crash = null;
  vi.restoreAllMocks();
});

async function postMindmap(
  filename: string,
  content: string,
  { route = '/api/upload/file', aiCards = false } = {}
): Promise<{ status: number; body: unknown }> {
  const form = new FormData();
  if (aiCards) {
    form.append('claude-ai-flashcards', 'true');
  }
  form.append(
    'pakker',
    new Blob([content], { type: 'application/octet-stream' }),
    filename
  );
  const response = await fetch(`${baseUrl}${route}`, {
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

const OPML_EXPORT_AGAIN =
  "Couldn't find an outline in this OPML file. Export the mind map again as OPML and upload the new file.";

describe('a mind map file 2anki cannot read, converted as a background job for a subscriber with AI cards on', () => {
  async function failureReasonOfBackgroundJob(
    filename: string,
    content: string
  ): Promise<JobEnd> {
    const started = await postMindmap(filename, content, {
      route: '/api/upload/file/as-subscriber',
      aiCards: true,
    });
    expect(started.status).toBe(202);
    return jobEnded((started.body as { jobId: string }).jobId);
  }

  it.each([
    [
      'Brainstorms text that is not JSON',
      'Map.brainstorms.json',
      '{not json',
      `Couldn't read this Brainstorms file. ${EXPORT_AGAIN}`,
    ],
    [
      'a Brainstorms top-level list',
      'Map.brainstorms.json',
      '[]',
      `This file isn't a Brainstorms map. ${EXPORT_AGAIN}`,
    ],
    [
      'a Brainstorms file with no nodes',
      'Map.brainstorms.json',
      '{"edges":[]}',
      `This Brainstorms file is missing its nodes. ${EXPORT_AGAIN}`,
    ],
    [
      'a Brainstorms file with no connections',
      'Map.brainstorms.json',
      '{"nodes":[]}',
      `This Brainstorms file is missing its connections. ${EXPORT_AGAIN}`,
    ],
    [
      'a Brainstorms node that is not an object',
      'Map.brainstorms.json',
      '{"nodes":["Root"],"edges":[]}',
      `This Brainstorms file has a node 2anki can't read. ${EXPORT_AGAIN}`,
    ],
    [
      'a Brainstorms connection that is not an object',
      'Map.brainstorms.json',
      '{"nodes":[],"edges":[7]}',
      `This Brainstorms file has a connection 2anki can't read. ${EXPORT_AGAIN}`,
    ],
    [
      'an OPML file with no body',
      'Map.opml',
      '<opml version="2.0"><head></head></opml>',
      OPML_EXPORT_AGAIN,
    ],
    [
      'an OPML file that is not XML',
      'Map.opml',
      '<not valid xml<<',
      OPML_EXPORT_AGAIN,
    ],
  ])(
    'fails the job for %s with the reason that says how to fix it',
    async (_label, filename, content, reason) => {
      const ended = await failureReasonOfBackgroundJob(filename, content);

      expect(ended).toEqual({ status: 'failed', reason });
    }
  );

  it('still stores the deck from a readable OPML file', async () => {
    const ended = await failureReasonOfBackgroundJob(
      'Map.opml',
      '<opml version="2.0"><body><outline text="Root"><outline text="Child"/></outline></body></opml>'
    );

    expect(ended).toEqual({ status: 'stored' });
  });
});

describe('the server error log for a mind map upload', () => {
  const readableOpml =
    '<opml version="2.0"><body><outline text="Root"><outline text="Child"/></outline></body></opml>';
  const unreadable = [
    [
      'a Brainstorms file that is not JSON',
      'Map.brainstorms.json',
      '{not json',
    ],
    [
      'a Brainstorms file with no nodes',
      'Map.brainstorms.json',
      '{"edges":[]}',
    ],
    ['an OPML file with no body', 'Map.opml', '<opml version="2.0"></opml>'],
  ] as const;

  const conversionFailures = () =>
    recordedEvents.filter((event) => event.name === 'conversion_failed');

  beforeEach(() => {
    recordedEvents.length = 0;
  });

  function silencedErrorLog() {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    return vi.spyOn(console, 'error').mockImplementation(() => undefined);
  }

  async function backgroundJobEnd(
    filename: string,
    content: string
  ): Promise<JobEnd> {
    const started = await postMindmap(filename, content, {
      route: '/api/upload/file/as-subscriber',
      aiCards: true,
    });
    expect(started.status).toBe(202);
    return jobEnded((started.body as { jobId: string }).jobId);
  }

  it.each(unreadable)(
    'stays clear of errors for %s on a direct upload',
    async (_label, filename, content) => {
      const errorLog = silencedErrorLog();

      const result = await postMindmap(filename, content);

      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ code: 'unknown' });
      expect(errorLog).not.toHaveBeenCalled();
      expect(conversionFailures()).toEqual([]);
    }
  );

  it.each(unreadable)(
    'stays clear of errors for %s on a background job',
    async (_label, filename, content) => {
      const errorLog = silencedErrorLog();

      const ended = await backgroundJobEnd(filename, content);

      expect(ended.status).toBe('failed');
      expect(ended.reason).not.toContain('mindmap_unreadable');
      expect(errorLog).not.toHaveBeenCalled();
      expect(conversionFailures()).toEqual([]);
    }
  );

  it('still logs an error when the deck builder crashes on a direct upload', async () => {
    const errorLog = silencedErrorLog();
    deckBuilder.crash = new Error('deck builder exploded');

    const result = await postMindmap('Map.opml', readableOpml);

    expect(result.status).not.toBe(200);
    expect(errorLog).toHaveBeenCalled();
    expect(conversionFailures()).toHaveLength(1);
  });

  it('still logs an error when the deck builder crashes on a background job', async () => {
    const errorLog = silencedErrorLog();
    deckBuilder.crash = new Error('deck builder exploded');

    const ended = await backgroundJobEnd('Map.opml', readableOpml);

    expect(ended.status).toBe('failed');
    expect(errorLog).toHaveBeenCalledWith(
      '[UploadService] async job failed',
      expect.objectContaining({
        error: expect.objectContaining({
          name: 'Error',
          message: 'deck builder exploded',
        }),
      })
    );
    expect(conversionFailures()).toHaveLength(1);
  });

  it('names the request on the error line of a crashed background job', async () => {
    const errorLog = silencedErrorLog();
    deckBuilder.crash = new Error('deck builder exploded');

    await backgroundJobEnd('Map.opml', readableOpml);

    expect(errorLog).toHaveBeenCalledWith(
      '[UploadService] async job failed',
      expect.objectContaining({ requestId: 'mindmap-background-request' })
    );
  });

  it('names the request on the user-input line of a background job it cannot read', async () => {
    silencedErrorLog();

    await backgroundJobEnd('Map.opml', '<opml version="2.0"></opml>');

    expect(console.info).toHaveBeenCalledWith(
      '[UploadService] async job user-input state',
      expect.objectContaining({ requestId: 'mindmap-background-request' })
    );
  });
});
