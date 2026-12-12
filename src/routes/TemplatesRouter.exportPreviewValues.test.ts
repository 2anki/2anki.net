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

import { unzipSync } from 'fflate';
import initSqlJs from 'sql.js';
import TemplatesRouter from './TemplatesRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { sendErrorResponse } from './middleware/ErrorHandler';
import { exportNoteTypeToApkg } from '../lib/templates/exportNoteTypeToApkg';
import { listEditorStarters } from '../services/starters';

describe('POST /api/templates/export with example values that are not text', () => {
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

  const exportBody = (body: unknown) =>
    fetch(`${baseUrl}/api/templates/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('answers 400 for an example value that is a list and builds nothing', async () => {
    const { noteType } = listEditorStarters()[0];

    const res = await exportBody({
      noteType,
      previewData: { [noteType.flds[0].name]: [{}] },
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error:
        'Every field needs a text name and plain text examples. Fix the note type and try again.',
    });
    expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
  });

  it('exports an AI-made draft whose example is a list of choices as comma-joined text', async () => {
    const { noteType } = listEditorStarters()[0];
    const [first] = noteType.flds;

    const res = await exportBody({
      noteType,
      previewData: { [first.name]: ['Paris', 'Rome', 3, null] },
    });

    expect(res.status).toBe(200);
    const SQL = await initSqlJs();
    const db = new SQL.Database(
      unzipSync(new Uint8Array(await res.arrayBuffer()))['collection.anki2']
    );
    const fields = String(db.exec('SELECT flds FROM notes')[0].values[0][0]);
    db.close();
    expect(fields.split('\u001f')[0]).toBe('Paris,Rome,3,');
  });

  it('exports an AI-made draft whose examples hold a number and a null, as text', async () => {
    const { noteType } = listEditorStarters()[0];
    const [first, second] = noteType.flds;

    const res = await exportBody({
      noteType,
      previewData: { [first.name]: 1969, [second.name]: null },
    });

    expect(res.status).toBe(200);
    const SQL = await initSqlJs();
    const db = new SQL.Database(
      unzipSync(new Uint8Array(await res.arrayBuffer()))['collection.anki2']
    );
    const fields = String(db.exec('SELECT flds FROM notes')[0].values[0][0]);
    db.close();
    expect(fields.split('\u001f').slice(0, 2)).toEqual(['1969', '']);
  });
});
