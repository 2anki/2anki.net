import { vi, type Mock } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { makeErrorCaptureMiddleware } from './ErrorCaptureMiddleware';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';
import { FallbackErrorPayload } from '../../lib/errorFallback';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { PythonExitError } from '../../lib/anki/buildPythonExitError';
import { EmailSendError } from '../../services/EmailService/sendMail';

function makeRepository(
  existsResult = false
): IErrorEventRepository & { inserts: ErrorEventInsert[] } {
  const inserts: ErrorEventInsert[] = [];
  return {
    inserts,
    async insert(row: ErrorEventInsert) {
      inserts.push(row);
    },
    async existsWithinWindow() {
      return existsResult;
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

function makeReq(url = '/api/upload', remoteAddress = '127.0.0.1'): Request {
  return {
    originalUrl: url,
    headers: {},
    socket: { remoteAddress },
  } as unknown as Request;
}

function makeRes(owner?: number): Response {
  return { locals: { owner } } as unknown as Response;
}

function makeNext(): NextFunction & { receivedErr?: unknown } {
  const fn = vi.fn() as Mock & { receivedErr?: unknown };
  fn.mockImplementation((err?: unknown) => {
    fn.receivedErr = err;
  });
  return fn as unknown as NextFunction & { receivedErr?: unknown };
}

const testError = new Error('Database connection failed');

describe('makeErrorCaptureMiddleware', () => {
  it('calls next(err) so ErrorHandler still runs', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(), next);

    expect(next).toHaveBeenCalledWith(testError);
  });

  it('inserts a server error row into the repository', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    expect(repo.inserts[0].source).toBe('server');
    expect(repo.inserts[0].message).toBe(testError.message);
    expect(repo.inserts[0].url).toBe('/api/upload');
  });

  it('stores the request URL with a Checkout Session id redacted', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);

    await middleware(
      testError,
      makeReq('/api/checkout/receipt?session_id=cs_live_a1B2c3D4e5F6g7'),
      makeRes(),
      makeNext()
    );

    expect(repo.inserts[0].url).toBe(
      '/api/checkout/receipt?session_id=<stripe_id>'
    );
  });

  it.each([
    [
      'nested in an encoded return URL',
      '/login?redirect=%2Faccount%3Fcredits%3Dadded%26session_id%3Dcs_live_a1B2c3D4e5F6g7',
      '/login?redirect=%2Faccount%3Fcredits%3Dadded%26session_id%3D<stripe_id>',
    ],
    [
      'longer than 64 characters',
      '/api/checkout/receipt?session_id=cs_test_a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5a1B2c3D4e5',
      '/api/checkout/receipt?session_id=<stripe_id>',
    ],
  ])(
    'stores the request URL redacted when the Checkout Session id is %s',
    async (_shape, url, stored) => {
      const repo = makeRepository();
      const middleware = makeErrorCaptureMiddleware(repo);

      await middleware(testError, makeReq(url), makeRes(), makeNext());

      expect(repo.inserts[0].url).toBe(stored);
    }
  );

  it('stores Stripe object ids redacted in the message and stack', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const err = new Error("No such customer: 'cus_Qx1aBcD2eFgH3i'");

    await middleware(err, makeReq(), makeRes(), makeNext());

    expect(repo.inserts[0].message).toBe("No such customer: '<stripe_id>'");
    expect(repo.inserts[0].stack).not.toContain('cus_Qx1aBcD2eFgH3i');
  });

  it('stores a message and stack that echo a token path without the token', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const err = new Error(
      `Not found: /users/r/${token} from https://2anki.net/auth/magic?token=${token}`
    );

    await middleware(err, makeReq(), makeRes(), makeNext());

    expect(repo.inserts[0].message).toBe(
      'Not found: /users/r/<redacted> from https://2anki.net/auth/magic?token=<redacted>'
    );
    expect(repo.inserts[0].stack).toContain('/users/r/<redacted>');
    expect(JSON.stringify(repo.inserts[0])).not.toContain(token);
  });

  it('stores a message and stack that echo a Notion connect secret without it', async () => {
    const challenge = 'fAkEcHaLlEnGe0aB1cD2eF3';
    const state = 'fAkEsTaTe4gH5iJ6kL7mN8';
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const err = new Error(
      `Connect failed for /api/notion/get-notion-link?challenge=${challenge} and /api/notion/callback?state=native:${state}`
    );

    await middleware(err, makeReq(), makeRes(), makeNext());

    expect(repo.inserts[0].message).toBe(
      'Connect failed for /api/notion/get-notion-link?challenge=<redacted> and /api/notion/callback?state=native:<redacted>'
    );
    expect(repo.inserts[0].stack).toContain('?challenge=<redacted>');
    expect(JSON.stringify(repo.inserts[0])).not.toContain(challenge);
    expect(JSON.stringify(repo.inserts[0])).not.toContain(state);
  });

  it('writes the outage fallback payload without a token its message echoes', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
    const repo = makeRepository();
    repo.existsWithinWindow = async () => {
      throw new Error('db down');
    };
    const fallback: FallbackErrorPayload[] = [];
    const middleware = makeErrorCaptureMiddleware(repo, (payload) =>
      fallback.push(payload)
    );

    await middleware(
      new Error(`Request failed for /login?redirect=%2Fs%2F${token}`),
      makeReq(),
      makeRes(),
      makeNext()
    );

    expect(fallback[0].message).toBe(
      'Request failed for /login?redirect=%2Fs%2F<redacted>'
    );
    expect(JSON.stringify(fallback)).not.toContain(token);
  });

  it('stores a message with an ordinary URL byte for byte', async () => {
    const message =
      'Request failed for https://2anki.net/login?redirect=%2Fupload%3Fstep%3D2 with status 502';
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);

    await middleware(new Error(message), makeReq(), makeRes(), makeNext());

    expect(repo.inserts[0].message).toBe(message);
  });

  it('groups errors that differ only by a Stripe id under one hash', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);

    await middleware(
      new Error("No such customer: 'cus_AAA111'"),
      makeReq('/a', '10.0.0.1'),
      makeRes(),
      makeNext()
    );
    await middleware(
      new Error("No such customer: 'cus_BBB222'"),
      makeReq('/a', '10.0.0.2'),
      makeRes(),
      makeNext()
    );

    expect(repo.inserts[0].message_hash).toBe(repo.inserts[1].message_hash);
  });

  it('redacts Stripe ids in the outage fallback payload', async () => {
    const repo = makeRepository();
    repo.existsWithinWindow = async () => {
      throw new Error('db down');
    };
    const fallback = vi.fn();
    const middleware = makeErrorCaptureMiddleware(repo, fallback);

    await middleware(
      new Error("No such customer: 'cus_Qx1aBcD2eFgH3i'"),
      makeReq(),
      makeRes(),
      makeNext()
    );

    expect(fallback).toHaveBeenCalledWith(
      expect.objectContaining({ message: "No such customer: '<stripe_id>'" })
    );
    expect(JSON.stringify(fallback.mock.calls)).not.toContain(
      'cus_Qx1aBcD2eFgH3i'
    );
  });

  it('does not persist the raw IP address', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(
      testError,
      makeReq('/api/upload', '10.0.0.1'),
      makeRes(),
      next
    );

    expect(repo.inserts[0].ip_hash).not.toBe('10.0.0.1');
    expect(repo.inserts[0].ip_hash).toHaveLength(64);
  });

  it('skips the insert when a duplicate exists within the window', async () => {
    const repo = makeRepository(true);
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(testError);
  });

  it('captures user_id from res.locals.owner when present', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(42), next);

    expect(repo.inserts[0].user_id).toBe(42);
  });

  it('sets user_id to null when owner is absent', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(undefined), next);

    expect(repo.inserts[0].user_id).toBeNull();
  });

  it('stamps the release on inserted rows when provided', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo, undefined, 'abc1234');
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(), next);

    expect(repo.inserts[0].release).toBe('abc1234');
  });

  it('sets release to null when no release is provided', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(), next);

    expect(repo.inserts[0].release).toBeNull();
  });

  it('calls next(err) even when the repository throws', async () => {
    const brokenRepo: IErrorEventRepository = {
      async insert() {
        throw new Error('DB down');
      },
      async existsWithinWindow() {
        throw new Error('DB down');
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
    const middleware = makeErrorCaptureMiddleware(brokenRepo);
    const next = makeNext();

    await expect(
      middleware(testError, makeReq(), makeRes(), next)
    ).resolves.not.toThrow();

    expect(next).toHaveBeenCalledWith(testError);
  });

  it('captures scrubbed raw output in context for an unknown PythonExitError', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const err = new PythonExitError('generic message', {
      kind: 'unknown',
      rawOutput: `KeyError: /workspace/123/deck.html exploded\n${'y'.repeat(2000)}`,
      code: 1,
    });

    await middleware(err, makeReq(), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    const context = repo.inserts[0].context as Record<string, unknown>;
    expect(context.python_crash_kind).toBe('unknown');
    expect(context.python_exit_code).toBe(1);
    expect(context.python_raw_output).toMatch(/^KeyError: \[path\]\n/);
    expect((context.python_raw_output as string).length).toBeLessThanOrEqual(
      500
    );
    expect(next).toHaveBeenCalledWith(err);
  });

  it('redacts card text from an in-process crash that reaches capture unscrubbed', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const err = new PythonExitError('generic message', {
      kind: 'unknown',
      rawOutput:
        "ValueError: no back for {'Front': 'Who wrote the cell theory'}",
      code: 1,
    });

    await middleware(err, makeReq(), makeRes(), makeNext());

    const context = repo.inserts[0].context as Record<string, unknown>;
    expect(context.python_raw_output).toBe(
      "ValueError: no back for {'Front': [text]}"
    );
  });

  it('sets context to null for a classified PythonExitError', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const err = new PythonExitError('markup message', {
      kind: 'invalid-markup',
      rawOutput: 'UserWarning: Field contained the following invalid HTML tags',
      code: 1,
    });

    await middleware(err, makeReq(), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    expect(repo.inserts[0].context).toBeNull();
  });

  it('sets context to null for a plain Error', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(), next);

    expect(repo.inserts[0].context).toBeNull();
  });

  it('does not record a malformed-JSON body-parser error (scanner noise)', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const parseError = Object.assign(
      new SyntaxError('Unexpected token t in JSON at position 0'),
      {
        type: 'entity.parse.failed',
        status: 400,
        statusCode: 400,
        expose: true,
      }
    );

    await middleware(parseError, makeReq('/_bulk'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(parseError);
  });

  it('does not record a 4xx HttpCodedError (deliberate client fault)', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const codedError = new HttpCodedError(
      'Mind map limit reached (3)',
      402,
      'mindmap_limit'
    );

    await middleware(codedError, makeReq('/api/mindmaps'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(codedError);
  });

  it('does not record a 416 from a bad Range header on a static file', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const rangeError = Object.assign(new Error('Range Not Satisfiable'), {
      name: 'RangeNotSatisfiableError',
      status: 416,
      statusCode: 416,
      expose: true,
    });

    await middleware(
      rangeError,
      makeReq('/mascot/Notion%201.png'),
      makeRes(),
      next
    );

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(rangeError);
  });

  it.each([
    ['ECONNRESET', 'read ECONNRESET'],
    ['ECONNABORTED', 'aborted'],
    [403, 'Forbidden'],
  ])(
    'records an email send that failed with %s, which is our fault',
    async (code, message) => {
      const repo = makeRepository();
      const middleware = makeErrorCaptureMiddleware(repo);
      const next = makeNext();
      const emailError = new EmailSendError(message, code);

      await middleware(
        emailError,
        makeReq('/api/users/magic-link'),
        makeRes(),
        next
      );

      expect(repo.inserts).toHaveLength(1);
      expect(repo.inserts[0]).toMatchObject({
        source: 'server',
        message,
        url: '/api/users/magic-link',
      });
      expect(next).toHaveBeenCalledWith(emailError);
    }
  );

  it('still skips a limit error', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const limitError = new Error('You can only add 100 cards');

    await middleware(limitError, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(limitError);
  });

  it('records an email send whose SendGrid reason reads like a limit', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const emailError = new EmailSendError(
      'Too Many Requests: Your request has hit the limit',
      429
    );

    await middleware(
      emailError,
      makeReq('/api/users/magic-link'),
      makeRes(),
      next
    );

    expect(repo.inserts).toHaveLength(1);
    expect(next).toHaveBeenCalledWith(emailError);
  });

  it('still skips a client that dropped the connection (a plain ECONNRESET)', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const abortError = Object.assign(new Error('aborted'), {
      code: 'ECONNRESET',
    });

    await middleware(abortError, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(abortError);
  });

  it('records a database socket reset mid-query, which is our fault', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const socketReset = Object.assign(new Error('select 1 - read ECONNRESET'), {
      code: 'ECONNRESET',
      errno: -104,
    });

    await middleware(socketReset, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    expect(repo.inserts[0]).toMatchObject({
      source: 'server',
      url: '/api/upload',
    });
    expect(next).toHaveBeenCalledWith(socketReset);
  });

  it('records a database socket reset seen while writing, which is our fault', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const socketReset = Object.assign(
      new Error('select 1 - write ECONNRESET'),
      { code: 'ECONNRESET', errno: -104 }
    );

    await middleware(socketReset, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    expect(repo.inserts[0]).toMatchObject({
      source: 'server',
      url: '/api/upload',
    });
    expect(next).toHaveBeenCalledWith(socketReset);
  });

  it('stores only the fault of a database connection fault, not the query or its values', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const query = `select * from "users" where "email" = 'reader@example.com' limit 1 - write ECONNRESET`;
    const socketReset = Object.assign(new Error(query), {
      code: 'ECONNRESET',
      errno: -104,
    });

    await middleware(socketReset, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts[0].message).toBe('write ECONNRESET');
    expect(repo.inserts[0].stack).toContain('write ECONNRESET');
    expect(repo.inserts[0].stack).not.toContain('reader@example.com');
    expect(next).toHaveBeenCalledWith(socketReset);
    expect(socketReset.message).toBe(query);
  });

  it('stores a unique violation without the pg detail and passes the error on intact', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const detail = 'Key (email)=(reader@example.com) already exists.';
    const uniqueViolation = Object.assign(
      new Error(
        'insert into "users" ("email") values ($1) - duplicate key value violates unique constraint "users_email_unique"'
      ),
      { code: '23505', detail }
    );

    await middleware(uniqueViolation, makeReq(), makeRes(), next);

    expect(JSON.stringify(repo.inserts[0])).not.toContain('reader@example.com');
    expect(repo.inserts[0].message).toContain('users_email_unique');
    expect(next).toHaveBeenCalledWith(uniqueViolation);
    expect(uniqueViolation.detail).toBe(detail);
  });

  it('keeps the query out of the outage fallback payload', async () => {
    const repo = makeRepository();
    repo.existsWithinWindow = async () => {
      throw new Error('db down');
    };
    const fallback: FallbackErrorPayload[] = [];
    const middleware = makeErrorCaptureMiddleware(repo, (payload) =>
      fallback.push(payload)
    );
    const socketReset = new Error(
      `select * from "users" where "email" = 'reader@example.com' - Connection terminated unexpectedly`
    );

    await middleware(socketReset, makeReq(), makeRes(), makeNext());

    expect(fallback[0].message).toBe('Connection terminated unexpectedly');
    expect(fallback[0].stack).not.toContain('reader@example.com');
  });

  it('stores a connector deck id redacted in the message and stack', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const err = new Error('Download failed for /api/mcp/decks/deck-secret-123');

    await middleware(err, makeReq(), makeRes(), makeNext());

    expect(repo.inserts[0].message).toBe(
      'Download failed for /api/mcp/decks/<redacted>'
    );
    expect(repo.inserts[0].stack).toContain('/api/mcp/decks/<redacted>');
    expect(repo.inserts[0].stack).not.toContain('deck-secret-123');
  });

  it('still skips a client abort whose message is a bare read ECONNRESET', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const abortError = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
      errno: -104,
    });

    await middleware(abortError, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(abortError);
  });

  it('records a 5xx HttpCodedError', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const codedError = new HttpCodedError(
      'Upstream unavailable',
      503,
      'upstream'
    );

    await middleware(codedError, makeReq('/api/mindmaps'), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    expect(next).toHaveBeenCalledWith(codedError);
  });

  it('does not record a multer file-size limit error', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const limitError = Object.assign(new Error('File too large'), {
      code: 'LIMIT_FILE_SIZE',
      name: 'MulterError',
    });

    await middleware(limitError, makeReq('/api/apkg/pdf'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(limitError);
  });

  it('does not record an over-long form field multer error', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const fieldError = Object.assign(new Error('Field value too long'), {
      code: 'LIMIT_FIELD_VALUE',
      name: 'MulterError',
    });

    await middleware(fieldError, makeReq('/api/chat/message'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(fieldError);
  });

  it('does not record a client-abort error', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const abortError = new Error('Request aborted');

    await middleware(abortError, makeReq('/api/apkg/pdf'), makeRes(), next);

    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(abortError);
  });

  it('still records a genuine SyntaxError without the body-parser type tag', async () => {
    const repo = makeRepository();
    const middleware = makeErrorCaptureMiddleware(repo);
    const next = makeNext();
    const realError = new SyntaxError('thrown by our own code');

    await middleware(realError, makeReq('/api/upload'), makeRes(), next);

    expect(repo.inserts).toHaveLength(1);
    expect(next).toHaveBeenCalledWith(realError);
  });

  it('routes a Stripe access error to the reporter, not the generic recorder', async () => {
    const repo = makeRepository();
    const reporter = vi.fn().mockResolvedValue(undefined);
    const middleware = makeErrorCaptureMiddleware(
      repo,
      undefined,
      null,
      reporter
    );
    const next = makeNext();
    const stripeError = Object.assign(new Error('key lacks permission'), {
      type: 'StripePermissionError',
      statusCode: 403,
    });

    await middleware(
      stripeError,
      makeReq('/api/checkout/auto-sync'),
      makeRes(777),
      next
    );

    expect(reporter).toHaveBeenCalledTimes(1);
    expect(repo.inserts).toHaveLength(0);
    expect(next).toHaveBeenCalledWith(stripeError);
  });

  it('calls writeFallback with db-outage phase when the repository insert fails', async () => {
    const brokenRepo: IErrorEventRepository = {
      async insert() {
        throw new Error('DB down');
      },
      async existsWithinWindow() {
        throw new Error('DB down');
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
    const captured: FallbackErrorPayload[] = [];
    const writeFallback = (payload: FallbackErrorPayload) => {
      captured.push(payload);
    };
    const middleware = makeErrorCaptureMiddleware(brokenRepo, writeFallback);
    const next = makeNext();

    await middleware(testError, makeReq(), makeRes(), next);

    expect(captured).toHaveLength(1);
    expect(captured[0].phase).toBe('db-outage');
    expect(captured[0].source).toBe('server');
    expect(captured[0].message).toBe(testError.message);
    expect(next).toHaveBeenCalledWith(testError);
  });
});
