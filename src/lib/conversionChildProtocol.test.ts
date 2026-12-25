import { APIError } from '@anthropic-ai/sdk/core/error';
import type express from 'express';
import { describe, expect, it, vi } from 'vitest';

import { INTERNAL_FAULT_MESSAGE } from './errors/internalFault';
import { sendErrorResponse } from '../routes/middleware/ErrorHandler';
import {
  MAX_SERIALIZED_ERROR_MESSAGE_CHARS,
  rebuildTaskError,
  serializeTaskError,
} from './conversionChildProtocol';

describe('task errors across the conversion child', () => {
  it('carries no details payload from any error', () => {
    const thirdParty = Object.assign(new Error('x'), {
      details: { token: 'secret-value' },
    });

    expect(serializeTaskError(thirdParty)).not.toHaveProperty('details');
    expect(serializeTaskError(new Error('plain'))).not.toHaveProperty(
      'details'
    );
  });

  it('brings the message, name, code and source format back on the parent side', () => {
    const thrown = Object.assign(new Error('no cards in this page'), {
      name: 'EmptyDeckError',
      code: 'empty_deck',
      sourceFormat: 'markdown',
    });

    const rebuilt = rebuildTaskError(serializeTaskError(thrown));

    expect(rebuilt).toBeInstanceOf(Error);
    expect(rebuilt).toMatchObject({
      message: 'no cards in this page',
      name: 'EmptyDeckError',
      code: 'empty_deck',
      sourceFormat: 'markdown',
    });
  });

  it('turns a thrown value that is not an error into a plain error', () => {
    const rebuilt = rebuildTaskError(serializeTaskError('disk full'));

    expect(rebuilt).toMatchObject({ message: 'disk full', name: 'Error' });
    expect(rebuilt).not.toHaveProperty('code');
  });

  it.each([
    ['an error', new Error('x'.repeat(5_000_000))],
    ['a thrown string', 'x'.repeat(5_000_000)],
  ])('caps the message of %s it sends to the parent', (_case, thrown) => {
    expect(serializeTaskError(thrown).message).toHaveLength(
      MAX_SERIALIZED_ERROR_MESSAGE_CHARS
    );
  });

  it('keeps a Claude API error hidden from the client after the round trip', () => {
    const claudeRefusal = APIError.generate(
      429,
      {
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: 'Rate limit for organization org-secret-workspace exceeded',
        },
      },
      undefined,
      new Headers({ 'request-id': 'req_011secret' })
    );
    const res = {
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };

    sendErrorResponse(
      res as unknown as express.Response,
      rebuildTaskError(serializeTaskError(claudeRefusal))
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      code: 'unknown',
      message: INTERNAL_FAULT_MESSAGE,
    });
  });
});
