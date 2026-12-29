import { vi, type Mock } from 'vitest';
import DownloadController from './DownloadController';
import { Request, Response } from 'express';
import { Readable, Writable } from 'stream';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { once, type EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import type { Archiver } from 'archiver';
import DownloadService from '../services/DownloadService';
import DownloadRepository from '../data_layer/DownloadRepository';
import knex from 'knex';
import { track } from '../services/events/track';
import { createZipArchive } from '../lib/archiver/createZipArchive';
import Workspace from '../lib/parser/WorkSpace';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/archiver/createZipArchive', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/archiver/createZipArchive')>();
  return { createZipArchive: vi.fn(actual.createZipArchive) };
});

const trackMock = track as Mock;

let spoolBase: string;

beforeEach(() => {
  trackMock.mockClear();
  spoolBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-spool-'));
  process.env.WORKSPACE_BASE = spoolBase;
});

afterEach(() => {
  fs.rmSync(spoolBase, { recursive: true, force: true });
});

function spoolFiles() {
  const dir = path.join(spoolBase, 'download-spool');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

type StreamingMockResponse = Response & {
  _headers: Record<string, string>;
  _chunks: Buffer[];
  _done: Promise<void>;
};

// getFile pipes the spooled file into the response, so the mock has to be
// a real Writable; the collected chunks stand in for what the client got.
// delayMs makes the sink read slowly, like a client on a weak connection.
function mockResponse(delayMs = 0): StreamingMockResponse {
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const sink = new Writable({
    highWaterMark: 1024,
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (delayMs > 0) {
        setTimeout(cb, delayMs);
      } else {
        cb();
      }
    },
  });
  sink.on('finish', () => resolveDone());
  const res = Object.assign(sink, {
    locals: { owner: 'test-owner' },
    headersSent: false,
    setHeader: vi.fn((name: string, value: string) => {
      headers[name] = value;
    }),
    setTimeout: vi.fn(),
    send: vi.fn(),
    json: vi.fn().mockReturnThis(),
    status: vi.fn().mockReturnThis(),
    redirect: vi.fn(),
    _headers: headers,
    _chunks: chunks,
    _done: done,
  });
  return res as unknown as StreamingMockResponse;
}

function fakeApkgStream() {
  return {
    body: Readable.from([Buffer.from('fake-apkg')]),
    contentLength: 9,
  };
}

function makeService(overrides: Record<string, unknown> = {}) {
  return {
    isValidKey: () => true,
    getFileStream: vi.fn().mockImplementation(async () => fakeApkgStream()),
    getFilename: vi.fn().mockResolvedValue(null),
    isMissingDownloadError: () => false,
    ...overrides,
  };
}

describe('DownloadController.getFile', () => {
  it('sets Content-Type and Content-Disposition headers for .apkg files', async () => {
    const controller = new DownloadController(makeService() as any);
    const req = { params: { key: '123-deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as any);
    await res._done;

    expect(Buffer.concat(res._chunks).toString()).toBe('fake-apkg');
    expect(res.send).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/octet-stream'
    );
    expect(res.setHeader).toHaveBeenCalledWith('Content-Length', '9');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="123-deck.apkg"; filename*=UTF-8\'\'123-deck.apkg'
    );
  });

  it('appends .apkg extension when key lacks it', async () => {
    const controller = new DownloadController(makeService() as any);
    const req = { params: { key: '123-deck' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as any);
    await res._done;

    expect(Buffer.concat(res._chunks).toString()).toBe('fake-apkg');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="123-deck.apkg"; filename*=UTF-8\'\'123-deck.apkg'
    );
  });

  it('uses the friendly deck name from DB when available', async () => {
    const controller = new DownloadController(
      makeService({
        getFilename: vi.fn().mockResolvedValue('My Custom Deck'),
      }) as any
    );
    const req = {
      params: { key: 'owner-1234-uuid.apkg' },
    } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as any);
    await res._done;

    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="My Custom Deck.apkg"; filename*=UTF-8\'\'My%20Custom%20Deck.apkg'
    );
  });

  it('falls back to the page-title slug when no custom name and no DB name', async () => {
    const controller = new DownloadController(makeService() as any);
    const req = {
      params: { key: 'owner-1234-uuid.apkg' },
    } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as any);
    await res._done;

    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="owner-1234-uuid.apkg"; filename*=UTF-8\'\'owner-1234-uuid.apkg'
    );
  });
});

