import { vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { APIError } from '@anthropic-ai/sdk/core/error';
import type express from 'express';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../services/events/eventsSinkInstance', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { createAnthropicCardModelProvider } from '../../../lib/claude/providers/anthropicCardModel';
import { convertWithClaude, FileConversionError } from './claudeFileConversion';
import { isClaudeApiError } from '../../../lib/errors/claudeApiError';
import { INTERNAL_FAULT_MESSAGE } from '../../../lib/errors/internalFault';
import {
  rebuildTaskError,
  serializeTaskError,
} from '../../../lib/conversionChildProtocol';
import { sendErrorResponse } from '../../../routes/middleware/ErrorHandler';

const FAKE_ORG = 'org-fake-0000-workspace';
const FAKE_REQUEST_ID = 'req_011fakeprovider';

function clientRejectingWith(status: number): Anthropic {
  const stream = () => {
    const message = Promise.reject(
      APIError.generate(
        status,
        {
          type: 'error',
          error: {
            type: 'rate_limit_error',
            message: `Rate limit exceeded for organization ${FAKE_ORG}`,
          },
          request_id: FAKE_REQUEST_ID,
        },
        undefined,
        new Headers({ 'request-id': FAKE_REQUEST_ID })
      )
    );
    message.catch(() => undefined);
    return { finalMessage: () => message };
  };
  return { messages: { stream } } as unknown as Anthropic;
}

async function conversionFailure(status: number): Promise<Error> {
  const failure = await convertWithClaude(
    createAnthropicCardModelProvider(clientRejectingWith(status)),
    'sys',
    [{ type: 'text', text: 'a page of notes' }],
    { userId: null, anonymousPassId: null }
  ).then(
    () => null,
    (error: unknown) => error
  );
  if (!(failure instanceof Error)) {
    throw new Error('expected the conversion to fail');
  }
  return failure;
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

describe.each([429, 529])(
  'a file conversion while Claude answers %i',
  (status) => {
    it('marks the FileConversionError it wraps the SDK error in', async () => {
      const failure = await conversionFailure(status);

      expect(failure).toBeInstanceOf(FileConversionError);
      expect(isClaudeApiError(failure)).toBe(true);
    });

    it('answers the generic copy without the provider text after the worker hop', async () => {
      const failure = await conversionFailure(status);

      const { status: answered, body } = answer(
        rebuildTaskError(serializeTaskError(failure))
      );

      expect(answered).toBe(400);
      expect(body).toEqual({
        code: 'unknown',
        message: INTERNAL_FAULT_MESSAGE,
      });
      expect(JSON.stringify(body)).not.toContain(FAKE_ORG);
      expect(JSON.stringify(body)).not.toContain(FAKE_REQUEST_ID);
    });
  }
);

it('leaves a deliberate FileConversionError unmarked', async () => {
  const stream = () => ({
    finalMessage: () =>
      Promise.resolve({
        content: [{ type: 'text', text: 'half' }],
        stop_reason: 'max_tokens',
        model: 'claude-sonnet-5',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
  });
  const client = { messages: { stream } } as unknown as Anthropic;

  const failure = await convertWithClaude(
    createAnthropicCardModelProvider(client),
    'sys',
    [{ type: 'text', text: 'a page of notes' }],
    { userId: null, anonymousPassId: null }
  ).then(
    () => null,
    (error: unknown) => error
  );

  expect(failure).toBeInstanceOf(FileConversionError);
  expect(isClaudeApiError(failure)).toBe(false);
});
