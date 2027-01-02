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
  createMistralEdge,
  type MistralEdge,
} from '../../test/fakes/mistralEdge';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../../test/fakes/zipPhotoReads';

const USER = 59;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) Q</summary><p>A</p></details></li></ul>\n```';

let mistral: MistralEdge;
const anthropicRequests: string[] = [];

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

describe('a zip of image-quiz photos from an account that picked Mistral with the Mistral flag on', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test-zip');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-mistral-zip');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_mistral' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'mistral');
    mistral = createMistralEdge();
    mistral.answers.push({ text: IMAGE_QUIZ_HTML }, { text: IMAGE_QUIZ_HTML });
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

  it('reads each photo through Mistral and never through Anthropic', async () => {
    await uploadZipOfQuizPhotos();

    expect(anthropicRequests).toEqual([]);
    expect(mistral.requests).toHaveLength(2);
    expect(
      mistral.requests.every((body) => body.model === 'mistral-large-4-0')
    ).toBe(true);
  });

  it('records each photo read as mistral against the uploader without charging or reading a balance', async () => {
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
          provider: 'mistral',
          billable: false,
        },
      });
    }
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
  });
});
