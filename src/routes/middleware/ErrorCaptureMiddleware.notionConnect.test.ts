import { vi, type Mock } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { makeErrorCaptureMiddleware } from './ErrorCaptureMiddleware';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';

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

function makeReq(url: string): Request {
  return {
    originalUrl: url,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Request;
}

function makeRes(): Response {
  return { locals: {} } as unknown as Response;
}

function makeNext(): NextFunction {
  return vi.fn() as Mock as unknown as NextFunction;
}

const NATIVE_SECRET = 'aB3_-cD4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4yZ5a6';
const testError = new Error('Database connection failed');

describe('makeErrorCaptureMiddleware on the native Notion connect URLs', () => {
  it.each([
    [
      'the Notion callback with a native state',
      `/api/notion/connect?code=abc&state=native:${NATIVE_SECRET}`,
      '/api/notion/connect?code=<redacted>&state=native:<redacted>',
    ],
    [
      'a magic link lookup',
      `/api/users/magic/${NATIVE_SECRET}`,
      '/api/users/magic/<redacted>',
    ],
    [
      'a subscription claim link',
      `/account/claim?token=${NATIVE_SECRET}&kind=pass`,
      '/account/claim?token=<redacted>&kind=pass',
    ],
    [
      'a shared deck lookup',
      `/api/shares/${NATIVE_SECRET}/cards`,
      '/api/shares/<redacted>/cards',
    ],
    [
      'the app asking for the link with its challenge',
      `/api/notion/get-notion-link?client=native&challenge=${NATIVE_SECRET}`,
      '/api/notion/get-notion-link?client=native&challenge=<redacted>',
    ],
    [
      "the connector's deck download link",
      '/api/mcp/decks/aB3_-cD4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4yZ5a6/download',
      '/api/mcp/decks/<redacted>/download',
    ],
    [
      'a password nested in a return address encoded twice',
      `/login?redirect=%252Fupload%2526password%253D${NATIVE_SECRET}`,
      '/login?redirect=%252Fupload%2526password%253D<redacted>',
    ],
  ])(
    'stores the request URL without the secret for %s',
    async (_shape, url, stored) => {
      const repo = makeRepository();
      const middleware = makeErrorCaptureMiddleware(repo);

      await middleware(testError, makeReq(url), makeRes(), makeNext());

      expect(repo.inserts[0].url).toBe(stored);
      expect(repo.inserts[0].url).not.toContain(NATIVE_SECRET);
    }
  );

  it('stores the message and stack without a token in escaped JSON', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const error = new Error(
      `Upstream said {"error":"{\\"access_token\\":\\"${NATIVE_SECRET}\\"}"}`
    );

    await middleware(error, makeReq('/api/upload'), makeRes(), makeNext());

    expect(repo.inserts[0].message).toBe(
      'Upstream said {"error":"{\\"access_token\\":\\"<redacted>\\"}"}'
    );
    expect(repo.inserts[0].stack).not.toContain(NATIVE_SECRET);
  });
});
