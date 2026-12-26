import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const parseForPreview = vi.fn();
const previewParsed = vi.fn();
const execute = vi.fn();
const session = { subscriber: false };

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      getPrintUsage: vi.fn().mockResolvedValue({ prints_used: 0 }),
      incrementPrintUsage: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('./middleware/RequireAllowedOrigin', () => ({
  __esModule: true,
  default: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: unknown,
    res: { locals: Record<string, unknown> },
    next: () => void
  ) => {
    res.locals.owner = 7;
    res.locals.subscriber = session.subscriber;
    next();
  },
}));

vi.mock('../usecases/apkg/ExportApkgToPdfUseCase', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../usecases/apkg/ExportApkgToPdfUseCase')
    >();
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { parseForPreview, previewParsed, execute };
    }),
  };
});

import ApkgRouter from './ApkgRouter';

const CLIENT_LEFT_LOG = '[apkg] client left before the answer';
const BOUNDARY = 'client-left-boundary';
const DECLARED_LENGTH = 1_000_000;
const MS_BEFORE_LEAVING = 4321;
const FIRST_PART =
  [
    `--${BOUNDARY}`,
    'Content-Disposition: form-data; name="file"; filename="deck.apkg"',
    'Content-Type: application/octet-stream',
    '',
    '',
  ].join('\r\n') + 'x'.repeat(1024);
const MORE_BYTES = 'x'.repeat(4096);

let server: http.Server;
let baseUrl: string;
let uploadBase: string;

beforeAll(async () => {
  uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), 'apkg-client-left-'));
  process.env.UPLOAD_BASE = uploadBase;
  const app = express();
  app.use(ApkgRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(uploadBase, { recursive: true, force: true });
  delete process.env.UPLOAD_BASE;
});

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  parseForPreview.mockReset();
  previewParsed.mockReset();
  execute.mockReset();
  session.subscriber = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function until(
  condition: () => boolean,
  waitingFor: string
): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline)
      throw new Error(`gave up waiting for ${waitingFor}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function captureWarnings() {
  const warnings: unknown[][] = [];
  vi.spyOn(console, 'warn').mockImplementation((...args) => {
    warnings.push(args);
  });
  return () =>
    warnings
      .filter(([message]) => message === CLIENT_LEFT_LOG)
      .map(([, record]) => record as Record<string, unknown>);
}

function uploadsSince(before: Set<string>): string[] {
  return fs.readdirSync(uploadBase).filter((entry) => !before.has(entry));
}

function bytesOnDisk(entries: string[]): number {
  return entries.reduce(
    (total, entry) =>
      total +
      (fs.statSync(path.join(uploadBase, entry), { throwIfNoEntry: false })
        ?.size ?? 0),
    0
  );
}

async function leaveMidUpload(
  route: string
): Promise<Record<string, unknown>[]> {
  const clientLeftRecords = captureWarnings();
  const before = new Set(fs.readdirSync(uploadBase));
  const request = http.request(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      origin: 'http://localhost:3000',
      'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
      'content-length': String(DECLARED_LENGTH),
    },
  });
  request.on('error', () => undefined);
  request.write(FIRST_PART);
  await until(() => uploadsSince(before).length > 0, 'the upload file');
  request.write(MORE_BYTES);
  await until(
    () => bytesOnDisk(uploadsSince(before)) >= MORE_BYTES.length / 2,
    'the upload bytes'
  );
  vi.advanceTimersByTime(MS_BEFORE_LEAVING);
  request.destroy();
  await until(() => clientLeftRecords().length > 0, 'the log');
  return clientLeftRecords();
}

describe('what the log says when someone leaves an apkg tool mid-upload', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
  });

  it.each(['/api/apkg/csv', '/api/apkg/pdf', '/api/apkg/pdf/preview'])(
    'records the route, the phase, the time and the bytes for %s',
    async (route) => {
      const [record] = await leaveMidUpload(route);

      expect(record).toMatchObject({
        route,
        phase: 'upload',
        elapsedMs: MS_BEFORE_LEAVING,
        declaredBytes: DECLARED_LENGTH,
      });
      expect(record.bytesReceived).toBeGreaterThanOrEqual(
        MORE_BYTES.length / 2
      );
      expect(record.bytesReceived).toBeLessThan(DECLARED_LENGTH);
    }
  );

  it('records a paying user who leaves mid-upload on the full PDF', async () => {
    session.subscriber = true;

    const [record] = await leaveMidUpload('/api/apkg/pdf');

    expect(record).toMatchObject({ route: '/api/apkg/pdf', phase: 'upload' });
  });

  it('names no file in the record', async () => {
    const [record] = await leaveMidUpload('/api/apkg/pdf/preview');

    expect(JSON.stringify(record)).not.toContain('deck.apkg');
  });
});

describe('what the log says when someone leaves while the preview renders', () => {
  it('records the processing phase once the whole upload arrived', async () => {
    const clientLeftRecords = captureWarnings();
    let finishParse: (value: unknown) => void = () => undefined;
    parseForPreview.mockReturnValue(
      new Promise((resolve) => {
        finishParse = resolve;
      })
    );
    const controller = new AbortController();
    const form = new FormData();
    form.append(
      'file',
      new Blob([Buffer.from('PK\u0003\u0004deck')]),
      'deck.apkg'
    );
    const pending = fetch(`${baseUrl}/api/apkg/pdf/preview`, {
      method: 'POST',
      headers: { origin: 'http://localhost:3000' },
      body: form,
      signal: controller.signal,
    }).catch(() => null);
    await until(() => parseForPreview.mock.calls.length > 0, 'the render');

    controller.abort();
    await until(() => clientLeftRecords().length > 0, 'the log');
    finishParse({ parsedAt: 0 });
    await pending;

    expect(clientLeftRecords()).toEqual([
      expect.objectContaining({
        route: '/api/apkg/pdf/preview',
        phase: 'processing',
        declaredBytes: expect.any(Number),
      }),
    ]);
  });
});

describe('a request that gets its answer', () => {
  it('logs nothing about a client leaving', async () => {
    const clientLeftRecords = captureWarnings();
    parseForPreview.mockResolvedValue({ parsedAt: 0 });
    previewParsed.mockResolvedValue({
      image: Buffer.from('png'),
      totalCards: 10,
      previewedCards: 3,
      deckName: 'deck',
    });
    const form = new FormData();
    form.append(
      'file',
      new Blob([Buffer.from('PK\u0003\u0004deck')]),
      'deck.apkg'
    );

    const res = await fetch(`${baseUrl}/api/apkg/pdf/preview`, {
      method: 'POST',
      headers: { origin: 'http://localhost:3000' },
      body: form,
    });
    await res.json();
    await new Promise((resolve) => setImmediate(resolve));

    expect(res.status).toBe(200);
    expect(clientLeftRecords()).toEqual([]);
  });
});