describe('DownloadController.getFile streaming', () => {
  function neverEndingStream() {
    return new Readable({
      read() {
        /* the test drives this stream by hand */
      },
    });
  }

  it('sets Content-Length from the spooled size even when storage reports none', async () => {
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue({
        body: Readable.from([Buffer.from('x')]),
        contentLength: undefined,
      }),
    });
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);
    await res._done;

    expect(res._headers['Content-Length']).toBe('1');
  });

  it('delivers every byte to a client that reads slowly', async () => {
    const source = Array.from({ length: 40 }, (_, i) => Buffer.alloc(1024, i));
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue({
        body: Readable.from(source),
        contentLength: 40 * 1024,
      }),
    });
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse(5);

    await controller.getFile(req, res, {} as never);
    await res._done;

    expect(Buffer.concat(res._chunks).equals(Buffer.concat(source))).toBe(true);
    expect(res._headers['Content-Length']).toBe(String(40 * 1024));
  });

  it('stops pulling from storage when the client goes away while spooling', async () => {
    const body = neverEndingStream();
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue({ body, contentLength: 10 }),
    });
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const pending = controller.getFile(req, res, {} as never);
    await settle();
    expect(body.destroyed).toBe(false);

    res.emit('close');
    await pending;

    expect(body.destroyed).toBe(true);
    expect(res.status).not.toHaveBeenCalled();
    expect(res._chunks).toEqual([]);
    expect(spoolFiles()).toEqual([]);
    infoSpy.mockRestore();
  });

  it('answers 503 when storage fails while spooling, before any byte reaches the client', async () => {
    const body = neverEndingStream();
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue({ body, contentLength: 10 }),
    });
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const pending = controller.getFile(req, res, {} as never);
    await settle();
    body.emit('error', Object.assign(new Error('boom'), { name: 'SlowDown' }));
    await pending;

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.send).toHaveBeenCalledWith(
      'Storage is busy right now. Try the download again in a moment.'
    );
    expect(res._chunks).toEqual([]);
    expect(spoolFiles()).toEqual([]);
    errorSpy.mockRestore();
  });

  it('prunes spool files an earlier process left behind, keeping fresh ones', async () => {
    const spoolDir = path.join(spoolBase, 'download-spool');
    fs.mkdirSync(spoolDir, { recursive: true });
    const stale = path.join(spoolDir, 'stale.apkg');
    const fresh = path.join(spoolDir, 'fresh.apkg');
    fs.writeFileSync(stale, 'old');
    fs.writeFileSync(fresh, 'new');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, twoHoursAgo, twoHoursAgo);
    const controller = new DownloadController(makeService() as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);
    await res._done;
    res.emit('close');
    await settle();

    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('removes the spool file once the download has finished', async () => {
    const service = makeService();
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);
    await res._done;
    res.emit('close');
    await settle();

    expect(Buffer.concat(res._chunks).toString()).toBe('fake-apkg');
    expect(spoolFiles()).toEqual([]);
  });

  it('drops the spool when the client leaves while the file is being sent', async () => {
    const source = Array.from({ length: 40 }, (_, i) => Buffer.alloc(1024, i));
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue({
        body: Readable.from(source),
        contentLength: 40 * 1024,
      }),
    });
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse(200);

    await controller.getFile(req, res, {} as never);
    await settle();
    expect(spoolFiles()).toHaveLength(1);
    res.emit('close');
    await settle();

    expect(spoolFiles()).toEqual([]);
  });
});

