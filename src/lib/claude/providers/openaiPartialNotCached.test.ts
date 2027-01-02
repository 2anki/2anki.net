import { vi } from 'vitest';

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

import { chunkHtmlByDetails, generateDeckInfo } from '../ClaudeService';
import type { DeckInfo } from '../ClaudeService';
import type { ConversionResultCacheStore } from '../conversionResultCache';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type FakeOpenAIAnswer,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 52;
const SECTION = `<p>${'The kidney filters blood through its nephrons. '.repeat(300)}</p>`;
const LONG_HTML = `<h1>Kidney</h1>${SECTION}${SECTION}${SECTION}`;
const CHUNK_COUNT = chunkHtmlByDetails(LONG_HTML).length;

function deckReply(question: string): FakeOpenAIAnswer {
  return {
    text: JSON.stringify([
      { deck: 'Kidney', cards: [{ q: question, a: 'The nephron' }] },
    ]),
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

let openai: OpenAIEdge;

function memoryCache() {
  const entries = new Map<string, DeckInfo[]>();
  const save = vi.fn(async (entry: { key: string; result: DeckInfo[] }) => {
    entries.set(entry.key, entry.result);
  });
  const store: ConversionResultCacheStore<DeckInfo[]> = {
    get: async (key) => entries.get(key),
    save,
  };
  return { store, save };
}

function convert(store: ConversionResultCacheStore<DeckInfo[]>) {
  return generateDeckInfo(
    LONG_HTML,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      userId: USER,
      agreedAiProvider: 'openai',
      onStoppedByProvider: () => undefined,
      conversionResultCache: store,
    }
  );
}

describe('the conversion cache after OpenAI stops a long document partway', () => {
  beforeAll(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        openai.fetch(input, init)
      )
    );
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-partial-cache');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_openai' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'openai');
    openai = createOpenAIEdge();
    email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    storedAiProviderChoices.delete(USER);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not cache the partial deck, so the next run asks OpenAI again and gets every chunk', async () => {
    const { store, save } = memoryCache();
    openai.answers.push(
      deckReply('What filters blood?'),
      ...Array.from({ length: CHUNK_COUNT * 2 }, () => OUT_OF_CREDIT_429)
    );

    const partial = await convert(store);

    expect(partial.flatMap((deck) => deck.cards)).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();

    openai = createOpenAIEdge();
    openai.answers.push(
      ...Array.from({ length: CHUNK_COUNT }, (_, i) =>
        deckReply(`Question ${i}`)
      )
    );

    const full = await convert(store);

    expect(openai.requests).toHaveLength(CHUNK_COUNT);
    expect(full.flatMap((deck) => deck.cards)).toHaveLength(CHUNK_COUNT);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
