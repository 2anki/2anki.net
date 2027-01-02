import { vi } from 'vitest';
import fs from 'node:fs';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => email,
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

import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
} from '../../../test/fakes/aiProviderChoices';
import {
  GEMINI_API_ORIGIN,
  createGeminiEdge,
  type GeminiEdge,
} from '../../../test/fakes/geminiEdge';
import {
  makePdfPageDir,
  geminiWireSurfaces,
} from '../../../test/geminiWireSurfaces';
import { OPS_OWNER_EMAIL } from '../../ops/opsOwner';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import { track } from '../../../services/events/track';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 48;
const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Biology', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);

let pdfBaseDir: string;
let gemini: GeminiEdge;
const anthropicRequests: string[] = [];

function noFlagIsOn() {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
}

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(GEMINI_API_ORIGIN)) return gemini.fetch(url, init);
  anthropicRequests.push(url);
  return new Response('{}', { status: 500 });
}

const surfaces = geminiWireSurfaces(USER, () => pdfBaseDir);

describe('the ops owner with Gemini stored while the Gemini flag is off', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
    pdfBaseDir = makePdfPageDir('provider-gemini-ops-owner-');
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-flag-off');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-gemini-flag-off');
    noFlagIsOn();
    storedAiProviderChoices.set(USER, 'gemini');
    gemini = createGeminiEdge();
    gemini.answers.push(
      { text: COMPACT_DECK_REPLY },
      { text: COMPACT_DECK_REPLY },
      { text: COMPACT_DECK_REPLY }
    );
    anthropicRequests.length = 0;
    vi.mocked(track).mockClear();
    email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    fs.rmSync(pdfBaseDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(surfaces)(
    '$name of the ops owner writes through Gemini, unstored, and never through Anthropic',
    async (surface) => {
      storedAccountEmails.set(USER, OPS_OWNER_EMAIL);

      await Promise.allSettled([surface.run()]);

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(
        gemini.requests.every((request) => request.body.store === false)
      ).toBe(true);
      expect(anthropicRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(
        vi
          .mocked(track)
          .mock.calls.find(([event]) => event === 'ai_usage_recorded')?.[1]
      ).toMatchObject({ userId: USER, props: { provider: 'gemini' } });
    }
  );

  it.each(surfaces)(
    '$name of an account with another address is refused before any request',
    async (surface) => {
      storedAccountEmails.set(USER, 'learner@example.com');

      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(gemini.requests).toEqual([]);
      expect(anthropicRequests).toEqual([]);
    }
  );
});
