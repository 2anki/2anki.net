import { vi } from 'vitest';
import type express from 'express';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => ({ sendOpsAlertEmail: vi.fn() }),
}));

vi.mock('../../../data_layer', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../../data_layer/createAiCreditReaders', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../../services/events/eventsSinkInstance', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { generateDeckInfo } from '../ClaudeService';
import { resetAiSpendClaims } from '../aiSpendGuard';
import { resetInflightReservations } from '../aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_402,
  createGeminiEdge,
  type FakeGeminiAnswer,
  type GeminiEdge,
} from '../../../test/fakes/geminiEdge';
import { INTERNAL_FAULT_MESSAGE } from '../../errors/internalFault';
import {
  rebuildTaskError,
  serializeTaskError,
} from '../../conversionChildProtocol';
import { sendErrorResponse } from '../../../routes/middleware/ErrorHandler';
import { PhotoToFlashcardsController } from '../../../controllers/PhotoToFlashcardsController';
import { PhotoToFlashcardsUseCase } from '../../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 47;
const FAKE_ORG = 'projects/000000000000-fakegeminiproject';
const UPSTREAM_TEXT = `Rate limit reached for gemini-3.8-flash in ${FAKE_ORG} on generate_content_requests.`;
const HTML = `<p>${'The heart has four chambers. '.repeat(20)}</p>`;
const PNG_BASE64 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452',
  'hex'
).toString('base64');

let gemini: GeminiEdge;

function everyCallAnswers(status: number, reason: string) {
  const answer: FakeGeminiAnswer = {
    status,
    error: { code: status, message: UPSTREAM_TEXT, status: reason },
  };
  gemini.answers.push(...Array.from({ length: 40 }, () => answer));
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

async function uploadFailure(): Promise<Error> {
  const failure = await settledWhileRunningTimers(
    generateDeckInfo(
      HTML,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { isPaying: true, userId: USER, agreedAiProvider: 'gemini' }
    ).then(
      () => null,
      (error: unknown) => error
    )
  );
  if (!(failure instanceof Error)) {
    throw new Error('expected the conversion to fail');
  }
  return failure;
}

function photoResponse() {
  const res = {
    locals: {
      owner: String(USER),
      subscriber: true,
      ai_provider: 'gemini',
      chat_consent_at: new Date('2026-12-01T00:00:00Z'),
    },
    headersSent: false,
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return res;
}

async function photoAnswer(): Promise<{ status: number; body: unknown }> {
  const res = photoResponse();
  const controller = new PhotoToFlashcardsController(
    new PhotoToFlashcardsUseCase()
  );
  const thrown = await settledWhileRunningTimers(
    controller
      .create(
        {
          body: {
            imageBase64: PNG_BASE64,
            mediaType: 'image/png',
            deckName: 'Photo',
            width: 200,
            height: 200,
          },
        } as express.Request,
        res as unknown as express.Response
      )
      .then(
        () => null,
        (error: unknown) => error
      )
  );
  if (thrown instanceof Error) return answer(thrown);
  return {
    status: res.status.mock.calls[0]?.[0] as number,
    body: res.json.mock.calls[0]?.[0],
  };
}

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) =>
      gemini.fetch(input, init)
    )
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  gemini = createGeminiEdge();
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
  __resetProviderOutOfCreditAlertsForTests();
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-fault');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_gemini' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
  storedAiProviderChoices.set(USER, 'gemini');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const faults = [
  { status: 429, reason: 'RESOURCE_EXHAUSTED' },
  { status: 400, reason: 'INVALID_ARGUMENT' },
  { status: 403, reason: 'PERMISSION_DENIED' },
  { status: 500, reason: 'INTERNAL' },
];

const genericAnswer = { code: 'unknown', message: INTERNAL_FAULT_MESSAGE };

describe.each(faults)(
  'Gemini answering $status on every call',
  ({ status, reason }) => {
    beforeEach(() => {
      everyCallAnswers(status, reason);
    });

    it('an upload answers the generic copy without the upstream text after the worker hop', async () => {
      const failure = await uploadFailure();

      const reply = answer(rebuildTaskError(serializeTaskError(failure)));

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(reply.body).toEqual(genericAnswer);
      expect(JSON.stringify(reply.body)).not.toContain(FAKE_ORG);
    });

    it('an upload answers the generic copy without the upstream text in process', async () => {
      const failure = await uploadFailure();

      expect(answer(failure).body).toEqual(genericAnswer);
    });

    it('photo to deck answers without the upstream text', async () => {
      const reply = await photoAnswer();

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(JSON.stringify(reply.body)).not.toContain(FAKE_ORG);
      expect(JSON.stringify(reply.body)).not.toContain('Rate limit reached');
    });
  }
);

describe.each([
  { status: 429, reason: 'RESOURCE_EXHAUSTED' },
  { status: 403, reason: 'PERMISSION_DENIED' },
])('photo to deck while Gemini answers $status', ({ status, reason }) => {
  it('answers 503 ai_unavailable, as for a Claude 403 or 429', async () => {
    everyCallAnswers(status, reason);

    const reply = await photoAnswer();

    expect(reply).toEqual({
      status: 503,
      body: {
        message:
          "Couldn't reach the AI that reads your photo. Try again in a few minutes.",
        code: 'ai_unavailable',
      },
    });
  });
});

describe('a Gemini stream that loses its connection', () => {
  it('answers an upload with the generic copy', async () => {
    gemini.answers.push(
      ...Array.from({ length: 10 }, () => ({
        text: UPSTREAM_TEXT,
        endsAfterFirstChunk: 'connection_lost' as const,
      }))
    );

    const failure = await uploadFailure();

    expect(answer(failure).body).toEqual(genericAnswer);
  });
});

describe('a Gemini stream that closes before the response finished', () => {
  it('fails the upload with the generic copy instead of shipping the cut text', async () => {
    gemini.answers.push(
      ...Array.from({ length: 10 }, () => ({
        text: '[{"deck":"Heart","cards":[{"q":"How many chambers?"',
        endsAfterFirstChunk: 'closed' as const,
      }))
    );

    const failure = await uploadFailure();

    expect(gemini.requests).toHaveLength(1);
    expect(answer(failure).body).toEqual(genericAnswer);
  });
});

describe('Gemini out of credit', () => {
  it('keeps the provider-unavailable answer on an upload', async () => {
    gemini.answers.push(OUT_OF_CREDIT_402);

    const failure = await uploadFailure();

    expect(answer(failure)).toMatchObject({
      status: 409,
      body: { code: 'ai_provider_unavailable' },
    });
  });
});
