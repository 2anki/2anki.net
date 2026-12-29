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
const DEADLINE_MS = 60_000;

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
  vi.useRealTimers();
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

function fakeDeadlineClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

async function spoolGone() {
  await vi.waitFor(() => expect(spoolFiles()).toEqual([]), { timeout: 3000 });
}

describe('DownloadController stored download lifetime', () => {
  it('cuts a stalled client off at the deadline and drops the read stream and spool', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fakeDeadlineClock();
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 600_000,
        deadlineMs: () => DEADLINE_MS,
      })
    );

    const response = await stalledClient(port, '/api/download/u/deck.apkg');
    expect(warn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DEADLINE_MS);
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
        deadlineMs: () => 600_000,
      })
    );

    const response = await stalledClient(port, '/api/download/u/deck.apkg');
    await cutOff(response);

    expect(opened[0].destroyed).toBe(true);
    await spoolGone();
    expect(warn).toHaveBeenCalledWith('Download stalled', { owner: 7 });
  });

  it('bounds an anonymous recovery download the same way', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fakeDeadlineClock();
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 600_000,
        deadlineMs: () => DEADLINE_MS,
      })
    );

    const response = await stalledClient(
      port,
      `/api/download/recover/${RECOVERY_TOKEN}`
    );
    vi.advanceTimersByTime(DEADLINE_MS);
    await cutOff(response);

    expect(opened[0].destroyed).toBe(true);
    await spoolGone();
    expect(warn).toHaveBeenCalledWith('Download ran out of time', {
      owner: null,
      phase: 'sending',
    });
  });

  it('destroys the read stream and spool as soon as the client disconnects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fakeDeadlineClock();
    const opened = readStreamsOpened();
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 600_000,
        deadlineMs: () => DEADLINE_MS,
      })
    );

    const response = await stalledClient(port, '/api/download/u/deck.apkg');
    expect(vi.getTimerCount()).toBe(1);
    response.destroy();

    await vi.waitFor(() => expect(opened[0]?.destroyed).toBe(true), {
      timeout: 3000,
    });
    await spoolGone();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(DEADLINE_MS);
    expect(warn).not.toHaveBeenCalled();
  });

  it('releases the read stream and spool at the deadline even if the response never closes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fakeDeadlineClock();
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
      idleMs: 600_000,
      deadlineMs: () => DEADLINE_MS,
    });

    await controller.getFile(
      { params: { key: 'deck.apkg' } } as unknown as Request,
      res,
      {} as never
    );
    expect(opened).toHaveLength(1);
    expect(opened[0].destroyed).toBe(false);
    vi.advanceTimersByTime(DEADLINE_MS);

    await vi.waitFor(() => expect(opened[0]?.destroyed).toBe(true), {
      timeout: 3000,
    });
    await spoolGone();
    expect(res.destroy).toHaveBeenCalled();
  });

  it('drops the storage read when the client left before storage answered', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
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

    await vi.waitFor(
      () =>
        expect(info).toHaveBeenCalledWith(
          'Download abandoned before spooling',
          {
            owner: 7,
          }
        ),
      { timeout: 3000 }
    );
    expect(body.destroyed).toBe(true);
    expect(spoolFiles()).toEqual([]);
    expect(opened).toEqual([]);
  });

  it('stops a storage read that stalls past the deadline and answers 503', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    fakeDeadlineClock();
    const body = stalledStorageBody();
    body.push(Buffer.alloc(1024));
    const port = await serve(
      new DownloadController(service(body), undefined, {
        idleMs: 600_000,
        deadlineMs: () => DEADLINE_MS,
      })
    );

    const answered = new Promise<number>((resolve, reject) => {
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
    await vi.waitFor(() => expect(spoolFiles()).toHaveLength(1), {
      timeout: 3000,
    });
    expect(body.destroyed).toBe(false);
    vi.advanceTimersByTime(DEADLINE_MS);

    expect(await answered).toBe(503);
    expect(body.destroyed).toBe(true);
    await spoolGone();
    expect(warn).toHaveBeenCalledWith('Download ran out of time', {
      owner: 7,
      phase: 'spooling',
    });
    expect(error).toHaveBeenCalledWith('Download spool failed', {
      owner: 7,
      name: 'DownloadDeadlineError',
    });
  });

  it.each([
    ['the spool is already gone', true],
    ['the spool is still there', false],
  ])(
    'answers 503 when the deadline passes between spooling and sending and %s',
    async (_case, spoolRemoved) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      fakeDeadlineClock();
      const opened = readStreamsOpened();
      const spoolDir = path.join(spoolBase, 'download-spool');
      vi.spyOn(fs.promises, 'readdir').mockResolvedValue([]);
      const realStat = fs.promises.stat.bind(fs.promises);
      const heldStats: Array<{
        path: string;
        answer: (stats: Promise<fs.Stats>) => void;
      }> = [];
      vi.spyOn(fs.promises, 'stat').mockImplementation(((
        target: fs.PathLike
      ) => {
        const targetPath = String(target);
        if (!targetPath.startsWith(spoolDir)) {
          return realStat(targetPath);
        }
        return new Promise((resolve, reject) => {
          heldStats.push({
            path: targetPath,
            answer: (stats) => {
              stats.then(resolve, reject);
            },
          });
        });
      }) as typeof fs.promises.stat);
      const port = await serve(
        new DownloadController(service(), undefined, {
          idleMs: 600_000,
          deadlineMs: () => DEADLINE_MS,
        })
      );

      const answered = new Promise<number>((resolve, reject) => {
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
      await vi.waitFor(() => expect(heldStats).toHaveLength(1), {
        timeout: 5000,
      });
      const [held] = heldStats;
      const statsBeforeDeadline = await realStat(held.path);
      vi.advanceTimersByTime(DEADLINE_MS);
      if (spoolRemoved) {
        await spoolGone();
        held.answer(realStat(held.path));
      } else {
        held.answer(Promise.resolve(statsBeforeDeadline));
      }

      expect(await answered).toBe(503);
      await spoolGone();
      expect(opened).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('lets a slow client that keeps reading finish past the idle limit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const port = await serve(
      new DownloadController(service(), undefined, {
        idleMs: 2_000,
        deadlineMs: () => 600_000,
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
