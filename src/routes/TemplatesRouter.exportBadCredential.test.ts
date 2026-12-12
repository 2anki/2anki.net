import { vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';

const TEST_SECRET = 'templates-export-bad-credential-secret';

const queriedTables = vi.hoisted(() => [] as string[]);

vi.mock('../data_layer', () => {
  const builder = {
    where: () => builder,
    first: () => Promise.resolve(undefined),
  };
  const database = (table: string) => {
    queriedTables.push(table);
    return builder;
  };
  return { getDatabase: vi.fn().mockReturnValue(database) };
});

vi.mock('../data_layer/TemplatesRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { create: vi.fn(), findByOwner: vi.fn(), delete: vi.fn() };
  }),
}));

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

const ZIP_MAGIC = 'PK';
const UNKNOWN_SESSION_OWNER = 4242;

const garbageToken = 'not-a-jwt';
const expiredToken = () =>
  jwt.sign({ userId: UNKNOWN_SESSION_OWNER, exp: 1 }, TEST_SECRET);
const unknownSessionToken = () =>
  jwt.sign({ userId: UNKNOWN_SESSION_OWNER }, TEST_SECRET);

const noteTypeWithCssOfBytes = (bytes: number) => {
  const { noteType } = listEditorStarters()[0];
  return { ...noteType, css: `${noteType.css ?? ''}${'A'.repeat(bytes)}` };
};

describe('POST /api/templates/export with a credential that signs nobody in', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.stubEnv('SECRET', TEST_SECRET);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(cookieParser());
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
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    queriedTables.length = 0;
    vi.mocked(exportNoteTypeToApkg).mockClear();
  });

  const exportWithCookie = (token: string, body: unknown) =>
    fetch(`${baseUrl}/api/templates/export`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `token=${token}`,
      },
      body: JSON.stringify(body),
    });

  it.each([
    ['a garbage token cookie', () => garbageToken],
    ['an expired JWT signed with the server secret', expiredToken],
    ['a well-formed JWT whose session is not stored', unknownSessionToken],
  ])(
    'answers a 2 MB export with %s with 413 and builds nothing',
    async (_label, token) => {
      const res = await exportWithCookie(token(), {
        noteType: noteTypeWithCssOfBytes(2 * 1024 * 1024),
      });
      expect(res.status).toBe(413);
      expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
    }
  );

  it('looks the well-formed JWT up in access_tokens before refusing it', async () => {
    const res = await exportWithCookie(unknownSessionToken(), {
      noteType: noteTypeWithCssOfBytes(2 * 1024 * 1024),
    });
    expect(res.status).toBe(413);
    expect(queriedTables).toContain('access_tokens');
  });

  it('exports a starter-sized note type with a garbage token cookie', async () => {
    const starter = listEditorStarters()[0];
    const res = await exportWithCookie(garbageToken, {
      noteType: starter.noteType,
      previewData: starter.previewData,
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(res.status).toBe(200);
    expect(bytes.subarray(0, 2).toString('latin1')).toBe(ZIP_MAGIC);
  });
});
