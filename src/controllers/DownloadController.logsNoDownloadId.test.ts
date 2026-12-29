import { vi, type MockInstance } from 'vitest';
import { inspect } from 'node:util';
import { once, type EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Request, Response } from 'express';
import DownloadController from './DownloadController';
import type DownloadService from '../services/DownloadService';
import { createZipArchive } from '../lib/archiver/createZipArchive';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/archiver/createZipArchive', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/archiver/createZipArchive')>();
  return { createZipArchive: vi.fn(actual.createZipArchive) };
});

const CONSOLE_METHODS = ['debug', 'info', 'warn', 'error', 'log'] as const;

let workspaceBase: string;
let consoleSpies: MockInstance[];

beforeEach(() => {
  workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-log-'));
  process.env.WORKSPACE_BASE = workspaceBase;
  consoleSpies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined)
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(workspaceBase, { recursive: true, force: true });
});

function loggedText(): string {
  return consoleSpies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => args.map((arg) => inspect(arg, { depth: 5 })).join(' '))
    .join('\n');
}

function service(): DownloadService {
  return {
    isValidKey: () => true,
    getFileStream: vi.fn(async () => ({
      body: Readable.from([Buffer.from('fake-apkg')]),
      contentLength: 9,
    })),
    getFilename: vi.fn(async () => null),
    isMissingDownloadError: () => false,
    isTransientStorageError: () => false,
  } as unknown as DownloadService;
}

function workspaceWithDeck(id: string): string {
  const workspace = path.join(workspaceBase, id);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'one.apkg'), 'a');
  return workspace;
}

async function realFsError(workspace: string): Promise<unknown> {
  return fs.promises
    .readdir(path.join(workspace, 'gone'))
    .then(() => new Error('expected readdir to fail'))
    .catch((error: unknown) => error);
}

function bufferingResponse(): Response {
  const sink = new Writable({
    write(_chunk, _enc, cb) {
      cb();
    },
  });
  return Object.assign(sink, {
    locals: { owner: 'test-owner' },
    headersSent: false,
    setHeader: vi.fn(),
    setTimeout: vi.fn(),
    status: vi.fn().mockReturnThis(),
    send: vi.fn(),
    json: vi.fn().mockReturnThis(),
    redirect: vi.fn(),
    destroy: vi.fn(),
  }) as unknown as Response;
}

describe('DownloadController keeps download ids out of the server log', () => {
  it('logs no upload key when a stored deck is downloaded', async () => {
    const key = `${randomUUID()}-deck.apkg`;
    const res = bufferingResponse();

    await new DownloadController(service()).getFile(
      { params: { key } } as unknown as Request,
      res,
      {} as never
    );
    await once(res as unknown as Writable, 'finish');

    expect(loggedText()).not.toContain(key);
  });

  it('logs the abandoned bulk download without its id', async () => {
    const id = randomUUID();
    workspaceWithDeck(id);
    const sink = new Writable({
      write() {
        sink.emit('close');
      },
    });
    const res = Object.assign(sink, {
      headersSent: false,
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
    }) as unknown as Response;

    await new DownloadController(service()).getBulkDownload(
      { params: { id } } as unknown as Request,
      res
    );

    expect(console.info).toHaveBeenCalledWith('Bulk download abandoned');
    expect(loggedText()).not.toContain(id);
  });

  it('logs a failed bulk download without the workspace path', async () => {
    const id = randomUUID();
    const workspace = workspaceWithDeck(id);
    const fsError = await realFsError(workspace);
    vi.spyOn(fs.promises, 'readdir').mockRejectedValueOnce(fsError);
    const res = bufferingResponse();

    await new DownloadController(service()).getBulkDownload(
      { params: { id } } as unknown as Request,
      res
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(console.error).toHaveBeenCalledWith('Bulk download failed', {
      name: 'Error',
      code: 'ENOENT',
    });
    expect(loggedText()).not.toContain(id);
  });

  it('logs a zip failure without the deck file path', async () => {
    const id = randomUUID();
    const workspace = workspaceWithDeck(id);
    const fsError = await realFsError(workspace);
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
        zipModule.emit('error', fsError);
        return settled;
      };
      return archive;
    });
    const res = bufferingResponse();

    await new DownloadController(service()).getBulkDownload(
      { params: { id } } as unknown as Request,
      res
    );

    expect(console.error).toHaveBeenCalledWith('Archive error', {
      name: 'Error',
      code: 'ENOENT',
    });
    expect(loggedText()).not.toContain(id);
  });

  it('logs an unreadable download page without the workspace path', async () => {
    const id = randomUUID();
    const workspace = workspaceWithDeck(id);
    const fsError = await realFsError(workspace);
    vi.spyOn(fs.promises, 'readdir').mockRejectedValueOnce(fsError);
    const res = bufferingResponse();

    await new DownloadController(service()).getDownloadPage(
      { params: { id } } as unknown as Request,
      res
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(console.error).toHaveBeenCalledWith('Download page read failed', {
      name: 'Error',
      code: 'ENOENT',
    });
    expect(loggedText()).not.toContain(id);
  });
});
