import { vi } from 'vitest';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  GEMINI_API_ORIGIN,
  createGeminiEdge,
  type GeminiEdge,
} from '../../test/fakes/geminiEdge';
import { PhotoToFlashcardsUseCase } from './PhotoToFlashcardsUseCase';

const USER = 62;
const NO_CARDS = '[]';
const PHOTO_READ = JSON.stringify({
  seen: 'A diagram of a leaf.',
  extractedText: 'Leaf',
  nothingToStudy: true,
  options: [],
});

const photo = {
  imageBase64: Buffer.from('fake photo bytes').toString('base64'),
  mediaType: 'image/png' as const,
  deckName: 'Photo',
  owner: String(USER),
  consentedProvider: 'gemini' as const,
  isPaying: true,
  imageDimensions: { width: 200, height: 200 },
};

let gemini: GeminiEdge;
const elsewhere: string[] = [];

beforeEach(() => {
  resetAiBudgetEdge();
  elsewhere.length = 0;
  gemini = createGeminiEdge();
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(GEMINI_API_ORIGIN)) return gemini.fetch(url, init);
      elsewhere.push(url);
      return Promise.resolve(new Response('{}', { status: 500 }));
    })
  );
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-options-read');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_gemini' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
  storedAiProviderChoices.set(USER, 'gemini');
});

afterEach(() => {
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a Gemini photo that yields no cards and is read for its options', () => {
  it('sends both the card request and the options read to Gemini with store false', async () => {
    gemini.answers.push({ text: NO_CARDS }, { text: PHOTO_READ });

    const outcome = await new PhotoToFlashcardsUseCase().executeOrOfferChoices(
      photo
    );

    expect(outcome).toMatchObject({
      kind: 'needs_choice',
      choices: { seen: 'A diagram of a leaf.' },
    });
    expect(gemini.requests).toHaveLength(2);
    expect(gemini.requests.map((request) => request.body.store)).toEqual([
      false,
      false,
    ]);
    expect(elsewhere).toEqual([]);
  });
});
