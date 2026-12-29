import { vi } from 'vitest';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Readable, Writable } from 'node:stream';
import type { Request, Response } from 'express';
import DownloadController, {
  storedDownloadDeadlineMs,
} from './DownloadController';
import type DownloadService from '../services/DownloadService';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

const RECOVERY_TOKEN = '3f2b8c1e-9a4d-4e7f-8b21-5c6d7e8f9a0b';
const DECK_BYTES = 32 * 1024 * 1024;

let spoolBase: string;
let server: http.Server | undefined;
let served: Promise<void>[] = [];

beforeEach(() => {
  spoolBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-lifetime-'));
  process.env.WORKSPACE_BASE = spoolBase;
  served = [];
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (server != null) {
    server.closeAllConnections();
    const closing = server;
    await new Promise<void>((resolve) => closing.close(() => resolve()));
    server = undefined;
  }
  fs.rmSync(spoolBase, { recursive: true, force: true });
});

function spoolFiles(): string[] {
  const dir = path.join(spoolBase, 'download-spool');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

function deckBody(): Readable {
  const chunk = Buffer.alloc(1024 * 1024, 7);
  return Readable.from(
    Array.from({ length: DECK_BYTES / chunk.length }, () => chunk)
  );
}

function stalledStorageBody(): Readable {
  return new Readable({
    read() {
      return undefined;
    },
  });
}

function storedDeck(body: Readable = deckBody()) {
  return { body, contentLength: DECK_BYTES };
}

function service(body?: Readable): DownloadService {
  return {
    isValidKey: () => true,
    getFileStream: vi.fn().mockImplementation(async () => storedDeck(body)),
    getAnonymousRecoveryStream: vi
      .fn()
      .mockImplementation(async () => storedDeck(body)),
    getFilename: vi.fn().mockResolvedValue(null),
    isMissingDownloadError: () => false,
    isTransientStorageError: () => false,
  } as unknown as DownloadService;
}

async function serve(controller: DownloadController) {
  const app = express();
  app.use((_req, res, next) => {
    served.push(once(res, 'close').then(() => undefined));
    next();
  });
  app.get('/api/download/u/:key', (req, res) => {
    res.locals.owner = 7;
    return controller.getFile(req, res, {} as never);
  });
  app.get('/api/download/recover/:token', (req, res) => {
    req.cookies = { anon_id: 'anon-1' };
    return controller.getAnonymousRecovery(req, res, {} as never);
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

function readStreamsOpened() {
  const opened: fs.ReadStream[] = [];
  const original = fs.createReadStream.bind(fs);
  vi.spyOn(fs, 'createReadStream').mockImplementation(((
    ...args: Parameters<typeof fs.createReadStream>
  ) => {
    const stream = original(...args);
    opened.push(stream);
    return stream;
  }) as typeof fs.createReadStream);
  return opened;
}

function stalledClient(
  port: number,
  urlPath: string
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = http.get(
      { port, host: '127.0.0.1', path: urlPath, agent: false },
      (response) => {
        response.pause();
        resolve(response);
      }
    );
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
  });
}

async function cutOff(response: http.IncomingMessage): Promise<void> {
  await Promise.all(served);
  response.destroy();
}

async function spoolGone() {
  await vi.waitFor(() => expect(spoolFiles()).toEqual([]), { timeout: 3000 });
}

describe('DownloadController stored download lifetime', () => {
  it('cuts a stalled client off at the deadline and drops the read stream and spool', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 60_000,
        deadlineMs: () => 300,
      })
    );

    const response = await stalledClient(port, '/api/download/u/deck.apkg');
    await cutOff(response);

    expect(opened).toHaveLength(1);
    expect(opened[0].destroyed).toBe(true);
    await spoolGone();
    expect(warn).toHaveBeenCalledWith('Download ran out of time', {
      owner: 7,
      phase: 'sending',
    });
  });

  it('cuts a client that stops reading off after the idle limit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 300,
        deadlineMs: () => 60_000,
      })
    );

    const response = await stalledClient(port, '/api/download/u/deck.apkg');
    await cutOff(response);

    expect(opened[0].destroyed).toBe(true);
    await spoolGone();
    expect(warn).toHaveBeenCalledWith('Download stalled', { owner: 7 });
  });

  it('bounds an anonymous recovery download the same way', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 60_000,
        deadlineMs: () => 300,
      })
    );

    const response = await stalledClient(
      port,
      `/api/download/recover/${RECOVERY_TOKEN}`
    );
    await cutOff(response);

    expect(opened[0].destroyed).toBe(true);
    await spoolGone();
  });

  it('destroys the read stream and spool as soon as the client disconnects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 200,
        deadlineMs: () => 200,
      })
    );

    const response = await stalledClient(port, '/api/download/u/deck.apkg');
    response.destroy();

    await vi.waitFor(() => expect(opened[0]?.destroyed).toBe(true), {
      timeout: 3000,
    });
    await spoolGone();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(warn).not.toHaveBeenCalled();
  });

  it('releases the read stream and spool at the deadline even if the response never closes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const opened = readStreamsOpened();
    const neverDrains = new Writable({
      highWaterMark: 1024,
      write() {
        return undefined;
      },
    });
    const res = Object.assign(neverDrains, {
      locals: { owner: 7 },
      headersSent: false,
      setHeader: vi.fn(),
      setTimeout: vi.fn(),
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
      destroy: vi.fn(),
    }) as unknown as Response;
    const controller = new DownloadController(service(), undefined, {
      idleMs: 60_000,
      deadlineMs: () => 300,
    });

    await controller.getFile(
      { params: { key: 'deck.apkg' } } as unknown as Request,
      res,
      {} as never
    );

    await vi.waitFor(() => expect(opened[0]?.destroyed).toBe(true), {
      timeout: 3000,
    });
    await spoolGone();
    expect(res.destroy).toHaveBeenCalled();
  });

  it('drops the storage read when the client left before storage answered', async () => {
    const body = deckBody();
    let answer!: (stored: ReturnType<typeof storedDeck>) => void;
    const pending = new Promise<ReturnType<typeof storedDeck>>((resolve) => {
      answer = resolve;
    });
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(
        {
          ...service(),
          getFileStream: vi.fn().mockReturnValue(pending),
        } as unknown as DownloadService,
        undefined,
        { idleMs: 60_000, deadlineMs: () => 60_000 }
      )
    );
    const request = http.get({
      port,
      host: '127.0.0.1',
      path: '/api/download/u/deck.apkg',
      agent: false,
    });
    request.on('error', () => undefined);
    await vi.waitFor(() => expect(served).toHaveLength(1));

    request.destroy();
    await Promise.all(served);
    answer(storedDeck(body));

    await vi.waitFor(() => expect(body.destroyed).toBe(true), {
      timeout: 3000,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(spoolFiles()).toEqual([]);
    expect(opened).toEqual([]);
  });

  it('stops a storage read that stalls past the deadline and answers 503', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const body = stalledStorageBody();
    body.push(Buffer.alloc(1024));
    const port = await serve(
      new DownloadController(service(body), undefined, {
        idleMs: 60_000,
        deadlineMs: () => 300,
      })
    );

    const status = await new Promise<number>((resolve, reject) => {
      http
        .get(
          { port, host: '127.0.0.1', path: '/api/download/u/deck.apkg' },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          }
        )
        .on('error', reject);
    });

    expect(status).toBe(503);
    expect(body.destroyed).toBe(true);
    await spoolGone();
  });

  it('lets a slow client that keeps reading finish past the idle limit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 300,
        deadlineMs: () => 60_000,
      })
    );

    const received = await new Promise<number>((resolve, reject) => {
      http
        .get(
          { port, host: '127.0.0.1', path: '/api/download/u/deck.apkg' },
          (response) => {
            let bytes = 0;
            response.on('data', (chunk: Buffer) => {
              bytes += chunk.length;
              response.pause();
              setTimeout(() => response.resume(), 5);
            });
            response.on('end', () => resolve(bytes));
            response.on('error', reject);
          }
        )
        .on('error', reject);
    });

    expect(received).toBe(DECK_BYTES);
    expect(warn).not.toHaveBeenCalled();
  }, 20_000);
});

describe('storedDownloadDeadlineMs', () => {
  it('gives an empty download a minute', () => {
    expect(storedDownloadDeadlineMs(0)).toBe(60_000);
  });

  it('leaves room for the 30 KB/s reader of a 76 MB deck from #4561', () => {
    const bytes = 76 * 1000 * 1000;
    const readerMs = (bytes / (30 * 1000)) * 1000;

    expect(storedDownloadDeadlineMs(bytes)).toBeGreaterThan(readerMs);
  });
});
