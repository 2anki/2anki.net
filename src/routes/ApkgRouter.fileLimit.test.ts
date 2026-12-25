import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { vi } from 'vitest';

import { ALLOWED_ORIGINS } from '../lib/constants';
import {
  answerWithReceivedParts,
  probeForm,
  startProbeServer,
} from '../test/multipartProbe';

const reached = vi.hoisted(() => [] as string[]);

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 7;
    next();
  },
}));

vi.mock('./middleware/PrintQuotaMiddleware', () => ({
  printQuotaMiddleware:
    () =>
    (
      _req: express.Request,
      _res: express.Response,
      next: express.NextFunction
    ) =>
      next(),
}));

vi.mock('../controllers/ApkgController', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../controllers/ApkgController')>();
  const answer =
    (name: string) => (req: express.Request, res: express.Response) => {
      reached.push(name);
      answerWithReceivedParts(req, res);
    };
  return {
    ...original,
    default: vi.fn().mockImplementation(function () {
      return {
        importToNotion: answer('import'),
        exportPdf: answer('pdf'),
        previewPdf: answer('pdf/preview'),
        exportCsv: answer('csv'),
      };
    }),
  };
});

import ApkgRouter from './ApkgRouter';

describe('ApkgRouter file count limit', () => {
  let uploadDir: string;
  let probe: Awaited<ReturnType<typeof startProbeServer>>;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apkg-file-limit-'));
    vi.stubEnv('UPLOAD_BASE', uploadDir);
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    probe = await startProbeServer(ApkgRouter());
  });

  afterAll(async () => {
    await probe.close();
    vi.unstubAllEnvs();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    reached.length = 0;
  });

  it.each(['import', 'pdf', 'pdf/preview', 'csv'])(
    '%s refuses a second deck with a 400 before the handler runs',
    async (route) => {
      const res = await fetch(`${probe.url}/api/apkg/${route}`, {
        method: 'POST',
        headers: { origin: ALLOWED_ORIGINS[0] },
        body: probeForm({ fileCount: 2, fileName: 'deck.apkg' }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'unknown' });
      expect(reached).toEqual([]);
    }
  );
});
