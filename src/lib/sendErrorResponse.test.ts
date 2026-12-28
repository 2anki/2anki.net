import { vi, type Mock } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import { Response } from 'express';
import { inspect } from 'node:util';

import sendErrorResponse, {
  sendUnloggedErrorResponse,
} from './sendErrorResponse';

interface FakeResponse {
  statusCode: number;
  body: unknown;
  status: Mock;
  json: Mock;
  send: Mock;
}

const makeResponse = (): FakeResponse => {
  const state = { statusCode: 200, body: undefined } as FakeResponse;
  state.status = vi.fn((code: number) => {
    state.statusCode = code;
    return state;
  });
  state.json = vi.fn((body: unknown) => {
    state.body = body;
    return state;
  });
  state.send = vi.fn(() => state);
  return state;
};

const makeAPIResponseError = (
  code: string,
  status: number
): APIResponseError => {
  const err = Object.create(APIResponseError.prototype) as APIResponseError;
  Object.assign(err, {
    name: 'APIResponseError',
    message: 'API token is invalid.',
    code,
    status,
  });
  return err;
};

describe('sendErrorResponse', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [APIErrorCode.Unauthorized, 401, 'notion_unauthorized'],
    [APIErrorCode.ObjectNotFound, 404, 'notion_object_not_found'],
    [APIErrorCode.RateLimited, 429, 'notion_rate_limit'],
  ] as const)(
    'sends %s as status %i with code %s',
    (apiCode, status, uploadCode) => {
      const res = makeResponse();

      sendErrorResponse(
        makeAPIResponseError(apiCode, status),
        res as unknown as Response
      );

      expect(res.statusCode).toBe(status);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: uploadCode })
      );
    }
  );

  it('does not echo the Notion error message for mapped codes', () => {
    const res = makeResponse();

    sendErrorResponse(
      makeAPIResponseError(APIErrorCode.Unauthorized, 401),
      res as unknown as Response
    );

    expect((res.body as { message: string }).message).not.toContain(
      'API token is invalid'
    );
  });

  it.each([
    [APIErrorCode.ValidationError, 400],
    [APIErrorCode.RestrictedResource, 403],
    [APIErrorCode.ConflictError, 409],
    [APIErrorCode.InvalidRequest, 400],
  ] as const)(
    'answers unmapped %s with status %i and fixed copy, not Notion text',
    (apiCode, status) => {
      const res = makeResponse();

      sendErrorResponse(
        makeAPIResponseError(apiCode, status),
        res as unknown as Response
      );

      expect(res.statusCode).toBe(status);
      expect(res.json).toHaveBeenCalledWith({
        message:
          'Notion turned that request down. Check that the page is shared with the 2anki integration in Notion, then try again. If it keeps happening, email support@2anki.net.',
      });
    }
  );

  it('keeps the existing 500 shape for non-Notion errors', () => {
    const res = makeResponse();

    sendErrorResponse(new Error('boom'), res as unknown as Response);

    expect(res.statusCode).toBe(500);
    expect(res.json).toHaveBeenCalledWith({ message: 'Unknown error.' });
  });

  it.each([
    ['a dashed page id', '5d1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a4b'],
    ['an undashed page id', '5d1f2a3b4c5d4e6f8a7b9c0d1e2f3a4b'],
  ])(
    'logs a Notion error naming %s without it, keeping the class and code',
    (_label, pageId) => {
      const notionError = new APIResponseError({
        code: APIErrorCode.ObjectNotFound,
        status: 404,
        message: `Could not find page with ID: ${pageId}.`,
        headers: {},
        rawBodyText: `{"object":"error","message":"Could not find page with ID: ${pageId}."}`,
        additional_data: undefined,
        request_id: 'notion-req-1',
      });

      sendErrorResponse(notionError, makeResponse() as unknown as Response);

      const calls = (console.error as Mock).mock.calls;
      expect(calls).toEqual([
        [
          expect.objectContaining({
            name: 'APIResponseError',
            code: APIErrorCode.ObjectNotFound,
          }),
        ],
      ]);
      expect(inspect(calls, { depth: null })).not.toContain(pageId);
    }
  );

  it('logs a non-Notion error by its class and message', () => {
    sendErrorResponse(
      Object.assign(new Error('db down'), { code: 'ECONNREFUSED' }),
      makeResponse() as unknown as Response
    );

    expect((console.error as Mock).mock.calls).toEqual([
      [
        expect.objectContaining({
          name: 'Error',
          code: 'ECONNREFUSED',
          message: 'db down',
        }),
      ],
    ]);
  });

  it('logs an Unauthorized Notion error only by its code', () => {
    sendErrorResponse(
      makeAPIResponseError(APIErrorCode.Unauthorized, 401),
      makeResponse() as unknown as Response
    );

    expect((console.error as Mock).mock.calls).toEqual([]);
    expect((console.info as Mock).mock.calls).toEqual([
      ['[notion] expected user error', APIErrorCode.Unauthorized],
    ]);
  });

  it.each([
    ['an object with no prototype', () => Object.create(null)],
    [
      'an error whose message is not a string',
      () => Object.assign(new Error('x'), { message: 42 }),
    ],
    [
      'an error whose stack is not a string',
      () => Object.assign(new Error('x'), { stack: { frames: [] } }),
    ],
    [
      'a Notion error whose message is not a string',
      () =>
        Object.assign(makeAPIResponseError(APIErrorCode.ObjectNotFound, 404), {
          message: { text: 'odd' },
        }),
    ],
  ])(
    'sends the answer it sends without a log line for %s',
    (_case, makeError) => {
      const logged = makeResponse();
      const unlogged = makeResponse();

      sendErrorResponse(makeError(), logged as unknown as Response);
      sendUnloggedErrorResponse(makeError(), unlogged as unknown as Response);

      expect({ status: logged.statusCode, body: logged.body }).toEqual({
        status: unlogged.statusCode,
        body: unlogged.body,
      });
    }
  );

  it('keeps the mapped status of a Notion error whose message is not a string', () => {
    const res = makeResponse();

    sendErrorResponse(
      Object.assign(makeAPIResponseError(APIErrorCode.ObjectNotFound, 404), {
        message: { text: 'odd' },
      }),
      res as unknown as Response
    );

    expect(res.statusCode).toBe(404);
  });

  it('sends the same answer without a log line from sendUnloggedErrorResponse', () => {
    const res = makeResponse();

    sendUnloggedErrorResponse(
      makeAPIResponseError(APIErrorCode.ObjectNotFound, 404),
      res as unknown as Response
    );

    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ code: 'notion_object_not_found' });
    expect((console.error as Mock).mock.calls).toEqual([]);
    expect((console.info as Mock).mock.calls).toEqual([]);
  });
});