describe('DownloadController.getBulkDownload', () => {
  let workspaceBase: string;
  let originalWorkspaceBase: string | undefined;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'bulk-test-'));
    originalWorkspaceBase = process.env.WORKSPACE_BASE;
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterEach(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    if (originalWorkspaceBase === undefined) {
      delete process.env.WORKSPACE_BASE;
    } else {
      process.env.WORKSPACE_BASE = originalWorkspaceBase;
    }
  });

  function streamingResponse(): {
    res: Response;
    chunks: Buffer[];
    done: Promise<void>;
  } {
    const chunks: Buffer[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      },
    });
    sink.on('finish', () => resolveDone());

    const res = Object.assign(sink, {
      headersSent: false,
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
    }) as unknown as Response;

    return { res, chunks, done };
  }

  it('streams a zip archive of the .apkg files in the workspace', async () => {
    const id = '2d995070-367c-5bc6-b041-e5a9aed657eb';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'deck-one.apkg'), 'fake-apkg-one');
    fs.writeFileSync(path.join(workspace, 'deck-two.apkg'), 'fake-apkg-two');

    const controller = new DownloadController(makeService() as any);
    const req = { params: { id } } as unknown as Request;
    const { res, chunks, done } = streamingResponse();

    controller.getBulkDownload(req, res);
    await done;

    expect(res.status as Mock).not.toHaveBeenCalledWith(500);
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/zip'
    );
    expect(chunks.length).toBeGreaterThan(0);
    expect(Buffer.concat(chunks).subarray(0, 2).toString()).toBe('PK');
  });

  it('fires deck_downloaded once with bulk:true and file_count', async () => {
    const id = 'd800d652-9ce8-5f19-a18b-ccea28fe1041';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');
    fs.writeFileSync(path.join(workspace, 'two.apkg'), 'b');
    fs.writeFileSync(path.join(workspace, 'three.apkg'), 'c');

    const controller = new DownloadController(makeService() as any);
    const req = { params: { id } } as unknown as Request;
    const { res, done } = streamingResponse();

    controller.getBulkDownload(req, res);
    await done;

    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('deck_downloaded', {
      userId: null,
      anonymousId: null,
      props: { bulk: true, file_count: 3 },
    });
  });

  it.each([
    ['granted consent', 'granted', 'anon-bulk'],
    ['declined', 'denied', null],
  ])(
    'serves the bulk zip to a visitor who %s, with the anonymous id on deck_downloaded only under consent',
    async (_label, consent, expectedAnonymousId) => {
      const id = randomUUID();
      const workspace = path.join(workspaceBase, id);
      fs.mkdirSync(workspace);
      fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');

      const controller = new DownloadController(makeService() as any);
      const req = {
        params: { id },
        cookies: { anon_id: 'anon-bulk', cookie_consent: consent },
      } as unknown as Request;
      const { res, chunks, done } = streamingResponse();

      controller.getBulkDownload(req, res);
      await done;

      expect(Buffer.concat(chunks).subarray(0, 2).toString()).toBe('PK');
      expect(trackMock).toHaveBeenCalledWith('deck_downloaded', {
        userId: null,
        anonymousId: expectedAnonymousId,
        props: { bulk: true, file_count: 1 },
      });
    }
  );

  it('keeps the download id out of the bulk deck_downloaded props', async () => {
    const id = randomUUID();
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');

    const controller = new DownloadController(makeService() as never);
    const req = { params: { id } } as unknown as Request;
    const { res, done } = streamingResponse();

    controller.getBulkDownload(req, res);
    await done;

    const [, payload] = trackMock.mock.calls[0];
    expect(JSON.stringify(payload.props)).not.toContain(id);
    expect(payload.props).toEqual({ bulk: true, file_count: 1 });
  });

  it('does not fire deck_downloaded when the workspace has no .apkg files', async () => {
    const id = '9c739379-9a55-5a7e-b633-0fdb88ff7e66';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);

    const controller = new DownloadController(makeService() as any);
    const req = { params: { id } } as unknown as Request;
    const res = mockResponse();

    await controller.getBulkDownload(req, res);

    expect(trackMock).not.toHaveBeenCalled();
  });

  describe('when the zip module fails', () => {
    const zipFailure = new Error('zip module failed');

    async function failZipModule(when: 'before-bytes' | 'after-first-bytes') {
      const { createZipArchive: realCreateZipArchive } = await vi.importActual<
        typeof import('../lib/archiver/createZipArchive')
      >('../lib/archiver/createZipArchive');
      vi.mocked(createZipArchive).mockImplementationOnce((options) => {
        const archive = realCreateZipArchive(options);
        const zipModule = (
          archive as unknown as { _module: { engine: EventEmitter } }
        )._module.engine;
        const realFinalize = archive.finalize.bind(archive);
        archive.finalize = () => {
          const settled = realFinalize();
          if (when === 'before-bytes') {
            zipModule.emit('error', zipFailure);
          } else {
            archive.once('data', () => zipModule.emit('error', zipFailure));
          }
          return settled;
        };
        return archive;
      });
    }

    function trackedResponse() {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          cb();
        },
      });
      const send = vi.fn();
      const res = Object.assign(sink, {
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        send,
        destroy: vi.fn(),
      });
      Object.defineProperty(res, 'headersSent', {
        get: () => chunks.length > 0 || send.mock.calls.length > 0,
      });
      return res as unknown as Response & { destroy: Mock; send: Mock };
    }

    function workspaceWithDeck(id: string) {
      const workspace = path.join(workspaceBase, id);
      fs.mkdirSync(workspace);
      fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it('cuts the connection and settles the request when the zip breaks mid-stream', async () => {
      workspaceWithDeck('49190775-05d7-5bc1-a103-e4d890d5307c');
      await failZipModule('after-first-bytes');
      const controller = new DownloadController(
        makeService() as unknown as DownloadService
      );
      const req = {
        params: { id: '49190775-05d7-5bc1-a103-e4d890d5307c' },
      } as unknown as Request;
      const res = trackedResponse();

      await controller.getBulkDownload(req, res);

      expect(res.destroy).toHaveBeenCalledWith(zipFailure);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('answers one 500 when the zip breaks before any bytes go out', async () => {
      workspaceWithDeck('7ff0bf96-a225-55d2-994d-587d66401d3f');
      await failZipModule('before-bytes');
      const controller = new DownloadController(
        makeService() as unknown as DownloadService
      );
      const req = {
        params: { id: '7ff0bf96-a225-55d2-994d-587d66401d3f' },
      } as unknown as Request;
      const res = trackedResponse();

      await controller.getBulkDownload(req, res);

      expect(res.status).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledTimes(1);
      expect(res.send).toHaveBeenCalledWith('Error creating bulk download');
    });

    it('stops the archive after the 500 so nothing is written to the closed response', async () => {
      workspaceWithDeck('c0e02541-92e1-50f2-9c23-dea980dc0c5c');
      fs.writeFileSync(
        path.join(
          workspaceBase,
          'c0e02541-92e1-50f2-9c23-dea980dc0c5c',
          'two.apkg'
        ),
        randomBytes(2 * 1024 * 1024)
      );
      await failZipModule('before-bytes');
      const live = await serveBulkDownload();

      try {
        const reply = await getBody(
          `${live.baseUrl}/download/c0e02541-92e1-50f2-9c23-dea980dc0c5c/bulk`
        );
        await withinTimeout(lastArchiveEnded(), 'archive end');
        await withinTimeout(live.handlerSettled(), 'handler settle');

        expect(reply).toEqual({
          status: 500,
          body: 'Error creating bulk download',
        });
        expect(live.responseErrors).toEqual([]);
      } finally {
        await live.close();
      }
    });
  });

  describe('when the visitor abandons the download', () => {
    it('stops reading the deck files and settles the request', async () => {
      const id = 'b715eb27-62f6-5461-a31d-02f6b3866413';
      const workspace = path.join(workspaceBase, id);
      fs.mkdirSync(workspace);
      fs.writeFileSync(
        path.join(workspace, 'one.apkg'),
        randomBytes(8 * 1024 * 1024)
      );
      fs.writeFileSync(
        path.join(workspace, 'two.apkg'),
        randomBytes(8 * 1024 * 1024)
      );
      const live = await serveBulkDownload();

      try {
        await abandonAfterFirstChunk(`${live.baseUrl}/download/${id}/bulk`);

        await withinTimeout(live.handlerSettled(), 'handler settle');
        await withinTimeout(lastArchiveEnded(), 'archive end');
        expect(live.responseErrors).toEqual([]);
      } finally {
        await live.close();
      }
    });
  });
});

