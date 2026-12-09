import { vi, type Mock } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';

vi.mock('../lib/storage/StorageHandler', () => {
  const getFileStream = vi.fn();
  return {
    default: class {
      getFileStream = getFileStream;
    },
    __getFileStream: getFileStream,
  };
});

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import DownloadRouter from './DownloadRouter';
import { downloadIdentityMiddleware } from './middleware/optionalAuthMiddleware';
import ErrorHandler from './middleware/ErrorHandler';
import * as storageModule from '../lib/storage/StorageHandler';
import { anonRecoveryKey } from '../lib/upload/anonymousRecovery';

const getFileStream = (storageModule as unknown as { __getFileStream: Mock })
  .__getFileStream;

interface RouteLayer {
  route?: { path: string; stack: { handle: unknown }[] };
}

function handlersFor(routePath: string): unknown[] {
  const layers = (DownloadRouter() as unknown as { stack: RouteLayer[] }).stack;
  const layer = layers.find((entry) => entry.route?.path === routePath);
  return layer?.route?.stack.map((entry) => entry.handle) ?? [];
}

// Without the signed-in user these two routes record deck_downloaded under
// the anonymous id only, so the download tripwire never pairs a signed-in
// user's download with their conversion (#5057).
describe('DownloadRouter', () => {
  it.each(['/download/:id/:filename', '/download/:id/bulk'])(
    'resolves a signed-in user, if any, before serving %s',
    (routePath) => {
      const handlers = handlersFor(routePath);

      expect(handlers).toHaveLength(2);
      expect(handlers[0]).toBe(downloadIdentityMiddleware);
    }
  );

  it('keeps the download page open without a session lookup', () => {
    expect(handlersFor('/download/:id')).toHaveLength(1);
  });

  it.each([
    ['/api/download/recover/:token', { token: 'not-a-uuid' }],
    ['/api/download/u/:key', { key: '' }],
    ['/download/:id', { id: 'not a workspace' }],
    ['/download/:id/bulk', { id: 'not a workspace' }],
  ])(
    'returns the rejection from %s to Express instead of dropping it',
    async (routePath, params) => {
      const handlers = handlersFor(routePath) as ((
        req: unknown,
        res: unknown
      ) => unknown)[];
      const handler = handlers[handlers.length - 1];
      const failure = new Error('response failed');
      const res = {
        locals: {},
        status: vi.fn(() => {
          throw failure;
        }),
      };

      const returned = handler({ params }, res);

      expect(returned).toBeInstanceOf(Promise);
      await expect(returned).rejects.toBe(failure);
    }
  );

  it('throws from the single-file download synchronously, which Express catches itself', () => {
    const handlers = handlersFor('/download/:id/:filename') as ((
      req: unknown,
      res: unknown
    ) => unknown)[];
    const handler = handlers[handlers.length - 1];
    const failure = new Error('response failed');
    const res = {
      status: vi.fn(() => {
        throw failure;
      }),
    };

    expect(() =>
      handler({ params: { id: 'not a workspace', filename: 'a.apkg' } }, res)
    ).toThrow(failure);
  });
});

describe('DownloadRouter anonymous recovery over HTTP', () => {
  const TOKEN = '3f2b8c1e-9a4d-4e7f-8b21-5c6d7e8f9a0b';
  let spoolBase: string;
  let server: http.Server;
  let url: string;

  beforeEach(async () => {
    spoolBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-router-spool-'));
    process.env.WORKSPACE_BASE = spoolBase;
    getFileStream.mockReset();
    getFileStream.mockImplementation(async () => ({
      body: Readable.from([Buffer.from('stored-deck')]),
    }));
    const app = express();
    app.use(cookieParser());
    app.use(DownloadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(spoolBase, { recursive: true, force: true });
  });

  it('serves the recovery copy kept for this browser and token', async () => {
    const res = await fetch(`${url}/api/download/recover/${TOKEN}`, {
      headers: { cookie: 'anon_id=anon-1' },
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('stored-deck');
    expect(getFileStream).toHaveBeenCalledWith(
      anonRecoveryKey('anon-1', TOKEN)
    );
  });

  it('answers 404 to a first-cards link a gate showed before the preview cards test ended, and reads no storage', async () => {
    const res = await fetch(`${url}/api/download/recover/${TOKEN}/preview`, {
      headers: { cookie: 'anon_id=anon-1' },
    });

    expect(res.status).toBe(404);
    expect(getFileStream).not.toHaveBeenCalled();
  });
});

describe('DownloadRouter failures over HTTP', () => {
  const WORKSPACE_ID = 'workspace-1';
  let workspaceBase: string;
  let workspace: string;
  let server: http.Server;
  let url: string;

  const diskFault = () =>
    Object.assign(new Error('ENOENT: no such file or directory'), {
      code: 'ENOENT',
      errno: -2,
    });

  beforeEach(async () => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-router-ws-'));
    workspace = path.join(workspaceBase, WORKSPACE_ID);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'deck.apkg'), 'deck');
    process.env.WORKSPACE_BASE = workspaceBase;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(cookieParser());
    app.use(DownloadRouter());
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        if (err) {
          void ErrorHandler(res, req, err);
          return;
        }
        next();
      }
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  function failStatOfWorkspace() {
    const realStatSync = fs.statSync;
    vi.spyOn(fs, 'statSync').mockImplementation(((
      target: fs.PathLike,
      options?: fs.StatSyncOptions
    ) => {
      if (target === workspace) {
        throw diskFault();
      }
      return realStatSync(target, options);
    }) as typeof fs.statSync);
  }

  it.each([`/download/${WORKSPACE_ID}`, `/download/${WORKSPACE_ID}/bulk`])(
    'answers %s with the generic error when the workspace vanishes mid-request',
    async (routePath) => {
      failStatOfWorkspace();

      const res = await fetch(`${url}${routePath}`);

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        code: 'unknown',
        message:
          'Something broke on our end. Try again — if it keeps failing, email support@2anki.net.',
      });
    }
  );

  it('answers a single-file download with the generic error when the disk check fails', async () => {
    const deckPath = path.join(workspace, 'deck.apkg');
    const realExistsSync = fs.existsSync;
    vi.spyOn(fs, 'existsSync').mockImplementation((target: fs.PathLike) => {
      if (target === deckPath) {
        throw diskFault();
      }
      return realExistsSync(target);
    });

    const res = await fetch(`${url}/download/${WORKSPACE_ID}/deck.apkg`);

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
  });
});
