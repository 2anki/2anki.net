import { vi, type Mock } from 'vitest';
import {
  HtmlNestedTooDeeplyError,
  HtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';
import {
  CONVERSION_OUT_OF_MEMORY_REASON,
  HTML_NESTED_TOO_DEEPLY_REASON,
} from '../../usecases/jobs/jobFailureReason';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import express from 'express';
import multer from 'multer';

import ErrorHandler, { sendErrorResponse } from './ErrorHandler';
import { CLAUDE_REFUSAL_USER_MESSAGE } from '../../lib/claude/ClaudeService';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { UNMAPPED_NOTION_ERROR_MESSAGE } from '../../lib/notion/toNotionUploadError';
import { PythonExitError } from '../../lib/anki/buildPythonExitError';
import { EmailSendError } from '../../services/EmailService/sendMail';
import { DAMAGED_ZIP_MESSAGE } from '../../lib/zip/damagedZipMessage';
import { INCOMPLETE_ZIP_MESSAGE } from '../../lib/zip/zip';
import { RECOVERY_TOO_LARGE_MESSAGE } from '../../lib/zip/fallback/ZipRecoveryTooLargeError';
import {
  ZipDecompressedTooLargeError,
  ZipTextTooLargeError,
  ZipTooManyEntriesError,
} from '../../lib/zip/zipTooLargeErrors';
import {
  InvalidApkgError,
  UNREADABLE_APKG_MESSAGE,
} from '../../services/ApkgPreviewService/extractApkg';

const makeAPIResponseError = (
  code: string,
  status: number
): APIResponseError => {
  const err = Object.create(APIResponseError.prototype) as APIResponseError;
  Object.assign(err, { name: 'APIResponseError', message: code, code, status });
  return err;
};

const makeRequest = (): express.Request =>
  ({
    body: {},
    path: '/api/sample',
    method: 'POST',
    query: {},
    files: [],
  }) as unknown as express.Request;

interface FakeResponse {
  headersSent: boolean;
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
  set: Mock;
  status: Mock;
  send: Mock;
  json: Mock;
}

const makeResponse = (headersSent: boolean): FakeResponse => {
  const state: FakeResponse = {
    headersSent,
    statusCode: 200,
    headers: {},
    body: undefined,
  } as FakeResponse;

  state.set = vi.fn((name: string, value: string) => {
    if (state.headersSent) {
      throw Object.assign(
        new Error('Cannot set headers after they are sent to the client'),
        { code: 'ERR_HTTP_HEADERS_SENT' }
      );
    }
    state.headers[name] = value;
    return state;
  });

  state.status = vi.fn((code: number) => {
    if (state.headersSent) {
      throw Object.assign(
        new Error('Cannot set headers after they are sent to the client'),
        { code: 'ERR_HTTP_HEADERS_SENT' }
      );
    }
    state.statusCode = code;
    return state;
  });

  state.send = vi.fn((body: unknown) => {
    state.body = body;
    state.headersSent = true;
    return state;
  });

  state.json = vi.fn((body: unknown) => {
    state.body = body;
    state.headersSent = true;
    return state;
  });

  return state;
};

describe('ErrorHandler', () => {
  test('emits JSON with code=unknown and message for a plain error', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    await ErrorHandler(
      res as unknown as express.Response,
      req,
      new Error('something failed')
    );

    expect(res.statusCode).toBe(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'unknown', message: 'something failed' })
    );
  });

  test('answers an error rebuilt from the upload worker with the generic 500, never its stack', async () => {
    const res = makeResponse(false);
    const rebuilt = Object.assign(
      new Error("Cannot read properties of undefined (reading '0')"),
      { name: 'TypeError' }
    );
    rebuilt.stack =
      "TypeError: Cannot read properties of undefined (reading '0')\n" +
      '    at firstCell (/app/src/lib/parser/tables.ts:12:3)';

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      rebuilt
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
  });

  test('answers an exposed 4xx http-error with its own status', async () => {
    const res = makeResponse(false);
    const req = makeRequest();
    const rangeError = Object.assign(new Error('Range Not Satisfiable'), {
      name: 'RangeNotSatisfiableError',
      status: 416,
      statusCode: 416,
      expose: true,
    });

    await ErrorHandler(res as unknown as express.Response, req, rangeError);

    expect(res.statusCode).toBe(416);
    expect(res.json).toHaveBeenCalledWith({
      code: 'unknown',
      message: 'Range Not Satisfiable',
    });
  });

  test('keeps the generic 500 for an http-error that wraps a filesystem error', async () => {
    const res = makeResponse(false);
    const req = makeRequest();
    const missingFile = Object.assign(
      new Error("ENOENT: no such file or directory, stat '/srv/ws/x'"),
      { code: 'ENOENT', errno: -2, status: 404, statusCode: 404, expose: true }
    );

    await ErrorHandler(res as unknown as express.Response, req, missingFile);

    expect(res.statusCode).toBe(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'unknown' })
    );
    const body = (res.json as Mock).mock.calls[0][0] as { message: string };
    expect(body.message).not.toContain('/srv/ws');
  });

  test('emits code=invalid_markup for a PythonExitError with kind invalid-markup', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new PythonExitError('markup error', {
      kind: 'invalid-markup',
      rawOutput: 'UserWarning: ...',
      code: 1,
    });

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.statusCode).toBe(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'invalid_markup',
        message: 'markup error',
      })
    );
  });

  test('emits code=too_large for a PythonExitError with kind too-large', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new PythonExitError('too large', {
      kind: 'too-large',
      rawOutput: 'MemoryError',
      code: null,
    });

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'too_large' })
    );
  });

  test('emits code=malformed_notion for a PythonExitError with kind unsupported-data-source', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new PythonExitError('notion error', {
      kind: 'unsupported-data-source',
      rawOutput: "Unsupported 'data_source'!",
      code: 1,
    });

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'malformed_notion' })
    );
  });

  test('answers an unknown deck-builder crash as our fault, without its raw output', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new PythonExitError('generic message', {
      kind: 'unknown',
      rawOutput: 'KeyError: /workspace/123/deck.html exploded',
      code: 1,
    });

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.statusCode).toBe(500);
    expect(res.json).toHaveBeenCalledWith({
      code: 'deck_builder_crash',
      message: 'generic message',
    });
  });

  test('gives a declined upload its own code so the page can translate it', async () => {
    const res = makeResponse(false);
    const req = makeRequest();
    const err = Object.assign(new Error('Claude declined'), {
      name: 'ClaudeRefusalError',
    });

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.statusCode).toBe(400);
    expect(res.json).toHaveBeenCalledWith({
      code: 'claude_refusal',
      message: 'Claude declined',
    });
  });

  test('emits code=too_large for multer LIMIT_FILE_SIZE', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new multer.MulterError('LIMIT_FILE_SIZE');

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.statusCode).toBe(413);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'too_large',
        message: expect.stringContaining('100 MB'),
      })
    );
  });

  test('emits code=unsupported_format for multer LIMIT_UNEXPECTED_FILE', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new multer.MulterError('LIMIT_UNEXPECTED_FILE');

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.statusCode).toBe(415);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'unsupported_format',
        message: expect.stringContaining('.zip'),
      })
    );
  });

  test('emits code=unknown with multer message for other MulterErrors', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const err = new multer.MulterError('LIMIT_PART_COUNT');

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(res.statusCode).toBe(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'unknown' })
    );
  });

  test.each([
    [APIErrorCode.Unauthorized, 401, 'notion_unauthorized'],
    [APIErrorCode.ObjectNotFound, 404, 'notion_object_not_found'],
    [APIErrorCode.RateLimited, 429, 'notion_rate_limit'],
  ] as const)(
    'emits %s as status %i with code %s',
    async (apiCode, status, uploadCode) => {
      const res = makeResponse(false);
      const req = makeRequest();

      await ErrorHandler(
        res as unknown as express.Response,
        req,
        makeAPIResponseError(apiCode, status)
      );

      expect(res.statusCode).toBe(status);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: uploadCode })
      );
    }
  );

  test.each([
    [APIErrorCode.ConflictError, 409],
    [APIErrorCode.RestrictedResource, 403],
  ] as const)(
    'answers unmapped Notion %s with code=unknown and our copy, not Notion text',
    async (apiCode, status) => {
      const res = makeResponse(false);
      const req = makeRequest();

      await ErrorHandler(
        res as unknown as express.Response,
        req,
        makeAPIResponseError(apiCode, status)
      );

      expect(res.statusCode).toBe(400);
      expect(res.json).toHaveBeenCalledWith({
        code: 'unknown',
        message: UNMAPPED_NOTION_ERROR_MESSAGE,
      });
    }
  );

  test('does not log a stack for a malformed-JSON scanner probe, still returns 400', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();
    const probe = Object.assign(new SyntaxError('bad json'), {
      type: 'entity.parse.failed',
    });

    await ErrorHandler(res as unknown as express.Response, req, probe);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    errorSpy.mockRestore();
  });

  test('does not log a stack for an AnkiAppExportError, still returns 400', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();
    const err = new Error('No cards found in this AnkiApp export.');
    err.name = 'AnkiAppExportError';

    await ErrorHandler(res as unknown as express.Response, req, err);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'No cards found in this AnkiApp export.',
      })
    );
    errorSpy.mockRestore();
  });

  test('still logs a stack for a genuine server error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    await ErrorHandler(
      res as unknown as express.Response,
      req,
      new Error('database connection lost')
    );

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test('does not throw when headers have already been sent', async () => {
    const res = makeResponse(true);
    const req = makeRequest();

    await expect(
      ErrorHandler(
        res as unknown as express.Response,
        req,
        new Error('late failure')
      )
    ).resolves.toBeUndefined();

    expect(res.set).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  test.each(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError'])(
    'a %s rebuilt from the upload worker responds 500 with a generic body',
    async (name) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = makeResponse(false);
      const rebuilt = Object.assign(
        new Error("Cannot read properties of undefined (reading '0')"),
        { name }
      );

      await ErrorHandler(
        res as unknown as express.Response,
        makeRequest(),
        rebuilt
      );

      expect(res.statusCode).toBe(500);
      const body = res.body as { code: string; message: string };
      expect(body.message).not.toContain('reading');
      expect(body.message).toContain('support@2anki.net');
      errorSpy.mockRestore();
    }
  );

  test('a filesystem error rebuilt from the upload worker responds 500 without its path', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const rebuilt = Object.assign(
      new Error("ENOENT: no such file or directory, open '/srv/ws/x.html'"),
      { code: 'ENOENT', errno: -2 }
    );

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      rebuilt
    );

    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('/srv/ws');
    errorSpy.mockRestore();
  });

  test('a TypeError responds 500 with a generic body, not the internal message', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    await ErrorHandler(
      res as unknown as express.Response,
      req,
      new TypeError(
        "Cannot destructure property 'name' of 'req.body' as it is undefined."
      )
    );

    expect(res.statusCode).toBe(500);
    const body = res.body as { code: string; message: string };
    expect(body.code).toBe('unknown');
    expect(body.message).not.toContain('req.body');
    expect(body.message).toContain('support@2anki.net');
    errorSpy.mockRestore();
  });

  test.each([
    [
      'a SendGrid rejection',
      new EmailSendError(
        'Forbidden: The from address does not match a verified Sender Identity.',
        403
      ),
    ],
    [
      'a SendGrid connection reset',
      new EmailSendError('socket hang up', 'ECONNRESET'),
    ],
  ])(
    '%s responds 500 with a generic body, not the provider reason',
    async (_label, error) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = makeResponse(false);
      const req = makeRequest();

      await ErrorHandler(res as unknown as express.Response, req, error);

      expect(res.statusCode).toBe(500);
      const body = res.body as { code: string; message: string };
      expect(body.message).not.toContain(error.message);
      expect(body.message).toContain('support@2anki.net');
      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    }
  );

  test('a Knex pool error responds 500 with a generic body', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    await ErrorHandler(
      res as unknown as express.Response,
      req,
      new Error(
        'Knex: Timeout acquiring a connection. The pool is probably full.'
      )
    );

    expect(res.statusCode).toBe(500);
    const body = res.body as { code: string; message: string };
    expect(body.message).not.toContain('Knex');
    errorSpy.mockRestore();
  });

  test('a SQLSTATE-coded database error responds 500 with a generic body', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    const dbError = Object.assign(
      new Error('null value in column "user_id" violates not-null constraint'),
      { code: '23502' }
    );
    await ErrorHandler(res as unknown as express.Response, req, dbError);

    expect(res.statusCode).toBe(500);
    const body = res.body as { code: string; message: string };
    expect(body.message).not.toContain('user_id');
    errorSpy.mockRestore();
  });

  test.each([
    'Connection terminated unexpectedly',
    'Connection terminated',
    'Client has encountered a connection error and is not queryable',
    'Client was closed and is not queryable',
    'Query read timeout',
    'Unable to acquire a connection',
  ])(
    'a database error with no code (%s) responds 500 without the query text and is logged',
    async (driverMessage) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = makeResponse(false);
      const req = makeRequest();

      await ErrorHandler(
        res as unknown as express.Response,
        req,
        new Error(
          `select * from "users" where "email" = 'reader@example.com' - ${driverMessage}`
        )
      );

      expect(res.statusCode).toBe(500);
      expect(res.body).toEqual({
        code: 'unknown',
        message:
          'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
      });
      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    }
  );

  test('a database error with no code raised outside a query responds 500', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      new Error('Connection terminated unexpectedly')
    );

    expect(res.statusCode).toBe(500);
    errorSpy.mockRestore();
  });

  test('a deliberate message that only mentions a connection keeps its 400', async () => {
    const res = makeResponse(false);

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      new Error('Connection terminated unexpectedly while reading your notes')
    );

    expect(res.statusCode).toBe(400);
  });

  test('a database socket reset mid-query responds 500 without the query text and is logged', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const socketReset = Object.assign(
      new Error(
        `select * from "users" where "email" = 'reader@example.com' limit 1 - read ECONNRESET`
      ),
      { code: 'ECONNRESET', errno: -104 }
    );

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      socketReset
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test('a database socket reset seen while writing responds 500 without the query text', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const socketReset = Object.assign(
      new Error(
        `select * from "users" where "email" = 'reader@example.com' limit 1 - write ECONNRESET`
      ),
      { code: 'ECONNRESET', errno: -104 }
    );

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      socketReset
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
    expect(JSON.stringify(res.body)).not.toContain('select');
    errorSpy.mockRestore();
  });

  test('logs a database connection fault without the query or its bound values', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const socketReset = Object.assign(
      new Error(
        `select * from "users" where "email" = 'reader@example.com' limit 1 - write ECONNRESET`
      ),
      { code: 'ECONNRESET', errno: -104 }
    );

    await ErrorHandler(
      makeResponse(false) as unknown as express.Response,
      makeRequest(),
      socketReset
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('write ECONNRESET');
    expect(logged).not.toContain('reader@example.com');
    expect(logged).not.toContain('select');
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });

  test('logs a unique violation without the pg detail and keeps the error passed in intact', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const res = makeResponse(false);
    const detail = 'Key (email)=(reader@example.com) already exists.';
    const uniqueViolation = Object.assign(
      new Error(
        'insert into "users" ("email") values ($1) - duplicate key value violates unique constraint "users_email_unique"'
      ),
      { code: '23505', detail }
    );

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      uniqueViolation
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('users_email_unique');
    expect(logged).not.toContain('reader@example.com');
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
    expect(uniqueViolation.detail).toBe(detail);
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });

  test('logs an error without the connector deck id it names', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    await ErrorHandler(
      makeResponse(false) as unknown as express.Response,
      makeRequest(),
      new TypeError('Download failed for /api/mcp/decks/deck-secret-123')
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('/api/mcp/decks/<redacted>');
    expect(logged).not.toContain('deck-secret-123');
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });

  test('logs an error without the one-time token its message echoes', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

    await ErrorHandler(
      makeResponse(false) as unknown as express.Response,
      makeRequest(),
      new TypeError(`Lookup failed for /api/users/magic/${token}`)
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('Lookup failed for /api/users/magic/<redacted>');
    expect(logged).not.toContain(token);
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });

  test('logs an error without the Notion connect secret its message echoes', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const challenge = 'fAkEcHaLlEnGe0aB1cD2eF3';

    await ErrorHandler(
      makeResponse(false) as unknown as express.Response,
      makeRequest(),
      new TypeError(
        `Connect failed for /api/notion/get-notion-link?challenge=${challenge}`
      )
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('get-notion-link?challenge=<redacted>');
    expect(logged).not.toContain(challenge);
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });

  test('a database connection timeout responds 500 without the query text', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);

    await ErrorHandler(
      res as unknown as express.Response,
      makeRequest(),
      new Error(
        `select * from "users" where "email" = 'reader@example.com' - Connection terminated due to connection timeout`
      )
    );

    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('reader@example.com');
    errorSpy.mockRestore();
  });

  test.each(['read ECONNRESET', 'aborted'])(
    'a client abort (ECONNRESET, %s) stays quiet and keeps its 400',
    async (message) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = makeResponse(false);
      const abortError = Object.assign(new Error(message), {
        code: 'ECONNRESET',
        errno: -104,
      });

      await ErrorHandler(
        res as unknown as express.Response,
        makeRequest(),
        abortError
      );

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ code: 'unknown', message });
      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    }
  );

  test('a filesystem ENOENT error responds 500 without leaking the internal path', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    const fsError = Object.assign(
      new Error(
        "ENOENT: no such file or directory, open '/tmp/chat-deck-abc/deck.apkg'"
      ),
      { code: 'ENOENT', errno: -2 }
    );
    await ErrorHandler(res as unknown as express.Response, req, fsError);

    expect(res.statusCode).toBe(500);
    const body = res.body as { code: string; message: string };
    expect(body.message).not.toContain('/tmp/chat-deck-abc');
    errorSpy.mockRestore();
  });

  test('a Stripe access error responds 500 without echoing the key or permission', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    const stripeError = Object.assign(
      new Error(
        'Invalid API Key provided: sk_live_********************abcd (permission: subscription_read)'
      ),
      { name: 'StripeAuthenticationError', type: 'StripeAuthenticationError' }
    );
    await ErrorHandler(res as unknown as express.Response, req, stripeError);

    expect(res.statusCode).toBe(500);
    const body = res.body as { code: string; message: string };
    expect(body.code).toBe('unknown');
    expect(body.message).not.toContain('sk_live');
    expect(body.message).not.toContain('permission');
    expect(body.message).toContain('support@2anki.net');
    errorSpy.mockRestore();
  });

  test.each([
    ['content', 'Message is too long — shorten it and try again.'],
    [
      'user-instructions',
      'Part of this form is too long to send. Shorten it and try again.',
    ],
  ])(
    'an over-long %s field responds 413 with copy about that field',
    async (field, message) => {
      const res = makeResponse(false);
      const req = makeRequest();

      const fieldError = new multer.MulterError('LIMIT_FIELD_VALUE', field);
      await ErrorHandler(res as unknown as express.Response, req, fieldError);

      expect(res.statusCode).toBe(413);
      expect(res.body).toEqual({ code: 'unknown', message });
    }
  );

  test('a malformed-JSON body error keeps its 400 and message', async () => {
    const res = makeResponse(false);
    const req = makeRequest();

    const parseError = Object.assign(
      new SyntaxError('Unexpected token < in JSON at position 0'),
      { type: 'entity.parse.failed' }
    );
    await ErrorHandler(res as unknown as express.Response, req, parseError);

    expect(res.statusCode).toBe(400);
  });

  test('a 4xx HttpCodedError responds with its status, code, and message, quietly', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    await ErrorHandler(
      res as unknown as express.Response,
      req,
      new HttpCodedError('Mind map limit reached (3)', 402, 'mindmap_limit')
    );

    expect(res.statusCode).toBe(402);
    expect(res.body).toEqual({
      code: 'mindmap_limit',
      message: 'Mind map limit reached (3)',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test('a 5xx HttpCodedError keeps its status and message and is not quiet', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);
    const req = makeRequest();

    await ErrorHandler(
      res as unknown as express.Response,
      req,
      new HttpCodedError('Upstream export service unavailable', 503, 'upstream')
    );

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({
      code: 'upstream',
      message: 'Upstream export service unavailable',
    });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test('logs a server error with Stripe ids redacted', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const err = new Error("No such customer: 'cus_Qx1aBcD2eFgH3i'");

    await ErrorHandler(
      makeResponse(false) as unknown as express.Response,
      makeRequest(),
      err
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('No such customer');
    expect(logged).not.toContain('cus_Qx1aBcD2eFgH3i');
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });

  test('logs a server error with an encoded and an over-long Checkout Session id redacted', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const err = new Error(
      'Lookup failed for /login?redirect=%2Faccount%3Fsession_id%3Dcs_live_a1B2c3D4e5F6g7 and cs_test_a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5'
    );

    await ErrorHandler(
      makeResponse(false) as unknown as express.Response,
      makeRequest(),
      err
    );

    const logged = errorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain(
      'Lookup failed for /login?redirect=%2Faccount%3Fsession_id%3D<stripe_id> and <stripe_id>'
    );
    expect(logged).not.toContain('cs_live_');
    expect(logged).not.toContain('cs_test_');
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });
});

