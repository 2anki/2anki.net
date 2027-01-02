import { vi } from 'vitest';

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
  RATE_LIMITED_429,
  createGeminiEdge,
  type GeminiEdge,
} from '../../../test/fakes/geminiEdge';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 49;
const HTML = `<p>${'The heart has four chambers. '.repeat(20)}</p>`;

let gemini: GeminiEdge;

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

async function uploadFailure(): Promise<unknown> {
  return settledWhileRunningTimers(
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
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-retry-budget');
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

describe('the production Gemini client under a lasting rate limit', () => {
  it('sends one chunk at most 6 requests: 2 chunk attempts of 3 provider attempts, none from the SDK', async () => {
    gemini.answers.push(...Array.from({ length: 40 }, () => RATE_LIMITED_429));

    const failure = await uploadFailure();

    expect(failure).toBeInstanceOf(Error);
    expect(gemini.requests).toHaveLength(6);
  });
});
