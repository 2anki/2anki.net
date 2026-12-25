import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { vi } from 'vitest';

import { ALLOWED_ORIGINS } from '../lib/constants';
import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';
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

const ROUTES = ['import', 'pdf', 'pdf/preview', 'csv'];

describe('ApkgRouter upload part limits', () => {
  let uploadDir: string;
  let probe: Awaited<ReturnType<typeof startProbeServer>>;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apkg-part-limits-'));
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

  const post = (route: string, form: FormData) =>
    fetch(`${probe.url}/api/apkg/${route}`, {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGINS[0] },
      body: form,
    });

  it.each(ROUTES)(
    '%s takes one deck and every allowed field',
    async (route) => {
      const res = await post(
        route,
        probeForm({
          fileCount: 1,
          fileName: 'deck.apkg',
          fieldCount: MAX_FORM_FIELDS,
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ files: 1, fields: MAX_FORM_FIELDS });
    }
  );

  it.each(ROUTES)(
    '%s refuses one form field past the cap before the handler runs',
    async (route) => {
      const res = await post(
        route,
        probeForm({
          fileCount: 1,
          fileName: 'deck.apkg',
          fieldCount: MAX_FORM_FIELDS + 1,
        })
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'unknown' });
      expect(reached).toEqual([]);
    }
  );
});