async function serveBulkDownload() {
  const responseErrors: Error[] = [];
  const handlerRuns: Promise<unknown>[] = [];
  const controller = new DownloadController(
    makeService() as unknown as DownloadService
  );
  const app = express();
  app.get('/download/:id/bulk', (req, res) => {
    res.on('error', (error) => responseErrors.push(error));
    const run = controller.getBulkDownload(req, res);
    handlerRuns.push(run);
    return run;
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    responseErrors,
    handlerSettled: () => Promise.all(handlerRuns),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function lastArchiveEnded(): Promise<void> {
  const { results } = vi.mocked(createZipArchive).mock;
  const archive = results[results.length - 1]?.value as Archiver;
  if (archive.readableEnded) {
    return Promise.resolve();
  }
  return once(archive, 'end').then(() => undefined);
}

function getBody(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString(),
          })
        );
        response.on('error', reject);
      })
      .on('error', reject);
  });
}

function abandonAfterFirstChunk(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      response.once('data', () => {
        request.destroy();
        resolve();
      });
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') {
        reject(error);
      }
    });
  });
}

function withinTimeout<T>(work: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out`)), 3000)
    ),
  ]);
}

describe('DownloadController.getLocalFile', () => {
  let workspaceBase: string;
  let originalWorkspaceBase: string | undefined;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'local-test-'));
    originalWorkspaceBase = process.env.WORKSPACE_BASE;
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterEach(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    if (originalWorkspaceBase === undefined) {
      delete process.env.WORKSPACE_BASE;
    } else {
      process.env.WORKSPACE_BASE = originalWorkspaceBase;
    }
  });

  function fileResponse() {
    return {
      sendFile: vi.fn(),
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      end: vi.fn(),
    } as unknown as Response;
  }

  it('sends a deck as a download, never for the browser to display', () => {
    const id = '22929386-c83e-563a-9d61-76be0019b02d';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');

    const controller = new DownloadController(makeService() as never);
    const req = { params: { id, filename: 'one.apkg' } } as unknown as Request;
    const res = fileResponse();

    controller.getLocalFile(req, res);

    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/octet-stream'
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringMatching(/^attachment; filename="one\.apkg"/)
    );
  });

  it.each([
    'page.svg',
    'page.xhtml',
    'page.js',
    'nested/one.apkg',
    'folder.apkg',
  ])('answers 404 for %s from a workspace', (filename) => {
    const id = 'facdb949-4acd-5539-b3fe-9b6c071c4182';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(path.join(workspace, 'nested'), { recursive: true });
    fs.mkdirSync(path.join(workspace, 'folder.apkg'));
    for (const name of [
      'page.svg',
      'page.xhtml',
      'page.js',
      'nested/one.apkg',
    ]) {
      fs.writeFileSync(path.join(workspace, name), 'a');
    }

    const controller = new DownloadController(makeService() as never);
    const req = { params: { id, filename } } as unknown as Request;
    const res = fileResponse();

    controller.getLocalFile(req, res);

    expect(res.sendFile).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('fires deck_downloaded once with bulk:false on a successful send', () => {
    const id = '004464cc-cbd6-5f23-8c71-1d79a6d68b34';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');

    const controller = new DownloadController(makeService() as any);
    const req = { params: { id, filename: 'one.apkg' } } as unknown as Request;
    const res = fileResponse();

    controller.getLocalFile(req, res);

    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('deck_downloaded', {
      userId: null,
      anonymousId: null,
      props: { bulk: false },
    });
    expect(res.sendFile).toHaveBeenCalled();
  });

  it.each([
    [
      'granted consent',
      'granted',
      { cookie_consent: 'granted' },
      undefined,
      'anon-1',
    ],
    ['declined', 'denied', { cookie_consent: 'denied' }, undefined, null],
    ['is in the EEA with no choice stored', 'eea', {}, '193.99.144.80', null],
    [
      'is outside the EEA with no choice stored',
      'other',
      {},
      '8.8.8.8',
      'anon-1',
    ],
  ])(
    'records the signed-in user the route resolved on a download, with the anonymous id only when the visitor %s',
    (_label, slug, consentCookies, ip, expectedAnonymousId) => {
      const id = randomUUID();
      const workspace = path.join(workspaceBase, id);
      fs.mkdirSync(workspace);
      fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');

      const controller = new DownloadController(makeService() as any);
      const req = {
        params: { id, filename: 'one.apkg' },
        cookies: { anon_id: 'anon-1', ...consentCookies },
        ip,
      } as unknown as Request;
      const res = fileResponse();
      (res as unknown as { locals: Record<string, unknown> }).locals = {
        owner: 42,
      };

      controller.getLocalFile(req, res);

      expect(trackMock).toHaveBeenCalledWith('deck_downloaded', {
        userId: 42,
        anonymousId: expectedAnonymousId,
        props: { bulk: false },
      });
    }
  );

  it('keeps the download id out of the single-file deck_downloaded props', () => {
    const id = randomUUID();
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');

    const controller = new DownloadController(makeService() as never);
    const req = { params: { id, filename: 'one.apkg' } } as unknown as Request;
    const res = fileResponse();

    controller.getLocalFile(req, res);

    const [, payload] = trackMock.mock.calls[0];
    expect(JSON.stringify(payload.props)).not.toContain(id);
    expect(payload.props).toEqual({ bulk: false });
  });

  it('does not fire deck_downloaded when the file is missing', () => {
    const id = 'ad5c7386-1074-58d2-9ac7-471484ad1c86';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);

    const controller = new DownloadController(makeService() as any);
    const req = { params: { id, filename: 'gone.apkg' } } as unknown as Request;
    const res = fileResponse();

    controller.getLocalFile(req, res);

    expect(trackMock).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe('DownloadController.getDownloadPage view model', () => {
  let workspaceBase: string;
  let originalWorkspaceBase: string | undefined;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-page-test-'));
    originalWorkspaceBase = process.env.WORKSPACE_BASE;
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterEach(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    if (originalWorkspaceBase === undefined) {
      delete process.env.WORKSPACE_BASE;
    } else {
      process.env.WORKSPACE_BASE = originalWorkspaceBase;
    }
  });

  function makeJobRepository(title: string | null = null) {
    return {
      findJobByObjectId: vi
        .fn()
        .mockResolvedValue(
          title != null ? { title, created_at: new Date() } : undefined
        ),
    };
  }

  it('renders page HTML with displayName for each .apkg file', async () => {
    const id = '0a875ee9-77b9-5ee7-9a49-b87da38f6441';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(
      path.join(workspace, '-Biology-Notes-5827131637243234.apkg'),
      'x'.repeat(1000)
    );

    const controller = new DownloadController(
      makeService() as any,
      makeJobRepository('My Source') as any
    );
    const req = { params: { id } } as unknown as Request;
    const res = mockResponse();

    await controller.getDownloadPage(req, res);

    const html = (res.send as Mock).mock.calls[0][0] as string;
    expect(html).toContain('Biology Notes');
    expect(html).toContain('My Source');
    expect(html).not.toContain('>-Biology-Notes-5827131637243234.apkg<');
  });

  it('renders without subhead when jobs row is missing', async () => {
    const id = '302abfbf-dd00-5e16-9c7f-af93bf95c57f';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'Deck-A.apkg'), 'data');

    const controller = new DownloadController(
      makeService() as any,
      makeJobRepository(null) as any
    );
    const req = { params: { id } } as unknown as Request;
    const res = mockResponse();

    await controller.getDownloadPage(req, res);

    const html = (res.send as Mock).mock.calls[0][0] as string;
    expect(html).toContain('1 deck ready');
    expect(html).not.toContain('From ');
  });

  it('renders empty state when workspace has no .apkg files', async () => {
    const id = '0f56176e-4a3e-5377-b571-52e4e2705b87';
    const workspace = path.join(workspaceBase, id);
    fs.mkdirSync(workspace);

    const controller = new DownloadController(
      makeService() as any,
      makeJobRepository(null) as any
    );
    const req = { params: { id } } as unknown as Request;
    const res = mockResponse();

    await controller.getDownloadPage(req, res);

    const html = (res.send as Mock).mock.calls[0][0] as string;
    expect(html).toContain('No decks found in your upload');
  });
});

describe('DownloadController.getFile storage error handling', () => {
  function makeServiceThatThrows(
    error: unknown,
    overrides: Record<string, unknown> = {}
  ) {
    return makeService({
      getFileStream: vi.fn().mockRejectedValue(error),
      isMissingDownloadError: (e: unknown) =>
        (e as { name?: string })?.name?.includes('NoSuchKey') === true,
      isTransientStorageError: vi
        .fn()
        .mockImplementation(
          (e: unknown) => (e as { transient?: boolean })?.transient === true
        ),
      ...overrides,
    });
  }

  it('redirects to the downloads list and keeps the upload row when storage answers NoSuchKey', async () => {
    const database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    try {
      await database.schema.createTable('uploads', (table) => {
        table.text('key');
        table.text('owner');
        table.text('filename');
      });
      await database('uploads').insert({
        key: 'deck.apkg',
        owner: 'test-owner',
        filename: 'Deck',
      });
      const missing = Object.assign(new Error('not found'), {
        name: 'NoSuchKey',
      });
      const storage = { getFileStream: vi.fn().mockRejectedValue(missing) };
      const controller = new DownloadController(
        new DownloadService(new DownloadRepository(database))
      );
      const req = { params: { key: 'deck.apkg' } } as unknown as Request;
      const res = mockResponse();

      await controller.getFile(req, res, storage as never);
      await settle();

      expect(res.redirect).toHaveBeenCalledWith('/downloads');
      expect(await database('uploads').select('key', 'owner')).toEqual([
        { key: 'deck.apkg', owner: 'test-owner' },
      ]);
    } finally {
      await database.destroy();
    }
  });

  it('returns 503 with a retry message on a transient storage error', async () => {
    const error = Object.assign(new Error('connection reset'), {
      transient: true,
    });
    const service = makeServiceThatThrows(error);
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.send).toHaveBeenCalledWith(
      'Storage is busy right now. Try the download again in a moment.'
    );
  });

  it('does not leak raw storage error text on a transient failure', async () => {
    const error = Object.assign(
      new Error('S3 internal: bucket=2anki-prod endpoint leaked'),
      { transient: true }
    );
    const service = makeServiceThatThrows(error);
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    const sent = (res.send as Mock).mock.calls
      .map((c) => String(c[0]))
      .join('');
    expect(sent).not.toContain('2anki-prod');
    expect(sent).not.toContain('endpoint leaked');
  });

  it('falls back to the 404 expire page on an unknown error', async () => {
    const error = new Error('weird internal detail user must not see');
    const service = makeServiceThatThrows(error);
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    expect(res.status).toHaveBeenCalledWith(404);
    const sent = (res.send as Mock).mock.calls
      .map((c) => String(c[0]))
      .join('');
    expect(sent).not.toContain('weird internal detail');
  });

  it('still logs an error for a genuinely unexpected failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('weird internal detail user must not see');
    const service = makeServiceThatThrows(error);
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('DownloadController.getFile expired link logging', () => {
  it('serves the styled expired page to a browser when the file is absent', async () => {
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue(null),
      isTransientStorageError: () => false,
    });
    const controller = new DownloadController(service as never);
    const req = {
      method: 'GET',
      headers: { accept: 'text/html' },
      params: { key: 'expired-deck.apkg' },
    } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    expect(res.status).toHaveBeenCalledWith(404);
    const sent = (res.send as unknown as Mock).mock.calls[0][0] as string;
    expect(sent).toContain('This download link has expired');
    expect(sent).toContain('href="/upload"');
    expect(sent).toContain('href="/downloads"');
    expect(res.json).not.toHaveBeenCalled();
    expect(res._headers['Cache-Control']).toBe('no-store');
    expect(res._headers['Vary']).toBe('Accept');
  });

  it('returns a 404 JSON body to an API client when the file is absent', async () => {
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue(null),
      isTransientStorageError: () => false,
    });
    const controller = new DownloadController(service as never);
    const req = {
      method: 'GET',
      headers: { accept: 'application/json' },
      params: { key: 'expired-deck.apkg' },
    } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ message: 'Download link expired' });
    expect(res.send).not.toHaveBeenCalled();
    expect(res._headers['Cache-Control']).toBe('no-store');
    expect(res._headers['Vary']).toBe('Accept');
  });

  it('does not log an error for an absent file (expected expired link)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = makeService({
      getFileStream: vi.fn().mockResolvedValue(null),
      isTransientStorageError: () => false,
    });
    const controller = new DownloadController(service as never);
    const req = { params: { key: 'expired-deck.apkg' } } as unknown as Request;
    const res = mockResponse();

    await controller.getFile(req, res, {} as never);

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('DownloadController.getAnonymousRecovery', () => {
  const token = '3f2b8c1e-9a4d-4e7f-8b21-5c6d7e8f9a0b';

  function recoveryRequest(
    params: Record<string, string>,
    cookies: Record<string, string> = { anon_id: 'anon-1' }
  ) {
    return { params, cookies } as unknown as Request;
  }

  function recoveryService(overrides: Record<string, unknown> = {}) {
    return {
      ...makeService(),
      getAnonymousRecoveryStream: vi
        .fn()
        .mockImplementation(async () => fakeApkgStream()),
      isMissingDownloadError: (e: unknown) =>
        (e as { name?: string })?.name?.includes('NoSuchKey') === true,
      isTransientStorageError: () => false,
      ...overrides,
    } as {
      getAnonymousRecoveryStream: Mock;
      [method: string]: unknown;
    };
  }

  it('streams the stored deck for the visitor that made it', async () => {
    const service = recoveryService();
    const controller = new DownloadController(service as never);
    const res = mockResponse();

    await controller.getAnonymousRecovery(
      recoveryRequest({ token }),
      res,
      {} as never
    );
    await res._done;

    expect(service.getAnonymousRecoveryStream).toHaveBeenCalledWith(
      'anon-1',
      token,
      {}
    );
    expect(Buffer.concat(res._chunks).toString()).toBe('fake-apkg');
    expect(res._headers['Content-Type']).toBe('application/octet-stream');
    expect(res._headers['Cache-Control']).toBe('private, no-store');
  });

  it('answers 400 for a token that is not a UUID', async () => {
    const service = recoveryService();
    const controller = new DownloadController(service as never);
    const res = mockResponse();

    await controller.getAnonymousRecovery(
      recoveryRequest({ token: '..%2Fheld%2Fx' }),
      res,
      {} as never
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(service.getAnonymousRecoveryStream).not.toHaveBeenCalled();
  });

  it('answers 404 without an anon_id cookie', async () => {
    const service = recoveryService();
    const controller = new DownloadController(service as never);
    const res = mockResponse();

    await controller.getAnonymousRecovery(
      recoveryRequest({ token }, {}),
      res,
      {} as never
    );

    expect(res.status).toHaveBeenCalledWith(404);
    expect(service.getAnonymousRecoveryStream).not.toHaveBeenCalled();
  });

  it('answers 404 when no deck was stored', async () => {
    const service = recoveryService({
      getAnonymousRecoveryStream: vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('gone'), { name: 'NoSuchKey' })
        ),
    });
    const controller = new DownloadController(service as never);
    const res = mockResponse();

    await controller.getAnonymousRecovery(
      recoveryRequest({ token }),
      res,
      {} as never
    );

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('answers 503 on a transient storage error', async () => {
    const service = recoveryService({
      getAnonymousRecoveryStream: vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('busy'), { name: 'SlowDown' })
        ),
      isTransientStorageError: () => true,
    });
    const controller = new DownloadController(service as never);
    const res = mockResponse();

    await controller.getAnonymousRecovery(
      recoveryRequest({ token }),
      res,
      {} as never
    );

    expect(res.status).toHaveBeenCalledWith(503);
  });
});

describe('DownloadController workspace routes and the download spool', () => {
  let workspaceBase: string;
  let originalWorkspaceBase: string | undefined;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'reserved-test-'));
    originalWorkspaceBase = process.env.WORKSPACE_BASE;
    process.env.WORKSPACE_BASE = workspaceBase;
    const spool = path.join(workspaceBase, 'download-spool');
    fs.mkdirSync(spool);
    fs.writeFileSync(path.join(spool, 'in-flight.apkg'), 'private deck');
  });

  afterEach(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    if (originalWorkspaceBase === undefined) {
      delete process.env.WORKSPACE_BASE;
    } else {
      process.env.WORKSPACE_BASE = originalWorkspaceBase;
    }
  });

  it.each(['getDownloadPage', 'getLocalFile', 'getBulkDownload'] as const)(
    '%s answers 404 for the spool folder',
    async (handler) => {
      const controller = new DownloadController(makeService() as never);
      const req = {
        params: { id: 'download-spool', filename: 'in-flight.apkg' },
      } as unknown as Request;
      const res = {
        send: vi.fn(),
        sendFile: vi.fn(),
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        end: vi.fn(),
      } as unknown as Response;

      await controller[handler](req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).not.toHaveBeenCalled();
      expect(res.sendFile).not.toHaveBeenCalled();
    }
  );
});

describe('DownloadController workspace id format', () => {
  it.each([
    'workspace-with-decks',
    'download-spool',
    '..',
    '123e4567-e89b-12d3-a456-42661417400',
    '123e4567-e89b-12d3-a456-4266141740000',
  ])('answers 404 for %s', async (id) => {
    const controller = new DownloadController(makeService() as never);
    const req = { params: { id } } as unknown as Request;
    const res = {
      send: vi.fn(),
      status: vi.fn().mockReturnThis(),
      end: vi.fn(),
    } as unknown as Response;

    await controller.getDownloadPage(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).not.toHaveBeenCalled();
  });
});

describe('DownloadController and the workspaces conversions create', () => {
  let workspaceBase: string;
  let originalWorkspaceBase: string | undefined;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'real-ws-test-'));
    originalWorkspaceBase = process.env.WORKSPACE_BASE;
    process.env.WORKSPACE_BASE = workspaceBase;
  });

  afterEach(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    if (originalWorkspaceBase === undefined) {
      delete process.env.WORKSPACE_BASE;
    } else {
      process.env.WORKSPACE_BASE = originalWorkspaceBase;
    }
  });

  it('serves a deck from a workspace the converter created', () => {
    const workspace = new Workspace(true, 'fs');
    fs.writeFileSync(path.join(workspace.location, 'one.apkg'), 'a');
    const controller = new DownloadController(makeService() as never);
    const req = {
      params: { id: workspace.id, filename: 'one.apkg' },
    } as unknown as Request;
    const res = {
      sendFile: vi.fn(),
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      end: vi.fn(),
    } as unknown as Response;

    controller.getLocalFile(req, res);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.sendFile).toHaveBeenCalledWith(
      path.join(workspace.location, 'one.apkg')
    );
  });
});
