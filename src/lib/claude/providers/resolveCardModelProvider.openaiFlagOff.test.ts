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
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';
import {
  makePdfPageDir,
  openaiWireSurfaces,
} from '../../../test/openaiWireSurfaces';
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
let openai: OpenAIEdge;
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
  if (url.startsWith('https://api.openai.com/')) return openai.fetch(url, init);
  anthropicRequests.push(url);
  return new Response('{}', { status: 500 });
}

const surfaces = openaiWireSurfaces(USER, () => pdfBaseDir);

describe('an account that stored OpenAI while the OpenAI flag is off', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
    pdfBaseDir = makePdfPageDir('provider-openai-flag-off-');
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-flag-off');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-openai-flag-off');
    noFlagIsOn();
    storedAiProviderChoices.set(USER, 'openai');
    openai = createOpenAIEdge();
    openai.answers.push(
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
    '$name is refused before any request reaches OpenAI or Anthropic',
    async (surface) => {
      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(openai.requests).toEqual([]);
      expect(anthropicRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(
        vi
          .mocked(track)
          .mock.calls.filter(([event]) => event === 'ai_usage_recorded')
      ).toEqual([]);
      expect(email.sendOpsAlertEmail).not.toHaveBeenCalled();
    }
  );

  it.each(surfaces)(
    '$name of the ops owner writes through OpenAI, unstored, and never through Anthropic',
    async (surface) => {
      storedAccountEmails.set(USER, OPS_OWNER_EMAIL);

      await Promise.allSettled([surface.run()]);

      expect(openai.requests.length).toBeGreaterThan(0);
      expect(openai.requests.every((body) => body.store === false)).toBe(true);
      expect(anthropicRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(
        vi
          .mocked(track)
          .mock.calls.find(([event]) => event === 'ai_usage_recorded')?.[1]
      ).toMatchObject({ userId: USER, props: { provider: 'openai' } });
    }
  );

  it.each(surfaces)(
    '$name of an account with another address is refused before any request',
    async (surface) => {
      storedAccountEmails.set(USER, 'learner@example.com');

      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(openai.requests).toEqual([]);
      expect(anthropicRequests).toEqual([]);
    }
  );
});
