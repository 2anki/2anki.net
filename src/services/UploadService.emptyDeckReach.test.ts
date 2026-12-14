import { vi, type Mock, type MockedClass } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import { strToU8, zipSync } from 'fflate';

vi.mock('../usecases/uploads/GeneratePackagesUseCase', () => ({
  __esModule: true,
  default: vi.fn(),
}));

vi.mock('./events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: () => Promise.resolve(false),
}));

import UploadService from './UploadService';
import GeneratePackagesUseCase from '../usecases/uploads/GeneratePackagesUseCase';
import { track } from './events/track';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import type { IUploadRepository } from '../data_layer/UploadRespository';
import type JobRepository from '../data_layer/JobRepository';
import type UsersRepository from '../data_layer/UsersRepository';

const trackMock = track as Mock;
const MockGeneratePackagesUseCase = GeneratePackagesUseCase as MockedClass<
  typeof GeneratePackagesUseCase
>;

const originalWorkspaceBase = process.env.WORKSPACE_BASE;
let workspaceBase: string;

beforeAll(() => {
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-deck-reach-'));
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

function zipUploadRequest(zip: Buffer): express.Request {
  return {
    files: [
      {
        originalname: 'photos.zip',
        mimetype: 'application/zip',
        size: zip.length,
        buffer: zip,
      },
    ],
    body: {},
    path: '/api/upload/file',
  } as unknown as express.Request;
}

function recordingResponse() {
  const sent: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    locals: {},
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

describe('UploadService.handleUpload, a zip that ends with zero cards', () => {
  beforeEach(() => {
    trackMock.mockClear();
    MockGeneratePackagesUseCase.mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({ packages: [] }),
      } as unknown as InstanceType<typeof GeneratePackagesUseCase>;
    });
  });

  it('records image_only_no_text_shown and no conversion_failed for a zip of nothing but images', async () => {
    const zip = Buffer.from(
      zipSync({ 'a.png': strToU8('png'), 'b.jpg': strToU8('jpg') })
    );
    const service = new UploadService(
      {} as IUploadRepository,
      {} as JobRepository,
      {
        getCardOptions: () => Promise.resolve(null),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const { res, sent } = recordingResponse();

    await service.handleUpload(zipUploadRequest(zip), res);

    expect(sent).toMatchObject({
      status: 400,
      body: { code: 'image_only_no_text' },
    });
    const recorded = trackMock.mock.calls.map(([name]) => name);
    expect(recorded).toContain('image_only_no_text_shown');
    expect(recorded).not.toContain('conversion_failed');
  });
});
