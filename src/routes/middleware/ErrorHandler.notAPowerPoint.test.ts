import type express from 'express';
import { describe, expect, it } from 'vitest';

import { NotAPowerPointFileError } from '../../infrastracture/adapters/fileConversion/ConvertPPTToPDF';
import { sendErrorResponse } from './ErrorHandler';

function makeResponse() {
  const res = {
    headersSent: false,
    statusCode: 200,
    body: undefined as unknown,
    set: () => res,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    send(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

describe('a file refused as not a PowerPoint on the upload request', () => {
  it('answers 400 with the not_a_powerpoint code and the export advice when the error is rebuilt across the upload worker', () => {
    const res = makeResponse();
    const refusal = new NotAPowerPointFileError();
    const rebuilt = Object.assign(new Error(refusal.message), {
      name: 'NotAPowerPointFileError',
    });

    sendErrorResponse(res as unknown as express.Response, rebuilt);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      code: 'not_a_powerpoint',
      message: refusal.message,
    });
  });
});
