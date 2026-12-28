import { vi } from 'vitest';
import type express from 'express';

const FAKE_ORG = 'org-fake-0000-workspace';
const FAKE_REQUEST_ID = 'req_011fakeprovider';

const edge = vi.hoisted(() => ({ status: 429, calls: 0 }));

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
      edge.status,
      {
        type: 'error',
        error: {
          type: edge.status === 429 ? 'rate_limit_error' : 'overloaded_error',
          message: `Number of request tokens has exceeded your rate limit for organization ${FAKE_ORG}`,
        },
        request_id: FAKE_REQUEST_ID,
      },
      undefined,
      new Headers({ 'request-id': FAKE_REQUEST_ID })
    );
  const stream = () => {
    edge.calls += 1;
    const message = Promise.reject(providerRejection());
    message.catch(() => undefined);
    return { on: () => undefined, finalMessage: () => message };
  };
  const create = () => {
    edge.calls += 1;
    return Promise.reject(providerRejection());
  };
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream, create } };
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

const ONE_CHUNK = `<p>${'The heart has four chambers. '.repeat(20)}</p>`;
const SEVERAL_CHUNKS =
  `<p>${'The heart has four chambers. '.repeat(10)}</p>`.repeat(
    Math.ceil((CHUNK_SIZE * 3.5) / 290)
  );

async function conversionFailure(html: string): Promise<Error> {
  const failure = await generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { isPaying: true, userId: 41 }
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  edge.calls = 0;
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

async function failedConversion(html: string): Promise<Error> {
  return settledWhileRunningTimers(conversionFailure(html));
}

describe.each([429, 529])(
  'a sync AI upload while Claude answers %i on every chunk',
  (status) => {
    beforeEach(() => {
      edge.status = status;
    });

    it.each([
      ['one chunk', ONE_CHUNK],
      ['several chunks', SEVERAL_CHUNKS],
    ])(
      'marks the error generateDeckInfo throws for %s',
      async (_case, html) => {
        const failure = await failedConversion(html);

        expect(edge.calls).toBeGreaterThan(0);
        expect(isClaudeApiError(failure)).toBe(true);
      }
    );

    it('answers the generic copy without the provider text after the worker hop', async () => {
      const failure = await failedConversion(SEVERAL_CHUNKS);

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

    it('answers the generic copy without the provider text in process', async () => {
      const failure = await failedConversion(ONE_CHUNK);

      const { body } = answer(failure);

      expect(body).toEqual({
        code: 'unknown',
        message: INTERNAL_FAULT_MESSAGE,
      });
    });
  }
);
