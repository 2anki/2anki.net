import { vi, type Mock, type MockedClass } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';

// Stands in for the conversion worker pool and the Python deck builder, which CI skips; an empty result is what sends a page to the AI preview.
vi.mock('../usecases/uploads/GeneratePackagesUseCase', () => ({
  __esModule: true,
  default: vi.fn(),
}));

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/claude/aiPreview', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/claude/aiPreview')>();
  return {
    ...actual,
    generateAiPreview: vi.fn().mockResolvedValue([{ front: 'q', back: 'a' }]),
  };
});

vi.mock('../lib/htmlRead/readHtmlOffThread', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/htmlRead/readHtmlOffThread')>();
  return { ...actual, readHtmlOffThread: vi.fn(actual.readHtmlOffThread) };
});

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: () => Promise.resolve(false),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      delete: vi.fn().mockResolvedValue(true),
      uploadFile: vi.fn().mockResolvedValue(undefined),
      uniqify: vi.fn().mockReturnValue('preview.apkg'),
    };
  }),
}));

import UploadService from './UploadService';
import GeneratePackagesUseCase from '../usecases/uploads/GeneratePackagesUseCase';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import * as htmlRead from '../lib/htmlRead/readHtmlOffThread';
import { hashIp, ipRateLimitBucket } from '../lib/rateLimit/ipHelpers';

const readSpy = htmlRead.readHtmlOffThread as Mock;
const MockGeneratePackagesUseCase = GeneratePackagesUseCase as MockedClass<
  typeof GeneratePackagesUseCase
>;

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
let workspaceBase: string;

beforeAll(() => {
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-owner-'));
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

function anonymousAiHtmlUpload(ip: string): express.Request {
  const page = Buffer.from(
    '<html><body><p>The nephron filters blood.</p></body></html>'
  );
  return {
    ip,
    headers: {},
    cookies: { anon_id: 'visitor-preview' },
    files: [
      {
        originalname: 'notes.html',
        mimetype: 'text/html',
        size: page.length,
        buffer: page,
      },
    ],
    body: { 'claude-ai-flashcards': 'true' },
    path: '/api/upload/file',
  } as unknown as express.Request;
}

function recordingResponse() {
  const sent: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    locals: {},
    headersSent: false,
    set: () => res,
    cookie: () => res,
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

describe('UploadService.handleUpload, the AI preview for a signed-out visitor', () => {
  it('reads the page text under the hashed address of the visitor', async () => {
    readSpy.mockClear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
    const service = new UploadService(
      { update: vi.fn().mockResolvedValue([]) } as unknown as IUploadRepository,
      {} as JobRepository,
      {
        getCardOptions: () => Promise.resolve(null),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const { res, sent } = recordingResponse();

    await service.handleUpload(anonymousAiHtmlUpload('203.0.113.7'), res);

    expect(sent.body).toMatchObject({ kind: 'ai_preview' });
    expect(readSpy).toHaveBeenCalledWith(
      'previewText',
      expect.anything(),
      `ip:${hashIp(ipRateLimitBucket('203.0.113.7'))}`
    );
    vi.restoreAllMocks();
  });
});
