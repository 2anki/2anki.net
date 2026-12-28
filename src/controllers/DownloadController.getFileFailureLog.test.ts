import { vi, type MockInstance } from 'vitest';
import { inspect } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import DownloadController from './DownloadController';
import type DownloadService from '../services/DownloadService';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

const CONSOLE_METHODS = ['debug', 'info', 'warn', 'error', 'log'] as const;

let consoleSpies: MockInstance[];

beforeEach(() => {
  consoleSpies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined)
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function loggedText(): string {
  return consoleSpies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => args.map((arg) => inspect(arg, { depth: 5 })).join(' '))
    .join('\n');
}

function failingService(error: Error): DownloadService {
  return {
    isValidKey: () => true,
    getFileStream: vi.fn(async () => {
      throw error;
    }),
    getFilename: vi.fn(async () => null),
    isMissingDownloadError: () => false,
    isTransientStorageError: () => false,
  } as unknown as DownloadService;
}

function recordingResponse(): Response {
  return {
    locals: { owner: 'test-owner' },
    headersSent: false,
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    redirect: vi.fn(),
  } as unknown as Response;
}

describe('DownloadController.getFile failure log', () => {
  it('logs a storage failure without the upload key it names', async () => {
    const key = `${randomUUID()}-deck.apkg`;
    const error = Object.assign(new Error(`could not read uploads/${key}`), {
      name: 'StorageReadError',
      code: 'EIO',
      Key: key,
    });
    const res = recordingResponse();

    await new DownloadController(failingService(error)).getFile(
      {
        params: { key },
        headers: { accept: 'application/json' },
      } as unknown as Request,
      res,
      {} as never
    );

    expect(loggedText()).not.toContain(key);
    expect(console.error).toHaveBeenCalledWith('Download failed', {
      name: 'StorageReadError',
      code: 'EIO',
    });
  });
});
