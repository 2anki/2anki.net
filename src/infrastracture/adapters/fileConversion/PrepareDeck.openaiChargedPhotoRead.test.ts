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

vi.mock(
  '../../../data_layer/ConversionResultCacheRepository',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../../../data_layer/ConversionResultCacheRepository')
      >();
    return { ...actual, getConversionResultCache: () => undefined };
  }
);

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type FakeOpenAIAnswer,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';
import { reservedCreditsFor } from '../../../lib/claude/aiCredits/inflightReservations';
import { AiProviderUnavailableError } from '../../../lib/claude/providers/AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from '../../../lib/claude/providers/providerOutOfCreditAlert';
import { AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE } from '../../../lib/claude/aiCredits/uploadWarning';
import { aiFileFailedWarning } from '../../../lib/claude/aiFileFailure';
import { track } from '../../../services/events/track';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../../lib/featureFlags/getFeatureFlag';

const USER = 61;
const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) What holds DNA?</summary><p>The nucleus</p></details></li></ul>\n```';

function refusedFromHereOn(): FakeOpenAIAnswer[] {
  return Array.from({ length: 40 }, () => OUT_OF_CREDIT_429);
}

function billableUsageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(
      ([event, payload]) =>
        event === 'ai_usage_recorded' &&
        (payload as { props?: { billable?: boolean } } | undefined)?.props
          ?.billable !== false
    );
}

async function outcomeOf<T>(
  run: Promise<T>
): Promise<{ result: T } | { error: unknown }> {
  try {
    return { result: await run };
  } catch (error) {
    return { error };
  }
}

describe('PrepareDeck: an image-quiz photo OpenAI read and charged, then OpenAI refuses the deck', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  let openai: OpenAIEdge;

  function uploadQuizPhotos(count: number) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return PrepareDeck({
      name: count === 1 ? 'quiz-1.png' : 'quizzes.zip',
      files: Array.from({ length: count }, (_, index) => ({
        name: `quiz-${index + 1}.png`,
        contents: PNG_HEADER,
      })),
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'claude-ai-flashcards': 'true',
        'image-quiz-html-to-anki': 'true',
      }),
      noLimits: true,
      workspace,
      userId: USER,
    });
  }

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        openai.fetch(input, init)
      )
    );
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-charged-photo');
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
    vi.restoreAllMocks();
    storedAiProviderChoices.delete(USER);
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  it.each([
    ['two photos, the second refused', 2, 'quizzes.zip'],
    ['one photo', 1, 'quiz-1.png'],
  ])(
    'never charges the read and then says no credits were used: %s',
    async (_label, count, uploadName) => {
      openai.answers.push({ text: IMAGE_QUIZ_HTML }, ...refusedFromHereOn());

      const outcome = await outcomeOf(uploadQuizPhotos(count));

      expect(billableUsageRecorded()).toHaveLength(1);
      expect('error' in outcome ? outcome.error : null).not.toBeInstanceOf(
        AiProviderUnavailableError
      );
      if ('error' in outcome) return;
      expect(outcome.result?.cardCount).toBe(1);
      expect(outcome.result?.warning).toBe(
        AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE
      );
      expect(outcome.result?.failedFileWarnings).toEqual([
        aiFileFailedWarning(uploadName, 'stopped_early'),
      ]);
      expect(reservedCreditsFor(USER)).toBe(0);
    },
    60_000
  );
});