describe('sendErrorResponse', () => {
  test('answers a plain error the way ErrorHandler does, without logging it', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeResponse(false);

    sendErrorResponse(
      res as unknown as express.Response,
      new Error('This zip is already an Anki deck.')
    );

    const errorCalls = errorSpy.mock.calls.length;
    errorSpy.mockRestore();
    expect(errorCalls).toBe(0);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      code: 'unknown',
      message: 'This zip is already an Anki deck.',
    });
  });

  test('answers an unreadable deck that reaches it with what to do', () => {
    const res = makeResponse(false);

    sendErrorResponse(
      res as unknown as express.Response,
      new InvalidApkgError(UNREADABLE_APKG_MESSAGE)
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      code: 'unknown',
      message: UNREADABLE_APKG_MESSAGE,
    });
  });

  test('answers a declined conversion with its own copy, as the password retry route sends it here', () => {
    const res = makeResponse(false);
    const declined = Object.assign(new Error(CLAUDE_REFUSAL_USER_MESSAGE), {
      name: 'ClaudeRefusalError',
    });

    sendErrorResponse(res as unknown as express.Response, declined);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      code: 'claude_refusal',
      message: CLAUDE_REFUSAL_USER_MESSAGE,
    });
  });

  test.each([
    ['zip_damaged', DAMAGED_ZIP_MESSAGE],
    ['zip_incomplete', INCOMPLETE_ZIP_MESSAGE],
  ])(
    'answers a zip error rebuilt across the upload worker with code %s',
    (code, message) => {
      const res = makeResponse(false);
      const rebuilt = Object.assign(new Error(message), {
        name: 'IncompleteZipError',
      });

      sendErrorResponse(res as unknown as express.Response, rebuilt);

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ code, message });
    }
  );

  test('answers a refused zip recovery rebuilt across the upload worker with its own code', () => {
    const res = makeResponse(false);
    const rebuilt = Object.assign(new Error(RECOVERY_TOO_LARGE_MESSAGE), {
      name: 'ZipRecoveryTooLargeError',
    });

    sendErrorResponse(res as unknown as express.Response, rebuilt);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      code: 'zip_too_large',
      message: RECOVERY_TOO_LARGE_MESSAGE,
    });
  });

  test.each([
    new ZipTooManyEntriesError(200_000),
    new ZipDecompressedTooLargeError(4 * 1024 * 1024 * 1024),
    new ZipTextTooLargeError(1024 * 1024 * 1024),
  ])(
    'answers a zip over a ceiling, rebuilt across the upload worker, as too large: %s',
    (error) => {
      const res = makeResponse(false);
      const rebuilt = Object.assign(new Error(error.message), {
        name: error.name,
      });

      sendErrorResponse(res as unknown as express.Response, rebuilt);

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        code: 'zip_too_large',
        message: error.message,
      });
    }
  );

  test.each([
    [
      'nested too deeply',
      new HtmlNestedTooDeeplyError(),
      'nested_too_deeply',
      HTML_NESTED_TOO_DEEPLY_REASON,
    ],
    [
      'too large to parse',
      new HtmlTooLargeToParseError(),
      'too_large',
      CONVERSION_OUT_OF_MEMORY_REASON,
    ],
  ])(
    'answers HTML %s, rebuilt across the upload worker, with what to change',
    (_label, error, code, message) => {
      const res = makeResponse(false);
      const rebuilt = Object.assign(new Error(error.message), {
        name: error.name,
      });

      sendErrorResponse(res as unknown as express.Response, rebuilt);

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ code, message });
    }
  );

  test('keeps the generic 500 for an internal fault', () => {
    const res = makeResponse(false);
    const rebuilt = Object.assign(new Error('boom'), { name: 'TypeError' });

    sendErrorResponse(res as unknown as express.Response, rebuilt);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
  });
});
