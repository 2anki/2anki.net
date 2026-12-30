import { vi } from 'vitest';
import express, { type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import DeckSelectionController from './DeckSelectionController';
import { hasOpenDownload, openDownloads } from '../lib/download/spoolLedger';

const OWNER = 7;
const FILE_BYTES = 64 * 1024 * 1024;

describe('DeckSelectionController.download', () => {
  let spoolBase: string;
  let server: http.Server | undefined;
  let port: number;
  let token: string;
  let current: Response | undefined;

  beforeEach(() => {
    spoolBase = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-download-'));
    process.env.WORKSPACE_BASE = spoolBase;
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir);
    token = randomUUID();
    const file = path.join(spoolDir, `selection-${OWNER}-${token}-2.zip`);
    fs.writeFileSync(file, '');
    fs.truncateSync(file, FILE_BYTES);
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

  async function serve(controller: DeckSelectionController): Promise<void> {
    const app = express();
    app.get('/selection/:token', (req, res) => {
      res.locals.owner = OWNER;
      current = res;
      return controller.download(req, res);
    });
    const listening = http.createServer(app);
    await new Promise<void>((resolve) => listening.listen(0, resolve));
    server = listening;
    port = (listening.address() as AddressInfo).port;
  }

  function stalledRequest(): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
      const request = http.get(
        { port, path: `/selection/${token}`, agent: false },
        (response) => {
          response.pause();
          resolve(response);
        }
      );
      request.on('error', reject);
    });
  }

  function statusOf(): Promise<number> {
    return new Promise((resolve, reject) => {
      http
        .get(
          { port, path: `/selection/${token}`, agent: false },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          }
        )
        .on('error', reject);
    });
  }

  async function released(): Promise<void> {
    await vi.waitFor(() => expect(hasOpenDownload(String(OWNER))).toBe(false), {
      timeout: 4000,
    });
    expect(openDownloads()).toEqual({ names: new Set(), bytes: 0 });
  }

  it('counts the open download and refuses a second one from the same user', async () => {
    await serve(new DeckSelectionController());
    const response = await stalledRequest();

    expect(response.statusCode).toBe(200);
    expect(hasOpenDownload(String(OWNER))).toBe(true);
    expect(openDownloads()).toEqual({
      names: new Set([`selection-${OWNER}-${token}-2.zip`]),
      bytes: FILE_BYTES,
    });
    expect(await statusOf()).toBe(409);
    response.destroy();
    await released();
  });

  it('drops a download whose client stops reading and frees its place', async () => {
    await serve(new DeckSelectionController({ idleMs: 400 }));
    const response = await stalledRequest();

    await released();
    response.destroy();
  });

  it('ends a download at its deadline long before the idle timeout would', async () => {
    await serve(
      new DeckSelectionController({ idleMs: 60_000, deadlineMs: () => 300 })
    );
    const response = await stalledRequest();

    await released();
    response.destroy();
  });

  function selectionPath(): string {
    return path.join(
      spoolBase,
      'download-spool',
      `selection-${OWNER}-${token}-2.zip`
    );
  }

  function fullDownload(): Promise<{ status: number; bytes: number }> {
    return new Promise((resolve, reject) => {
      http
        .get(
          { port, path: `/selection/${token}`, agent: false },
          (response) => {
            let bytes = 0;
            response.on('data', (chunk: Buffer) => {
              bytes += chunk.length;
            });
            response.on('end', () =>
              resolve({ status: response.statusCode ?? 0, bytes })
            );
            response.on('error', reject);
          }
        )
        .on('error', reject);
    });
  }

  it('serves the whole file when a newer build removes it after the lookup', async () => {
    await serve(new DeckSelectionController());
    const stat = fs.promises.stat.bind(fs.promises);
    const open = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'stat').mockImplementation(async (target) => {
      const stats = await stat(target);
      fs.rmSync(selectionPath(), { force: true });
      return stats;
    });
    vi.spyOn(fs.promises, 'open').mockImplementation(async (target, flags) => {
      const handle = await open(target, flags);
      fs.rmSync(selectionPath(), { force: true });
      return handle;
    });

    expect(await fullDownload()).toEqual({ status: 200, bytes: FILE_BYTES });
    await released();
  });

  it('answers the expired page when a newer build removes the file before it opens', async () => {
    await serve(new DeckSelectionController());
    const open = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open').mockImplementation(async (target, flags) => {
      fs.rmSync(selectionPath(), { force: true });
      return open(target, flags);
    });

    const status = await new Promise<number>((resolve, reject) => {
      http
        .get(
          {
            port,
            path: `/selection/${token}`,
            agent: false,
            headers: { Accept: 'text/html' },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          }
        )
        .on('error', reject);
    });

    expect(status).toBe(404);
    expect(openDownloads()).toEqual({ names: new Set(), bytes: 0 });
  });

  it('holds no place for a client that left before the download started', async () => {
    await serve(new DeckSelectionController());
    const open = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open').mockImplementationOnce(
      async (target, flags) => {
        const response = current as Response;
        const closed = new Promise((resolve) =>
          response.once('close', resolve)
        );
        response.destroy();
        await closed;
        return open(target, flags);
      }
    );

    await new Promise<void>((resolve) => {
      http
        .get({ port, path: `/selection/${token}`, agent: false })
        .on('error', () => resolve());
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hasOpenDownload(String(OWNER))).toBe(false);
    expect(openDownloads()).toEqual({ names: new Set(), bytes: 0 });
  });
});
