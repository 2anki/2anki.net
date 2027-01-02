import { vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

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

vi.mock('../../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { aiBudgetEdge, resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { track } from '../../services/events/track';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import {
  GEMINI_API_ORIGIN,
  OUT_OF_CREDIT_402,
  createGeminiEdge,
  type GeminiEdge,
} from '../../test/fakes/geminiEdge';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../../test/fakes/zipPhotoReads';

const USER = 49;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) Q</summary><p>A</p></details></li></ul>\n```';

let gemini: GeminiEdge;
const anthropicRequests: string[] = [];

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(GEMINI_API_ORIGIN)) return gemini.fetch(url, init);
  anthropicRequests.push(url);
  return new Response('{}', { status: 500 });
}

function uploadZipOfQuizPhotos() {
  return getPackagesFromZip(
    zipSync(
      {
        'quiz-1.png': PNG_HEADER,
        'quiz-2.png': PNG_HEADER,
        'notes.md': strToU8('- What holds DNA?\n  - The nucleus\n'),
      },
      { level: 0 }
    ),
    true,
    new CardOption({
      'image-quiz-html-to-anki': 'true',
      'ai-provider': storedAiProviderChoices.get(USER) ?? 'anthropic',
    }),
    new Workspace(true, 'fs'),
    undefined,
    USER
  );
}

describe('a zip of image-quiz photos from an account that picked Gemini with the Gemini flag on', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-zip');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-gemini-zip');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_gemini' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'gemini');
    gemini = createGeminiEdge();
    gemini.answers.push({ text: IMAGE_QUIZ_HTML }, { text: IMAGE_QUIZ_HTML });
    anthropicRequests.length = 0;
    vi.mocked(track).mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('reads each photo through Gemini, unstored, and never through Anthropic', async () => {
    await uploadZipOfQuizPhotos();

    expect(anthropicRequests).toEqual([]);
    expect(gemini.requests).toHaveLength(2);
    expect(gemini.requests.every(({ body }) => body.store === false)).toBe(
      true
    );
  });

  it('records each photo read as gemini against the uploader without charging or reading a balance', async () => {
    await uploadZipOfQuizPhotos();

    const recorded = vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
    expect(recorded).toHaveLength(2);
    for (const [, payload] of recorded) {
      expect(payload).toMatchObject({
        userId: USER,
        anonymousPassId: null,
        props: {
          surface: 'zip_image_quiz',
          provider: 'gemini',
          billable: false,
        },
      });
    }
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('keeps every photo read Gemini refused counted, none given back', async () => {
    gemini.answers.splice(
      0,
      gemini.answers.length,
      OUT_OF_CREDIT_402,
      OUT_OF_CREDIT_402
    );

    await Promise.allSettled([uploadZipOfQuizPhotos()]);

    expect(gemini.requests).toHaveLength(zipPhotoReadEdge.reserved.length);
    expect(zipPhotoReadEdge.reserved.length).toBeGreaterThan(0);
    expect(zipPhotoReadEdge.released).toEqual([]);
  });
});
