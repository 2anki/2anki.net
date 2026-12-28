import { vi } from 'vitest';
import type express from 'express';

const FAKE_ORG = 'org-fake-1111-workspace';
const FAKE_REQUEST_ID = 'req_022fakeprovider';

const edge = vi.hoisted(() => ({ calls: 0, refusals: 0 }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  const { APIError } = await vi.importActual<
    typeof import('@anthropic-ai/sdk/core/error')
  >('@anthropic-ai/sdk/core/error');
  const providerRejection = () =>
    APIError.generate(
      429,
      {
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: `Number of request tokens has exceeded your rate limit for organization ${FAKE_ORG}`,
        },
        request_id: FAKE_REQUEST_ID,
      },
      undefined,
      new Headers({ 'request-id': FAKE_REQUEST_ID })
    );
  const refusal = {
    id: 'msg_fake_refusal',
    type: 'message',
    role: 'assistant',
    model: 'claude-fake',
    stop_reason: 'refusal',
    content: [{ type: 'text', text: '' }],
    usage: { input_tokens: 10, output_tokens: 0 },
  };
  const answer = () => {
    edge.calls += 1;
    if (edge.calls === 1) {
      edge.refusals += 1;
      return Promise.resolve(refusal);
    }
    const message = Promise.reject(providerRejection());
    message.catch(() => undefined);
    return message;
  };
  const stream = () => {
    const message = answer();
    return { on: () => undefined, finalMessage: () => message };
  };
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream, create: answer } };
    }),
  };
});

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { CHUNK_SIZE, generateDeckInfo } from './ClaudeService';
import { resetAiSpendClaims } from './aiSpendGuard';
import { resetInflightReservations } from './aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { isClaudeApiError } from '../errors/claudeApiError';
import { INTERNAL_FAULT_MESSAGE } from '../errors/internalFault';
import {
  rebuildTaskError,
  serializeTaskError,
} from '../conversionChildProtocol';
import { sendErrorResponse } from '../../routes/middleware/ErrorHandler';

const SEVERAL_CHUNKS =
  `<p>${'The heart has four chambers. '.repeat(10)}</p>`.repeat(
    Math.ceil((CHUNK_SIZE * 3.5) / 290)
  );

async function settledWhileRunningTimers<T>(pending: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = pending.finally(() => {
    settled = true;
  });
  while (!settled) {
    await vi.runAllTimersAsync();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

async function failedConversion(): Promise<Error> {
  const pending = generateDeckInfo(
    SEVERAL_CHUNKS,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { isPaying: true, userId: 42 }
  ).then(
    () => null,
    (error: unknown) => error
  );
  const failure = await settledWhileRunningTimers(pending);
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  edge.calls = 0;
  edge.refusals = 0;
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a sync AI upload where Claude refuses one chunk and answers 429 on the rest', () => {
  it('marks the failure shown instead of the refusal', async () => {
    const failure = await failedConversion();

    expect(edge.refusals).toBe(1);
    expect(edge.calls).toBeGreaterThan(1);
    expect(isClaudeApiError(failure)).toBe(true);
  });

  it('answers the generic copy without the provider text after the worker hop', async () => {
    const failure = await failedConversion();

    const { status, body } = answer(
      rebuildTaskError(serializeTaskError(failure))
    );

    expect(status).toBe(400);
    expect(body).toEqual({ code: 'unknown', message: INTERNAL_FAULT_MESSAGE });
    expect(JSON.stringify(body)).not.toContain(FAKE_ORG);
    expect(JSON.stringify(body)).not.toContain(FAKE_REQUEST_ID);
  });
});
