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

import { PROMPT_VERSION, generateDeckInfo } from '../ClaudeService';
import { buildConversionCacheKey } from '../conversionResultCache';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_402,
  createMistralEdge,
  type MistralEdge,
} from '../../../test/fakes/mistralEdge';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import { track } from '../../../services/events/track';
import {
  WIRE_HTML,
  makePdfPageDir,
  mistralWireSurfaces,
} from '../../../test/mistralWireSurfaces';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Biology', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);
const HTML = WIRE_HTML;

const USER = 56;
let pdfBaseDir: string;
let mistral: MistralEdge;
const anthropicRequests: string[] = [];

function flagsOn(...keys: string[]) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) => Promise.resolve(keys.includes(key) ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.mistral.ai/'))
    return mistral.fetch(url, init);
  anthropicRequests.push(url);
  return new Response('{}', { status: 500 });
}

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

const surfaces = mistralWireSurfaces(USER, () => pdfBaseDir);

describe('the card-writing calls of an account that picked Mistral', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
    pdfBaseDir = makePdfPageDir('provider-mistral-');
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test-wire');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-mistral-wire');
    flagsOn('ai_provider_mistral');
    storedAiProviderChoices.set(USER, 'mistral');
    mistral = createMistralEdge();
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
    '$name writes through Mistral, and records its usage as mistral',
    async (surface) => {
      mistral.answers.push(
        {
          text: COMPACT_DECK_REPLY,
          usage: {
            prompt_tokens: 120,
            cached_tokens: 20,
            completion_tokens: 40,
          },
        },
        { text: COMPACT_DECK_REPLY },
        { text: COMPACT_DECK_REPLY }
      );

      await Promise.allSettled([surface.run()]);

      expect(anthropicRequests).toEqual([]);
      expect(mistral.requests.length).toBeGreaterThan(0);
      expect(usageRecorded()[0]?.[1]).toMatchObject({
        userId: USER,
        props: {
          provider: 'mistral',
          model: expect.stringMatching(/^mistral-/),
          usage: {
            input_tokens: 100,
            output_tokens: 40,
            cache_read_input_tokens: 20,
          },
        },
      });
    }
  );

  it.each(surfaces)(
    '$name out of Mistral credit refuses, charges nothing, asks once and never falls back',
    async (surface) => {
      mistral.answers.push(OUT_OF_CREDIT_402, OUT_OF_CREDIT_402);

      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(mistral.requests).toHaveLength(1);
      expect(anthropicRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(usageRecorded()).toEqual([]);
      expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
      expect(email.sendOpsAlertEmail).toHaveBeenCalledWith(
        'ai-provider-out-of-credit',
        expect.any(String),
        '[2anki] mistral is out of API credit',
        expect.any(String)
      );
    }
  );

  it('emails ops once for two out-of-credit conversions in a row', async () => {
    mistral.answers.push(OUT_OF_CREDIT_402, OUT_OF_CREDIT_402);

    await Promise.allSettled([surfaces[0].run()]);
    await Promise.allSettled([surfaces[0].run()]);

    expect(mistral.requests).toHaveLength(2);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps a Mistral deck apart from the Anthropic deck in the conversion cache', async () => {
    mistral.answers.push({ text: COMPACT_DECK_REPLY });
    const cache = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
    };

    await generateDeckInfo(
      HTML,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        userId: USER,
        agreedAiProvider: 'mistral',
        conversionResultCache: cache,
      }
    );

    expect(cache.get).toHaveBeenCalledWith(
      buildConversionCacheKey({
        content: HTML,
        mediaFiles: [],
        provider: 'mistral',
        model: 'mistral-large-4-0',
        promptVersion: PROMPT_VERSION,
      })
    );
  });

  it('refuses before any request when the Mistral flag is off', async () => {
    flagsOn();

    await expect(surfaces[0].run()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(mistral.requests).toEqual([]);
    expect(anthropicRequests).toEqual([]);
  });
});
