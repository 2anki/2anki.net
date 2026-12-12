import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const signedIn = vi.hoisted(() => ({ owner: null as number | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../data_layer/TemplatesRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { create: vi.fn(), findByOwner: vi.fn(), delete: vi.fn() };
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const attachOwner = (res: express.Response) => {
    if (signedIn.owner != null) {
      res.locals.owner = signedIn.owner;
    }
  };
  return {
    __esModule: true,
    default: (
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      attachOwner(res);
      if (res.locals.owner == null) {
        res.status(401).json({ message: 'Authentication required' });
        return;
      }
      next();
    },
    OptionalAuthentication: (
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      attachOwner(res);
      next();
    },
  };
});

vi.mock('../lib/templates/exportNoteTypeToApkg', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../lib/templates/exportNoteTypeToApkg')
    >();
  return {
    ...actual,
    exportNoteTypeToApkg: vi.fn(actual.exportNoteTypeToApkg),
  };
});

import TemplatesRouter from './TemplatesRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { sendErrorResponse } from './middleware/ErrorHandler';
import { exportNoteTypeToApkg } from '../lib/templates/exportNoteTypeToApkg';
import { listEditorStarters } from '../services/starters';

describe('POST /api/templates/export with examples nested inside lists', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(TemplatesRouter());
    app.use(
      (
        err: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => sendErrorResponse(res, err)
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    signedIn.owner = null;
    vi.mocked(exportNoteTypeToApkg).mockClear();
  });

  it.each([
    ['a list holding an object', [{}]],
    ['a list holding a list', [['a']]],
    ['a list holding a list of objects', [[{}]]],
    ['a list mixing text and an object', ['a', {}]],
  ])('answers 400 for %s and builds nothing', async (_label, example) => {
    const { noteType } = listEditorStarters()[0];

    const res = await fetch(`${baseUrl}/api/templates/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteType,
        previewData: { [noteType.flds[0].name]: example },
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error:
        'Every field needs a text name and plain text examples. Fix the note type and try again.',
    });
    expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
  });
});
