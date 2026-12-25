import { vi } from 'vitest';
import type express from 'express';
import Database from 'better-sqlite3';
import { S3ServiceException } from '@aws-sdk/client-s3';

import { sendErrorResponse } from './ErrorHandler';
import { INTERNAL_FAULT_MESSAGE } from '../../lib/errors/internalFault';

const SECRET_BUCKET = 'secret-uploads-bucket';
const SECRET_TABLE = 'secret_table';

function awsAccessDenied(): Error {
  return new S3ServiceException({
    name: 'AccessDenied',
    $fault: 'client',
    $metadata: { httpStatusCode: 403, requestId: 'AWSREQ0000FAKE' },
    message: `User arn:aws:iam::000000000000:user/uploader is not authorized to access ${SECRET_BUCKET}`,
  });
}

function sqliteSyntaxError(): Error {
  const db = new Database(':memory:');
  try {
    db.prepare(`select * from ${SECRET_TABLE} where`).run();
  } catch (error) {
    return error as Error;
  } finally {
    db.close();
  }
  throw new Error('expected the statement to fail');
}

function answer(err: Error): { status: number; body: unknown } {
  const res = {
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  sendErrorResponse(res as unknown as express.Response, err);
  return {
    status: res.status.mock.calls[0]?.[0] as number,
    body: res.json.mock.calls[0]?.[0],
  };
}

describe('sendErrorResponse for a provider SDK fault', () => {
  it.each([
    ['an AWS SDK error', awsAccessDenied, SECRET_BUCKET],
    ['a SQLITE_ERROR', sqliteSyntaxError, SECRET_TABLE],
  ])('answers %s with 400 and the generic copy', (_case, makeError, secret) => {
    const { status, body } = answer(makeError());

    expect(status).toBe(400);
    expect(body).toEqual({ code: 'unknown', message: INTERNAL_FAULT_MESSAGE });
    expect(JSON.stringify(body)).not.toContain(secret);
  });

  it('builds the SQLite error the guard matches on', () => {
    expect(sqliteSyntaxError()).toMatchObject({ code: 'SQLITE_ERROR' });
  });
});
