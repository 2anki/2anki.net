import { vi } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { makeErrorCaptureMiddleware } from './ErrorCaptureMiddleware';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';

const FAKE_TOKEN = 'f3c1a2b4-5d6e-4f70-8a9b-0c1d2e3f4a5b';

function makeRepository(): IErrorEventRepository & {
  inserts: ErrorEventInsert[];
} {
  const inserts: ErrorEventInsert[] = [];
  return {
    inserts,
    async insert(row: ErrorEventInsert) {
      inserts.push(row);
    },
    async existsWithinWindow() {
      return false;
    },
    async listGroups() {
      return [];
    },
    async countGroups() {
      return 0;
    },
    async latestSamples() {
      return [];
    },
    async resolveGroup() {},
    async reopenGroup() {},
  };
}

async function captureErrorOn(originalUrl: string) {
  const repository = makeRepository();
  const middleware = makeErrorCaptureMiddleware(repository);
  const req = {
    originalUrl,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Request;
  const res = { locals: {} } as unknown as Response;

  await middleware(
    new Error('download failed'),
    req,
    res,
    vi.fn() as NextFunction
  );

  return repository.inserts;
}

describe('makeErrorCaptureMiddleware with an encoded capability path', () => {
  it('stores the url without the token after an encoded download route', async () => {
    const inserts = await captureErrorOn(`/%64ownload/${FAKE_TOKEN}`);

    expect(inserts).toHaveLength(1);
    expect(inserts[0].url).toBe('/%64ownload/<redacted>');
  });

  it('stores an ordinary encoded path as it is', async () => {
    const inserts = await captureErrorOn('/%64ownloads/archive.zip');

    expect(inserts[0].url).toBe('/%64ownloads/archive.zip');
  });
});
