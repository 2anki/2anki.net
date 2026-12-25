import crypto from 'node:crypto';
import { vi } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { makeErrorCaptureMiddleware } from './ErrorCaptureMiddleware';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';

const READER_EMAIL = 'reader@example.com';

function makeRepository(): IErrorEventRepository & {
  inserts: ErrorEventInsert[];
  checkedHashes: string[];
} {
  const inserts: ErrorEventInsert[] = [];
  const checkedHashes: string[] = [];
  return {
    inserts,
    checkedHashes,
    async insert(row: ErrorEventInsert) {
      inserts.push(row);
    },
    async existsWithinWindow(messageHash: string) {
      checkedHashes.push(messageHash);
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

function makeReq(): Request {
  return {
    originalUrl: '/api/upload',
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Request;
}

function makeRes(): Response {
  return { locals: {} } as unknown as Response;
}

async function captureErrorMentioningReader() {
  const error = new Error(`No account found for ${READER_EMAIL}`);
  error.stack = `Error: No account found for ${READER_EMAIL}\n    at lookup (/srv/app/users.ts:10:5)`;
  const repository = makeRepository();
  const middleware = makeErrorCaptureMiddleware(repository);

  await middleware(error, makeReq(), makeRes(), vi.fn() as NextFunction);

  return repository;
}

describe('makeErrorCaptureMiddleware email redaction', () => {
  it('stores the message with the address replaced by <email>', async () => {
    const { inserts } = await captureErrorMentioningReader();

    expect(inserts).toHaveLength(1);
    expect(inserts[0].message).toBe('No account found for <email>');
    expect(inserts[0].message).not.toContain(READER_EMAIL);
  });

  it('stores the stack with the address replaced by <email>', async () => {
    const { inserts } = await captureErrorMentioningReader();

    expect(inserts[0].stack).toContain('No account found for <email>');
    expect(inserts[0].stack).not.toContain(READER_EMAIL);
  });

  it('hashes the cleaned message, so groups never key on the address', async () => {
    const { inserts, checkedHashes } = await captureErrorMentioningReader();
    const cleanedHash = crypto
      .createHash('sha256')
      .update('No account found for <email>')
      .digest('hex');

    expect(inserts[0].message_hash).toBe(cleanedHash);
    expect(checkedHashes).toEqual([cleanedHash]);
  });
});
