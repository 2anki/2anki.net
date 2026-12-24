import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import { strToU8, zipSync } from 'fflate';

const claudeInputs = vi.hoisted(() => [] as string[]);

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

vi.mock('../infrastracture/adapters/fileConversion/ConvertPPTToPDF', () => ({
  convertPPTToPDF: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 slides')),
}));

vi.mock(
  '../infrastracture/adapters/fileConversion/convertPDFToImages',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../infrastracture/adapters/fileConversion/convertPDFToImages')
      >();
    return {
      ...actual,
      renderPdfPageImages: vi.fn(async () => ({
        imagePaths: [],
        title: 'lecture.pdf',
      })),
    };
  }
);

vi.mock('../lib/pdf/getPageCount', async (importActual) => {
  const actual = await importActual<typeof import('../lib/pdf/getPageCount')>();
  return { ...actual, getPageCount: vi.fn(actual.getPageCount) };
});

vi.mock('../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      const apkgPath = path.join(this.currentDirectory, 'lecture.apkg');
      fs.writeFileSync(apkgPath, 'apkg');
      return apkgPath;
    }
  },
}));

vi.mock('../lib/claude/ClaudeService', async (importActual) => {
  const actual =
    await importActual<typeof import('../lib/claude/ClaudeService')>();
  return {
    ...actual,
    generateDeckInfo: vi.fn(async (html: string) => {
      claudeInputs.push(html);
      return [];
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

vi.mock('./events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import knex, { type Knex } from 'knex';
import UploadService from './UploadService';
import JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type Uploads from '../data_layer/public/Uploads';
import type { IFeatureFlagsRepository } from '../data_layer/FeatureFlagsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import { ASYNC_PDF_MIN_BYTES } from '../lib/upload/asyncSlowUploads';
import { getAiBudgetStatus } from '../lib/claude/aiSpendGuard';
import { getPageCount } from '../lib/pdf/getPageCount';

const NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function textShape(placeholder: string, text: string): string {
  return `<p:sp><p:nvSpPr><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

function slide(shapes: string[]): Uint8Array {
  return strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NAMESPACES}><p:cSld><p:spTree>${shapes.join('')}</p:spTree></p:cSld></p:sld>`
  );
}

const notesOnlyLecture = Buffer.from(
  zipSync({
    'ppt/slides/slide1.xml': slide([]),
    'ppt/notesSlides/notesSlide1.xml': slide([
      textShape('<p:ph type="body" idx="1"/>', 'Exocytosis needs calcium'),
    ]),
  })
);

function blankPagePdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const PPTX_MIMETYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const OWNER = 42;
const SUBSCRIBER_LOCALS = { owner: OWNER, subscriber: true };
const OVER_AI_FALLBACK_LIMIT = 50 * 1024 * 1024 + 1;

const ENV: Record<string, string | undefined> = {
  SKIP_CREATE_DECK: undefined,
  SPACES_ENDPOINT: 'https://background-storage.invalid',
  SPACES_DEFAULT_BUCKET_NAME: 'background-bucket',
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

function noFlagsSet(): IFeatureFlagsRepository {
  return {
    getAll: () => Promise.resolve([]),
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(null),
  };
}

function recordingUploads(): IUploadRepository & {
  update: ReturnType<typeof vi.fn>;
} {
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

function responseWith(locals: Record<string, unknown>) {
  const res = {
    locals: { ...locals, requestId: 'ai-fallback-limits' },
    headersSent: false,
    status: vi.fn(() => res),
    json: vi.fn(() => res),
    set: vi.fn(() => res),
    send: vi.fn(() => res),
  };
  return res as unknown as express.Response;
}

type SentFile = {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
};

describe('a paying signed-in account whose background upload makes no cards', () => {
  const originalWorkspaceBase = process.env.WORKSPACE_BASE;
  let workspaceBase: string;
  let db: Knex;

  beforeAll(() => applyEnv(ENV));

  afterAll(() => applyEnv(originalEnv));

  beforeEach(async () => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-fallback-'));
    process.env.WORKSPACE_BASE = workspaceBase;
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
      t.text('conversion_report');
      t.unique(['object_id', 'owner']);
    });
  });

  afterEach(async () => {
    __resetFeatureFlagModuleForTests();
    vi.mocked(getAiBudgetStatus).mockResolvedValue({
      exhausted: false,
      balance: null,
    });
    claudeInputs.length = 0;
    process.env.WORKSPACE_BASE = originalWorkspaceBase;
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    await db.destroy();
  });

  function serviceOnJobsTable(latestAiToggle: string | null = null) {
    __setFeatureFlagDependencies({ repository: noFlagsSet() });
    const uploads = recordingUploads();
    const jobs = new JobRepository(db);
    const created: { id: string; type: string | undefined }[] = [];
    const createJob = jobs.create.bind(jobs);
    vi.spyOn(jobs, 'create').mockImplementation(
      async (id, owner, title, type) => {
        created.push({ id, type });
        return createJob(id, owner, title, type);
      }
    );
    const deleteRunningJob = vi.spyOn(jobs, 'deleteRunningJob');
    let settle!: (outcome: string) => void;
    const settled = new Promise<string>((resolve) => {
      settle = resolve;
    });
    uploads.update.mockImplementation(async () => {
      settle('stored in My Decks');
      return [] as Uploads[];
    });
    const recordStatus = jobs.updateJobStatus.bind(jobs);
    vi.spyOn(jobs, 'updateJobStatus').mockImplementation(
      async (id, owner, status, reason, ...rest) => {
        const row = await recordStatus(id, owner, status, reason, ...rest);
        if (status === 'failed') {
          const failedJob = created.find((job) => job.id === id);
          settle(`${failedJob?.type} failed`);
        }
        return row;
      }
    );
    const service = new UploadService(
      uploads,
      jobs,
      {
        getCardOptions: vi.fn().mockResolvedValue(null),
        latestAiToggleEventName: vi.fn().mockResolvedValue(latestAiToggle),
        getCardUsage: vi.fn().mockResolvedValue({
          cards_used: 0,
          month_started_at: new Date('2026-10-01T00:00:00Z'),
        }),
        incrementCardUsage: vi.fn().mockResolvedValue(1),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    return { service, settled, created, deleteRunningJob };
  }

  async function send(
    service: UploadService,
    file: SentFile,
    body: Record<string, string> = { source: 'app' }
  ) {
    const req = {
      files: [file],
      body,
      headers: {},
      cookies: {},
      path: '/api/upload/file',
    } as unknown as express.Request;
    await service.handleUpload(req, responseWith(SUBSCRIBER_LOCALS));
  }

  it('starts no AI retry for a notes-only PowerPoint over the 50 MB AI limit', async () => {
    const { service, settled, created } = serviceOnJobsTable();

    await send(service, {
      originalname: 'lecture.pptx',
      mimetype: PPTX_MIMETYPE,
      buffer: notesOnlyLecture,
      size: OVER_AI_FALLBACK_LIMIT,
    });
    const outcome = await settled;

    expect(outcome).toBe('upload failed');
    expect(created.map((job) => job.type)).toEqual(['upload']);
    expect(claudeInputs).toEqual([]);
  }, 20_000);

  it('stops the AI retry on the budget check when the plan allowance is spent', async () => {
    vi.mocked(getAiBudgetStatus).mockResolvedValue({
      exhausted: true,
      balance: null,
    });
    const { service, settled, created } = serviceOnJobsTable();

    await send(service, {
      originalname: 'lecture.pptx',
      mimetype: PPTX_MIMETYPE,
      buffer: notesOnlyLecture,
      size: notesOnlyLecture.length,
    });
    const outcome = await settled;

    expect(created.map((job) => job.type)).toEqual(['upload', 'claude']);
    expect(outcome).toBe('claude failed');
    expect(claudeInputs).toEqual([]);
  }, 20_000);

  it.each(['pairs', 'single'])(
    'retries a large PDF already answered as %s with AI and removes the first job',
    async (pdfFallback) => {
      const { service, settled, created, deleteRunningJob } =
        serviceOnJobsTable('upload_ai_turned_off');
      vi.mocked(getPageCount).mockResolvedValueOnce(0);

      await send(
        service,
        {
          originalname: 'textbook.pdf',
          mimetype: 'application/pdf',
          buffer: blankPagePdf(),
          size: ASYNC_PDF_MIN_BYTES,
        },
        { 'pdf-fallback': pdfFallback }
      );
      await settled;

      expect(created.map((job) => job.type)).toEqual(['upload', 'claude']);
      expect(deleteRunningJob).toHaveBeenCalledWith(
        created[0].id,
        String(OWNER)
      );
      expect(
        await db('jobs').where({ object_id: created[0].id }).select('id')
      ).toEqual([]);
    },
    20_000
  );
});
