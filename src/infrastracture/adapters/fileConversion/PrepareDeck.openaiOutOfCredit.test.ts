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
import { chunkHtmlByDetails } from '../../../lib/claude/ClaudeService';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type FakeOpenAIAnswer,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';
import { reservedCreditsFor } from '../../../lib/claude/aiCredits/inflightReservations';
import {
  AiProviderStoppedError,
  AiProviderUnavailableError,
} from '../../../lib/claude/providers/AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from '../../../lib/claude/providers/providerOutOfCreditAlert';
import {
  AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
  AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT,
} from '../../../lib/claude/aiCredits/uploadWarning';
import {
  aiFileFailedWarning,
  aiFileFailureReason,
} from '../../../lib/claude/aiFileFailure';
import { resolveUploadWarning } from '../../../services/UploadService';
import { track } from '../../../services/events/track';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../../lib/featureFlags/getFeatureFlag';

const USER = 53;
const SECTION = `<p>${'The kidney filters blood through its nephrons. '.repeat(300)}</p>`;
const LONG_HTML = `<h1>Kidney</h1>${SECTION}${SECTION}${SECTION}`;
const CHUNK_COUNT = chunkHtmlByDetails(LONG_HTML).length;
const SHORT_HTML = '<h1>Heart</h1><p>The heart has four chambers.</p>';

function deckReply(question: string): FakeOpenAIAnswer {
  return {
    text: JSON.stringify([
      { deck: 'Kidney', cards: [{ q: question, a: 'The nephron' }] },
    ]),
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

function refusedFromHereOn(): FakeOpenAIAnswer[] {
  return Array.from({ length: CHUNK_COUNT * 4 }, () => OUT_OF_CREDIT_429);
}

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

function claudeOn(): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'ai-provider': 'openai',
    'claude-ai-flashcards': 'true',
  });
}

function shownWarning(result: {
  warning?: string;
  failedFileWarnings?: string[];
}): string | null {
  return resolveUploadWarning(
    [
      ...(result.warning == null ? [] : [result.warning]),
      ...(result.failedFileWarnings ?? []),
    ],
    null
  );
}

describe('PrepareDeck: an OpenAI conversion that runs out of OpenAI credit partway', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  let openai: OpenAIEdge;

  function prepare(files: Array<{ name: string; html: string }>) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return PrepareDeck({
      name: files.length === 1 ? files[0].name : 'notes.zip',
      files: files.map(({ name, html }) => ({
        name,
        contents: Buffer.from(html),
      })),
      settings: claudeOn(),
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
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-prepare-deck');
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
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

  it('splits the long document into more than one chunk', () => {
    expect(CHUNK_COUNT).toBeGreaterThan(1);
  });

  it('ships the chunks written before credit ran out and says the deck covers only the first part', async () => {
    openai.answers.push(
      deckReply('What filters blood?'),
      ...refusedFromHereOn()
    );

    const result = await prepare([{ name: 'kidney.html', html: LONG_HTML }]);

    expect(result?.cardCount).toBe(1);
    expect(result?.warning).toBe(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE);
    expect(result?.failedFileWarnings).toEqual([
      aiFileFailedWarning('kidney.html', 'stopped_early'),
    ]);
    expect(shownWarning(result ?? {})).toBe(
      AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT
    );
    expect(usageRecorded()).toHaveLength(1);
    expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('ships the file converted before credit ran out in an upload of two files and says the deck is partial', async () => {
    openai.answers.push(
      deckReply('What filters blood?'),
      ...refusedFromHereOn()
    );

    const result = await prepare([
      { name: 'heart.html', html: SHORT_HTML },
      { name: 'kidney.html', html: SHORT_HTML.replace('Heart', 'Kidney') },
    ]);

    expect(result?.cardCount).toBe(1);
    expect(result?.warning).toBe(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE);
    expect(shownWarning(result ?? {})).toBe(
      AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT
    );
    expect(usageRecorded()).toHaveLength(1);
    expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
    expect(reservedCreditsFor(USER)).toBe(0);
  }, 60_000);

  it('answers a two-file upload with the billed file that made no cards, not the no-credits-used refusal, when OpenAI ran out on the other file', async () => {
    openai.answers.push(
      {
        text: JSON.stringify({ deck: 'Heart' }),
        usage: { input_tokens: 100, output_tokens: 20 },
      },
      ...refusedFromHereOn()
    );

    const outcome = await prepare([
      { name: 'heart.html', html: SHORT_HTML },
      { name: 'kidney.html', html: SHORT_HTML.replace('Heart', 'Kidney') },
    ]).then(
      () => null,
      (error: unknown) => error
    );

    expect(outcome).not.toBeInstanceOf(AiProviderUnavailableError);
    expect(outcome).not.toBeInstanceOf(AiProviderStoppedError);
    expect(aiFileFailureReason(outcome)).toBe('unreadable');
    expect(usageRecorded()).toHaveLength(1);
    expect(reservedCreditsFor(USER)).toBe(0);
  }, 60_000);

  it.each([
    ['one long file', [{ name: 'kidney.html', html: LONG_HTML }]],
    [
      'two files',
      [
        { name: 'heart.html', html: SHORT_HTML },
        { name: 'kidney.html', html: SHORT_HTML.replace('Heart', 'Kidney') },
      ],
    ],
  ])(
    'refuses %s with no cards and charges nothing when every request was refused',
    async (_label, files) => {
      openai.answers.push(...refusedFromHereOn());

      await expect(prepare(files)).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(usageRecorded()).toEqual([]);
      expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
      expect(reservedCreditsFor(USER)).toBe(0);
    },
    60_000
  );

  describe('image-quiz photos converted into one AI deck, as a zip with AI flashcards on', () => {
    const PNG_HEADER = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const IMAGE_QUIZ_HTML =
      '```html\n<ul class="toggle"><li><details><summary>1) What holds DNA?</summary><p>The nucleus</p></details></li></ul>\n```';

    function uploadTwoQuizPhotos() {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);
      return PrepareDeck({
        name: 'quizzes.zip',
        files: [
          { name: 'quiz-1.png', contents: PNG_HEADER },
          { name: 'quiz-2.png', contents: PNG_HEADER },
        ],
        settings: new CardOption({
          ...CardOption.LoadDefaultOptions(),
          'ai-provider': 'openai',
          'claude-ai-flashcards': 'true',
          'image-quiz-html-to-anki': 'true',
        }),
        noLimits: true,
        workspace,
        userId: USER,
      });
    }

    it('keeps the cards from the photo read before OpenAI ran out of credit and says the deck is partial', async () => {
      openai.answers.push(
        { text: IMAGE_QUIZ_HTML },
        OUT_OF_CREDIT_429,
        deckReply('What holds DNA?'),
        ...refusedFromHereOn()
      );

      const result = await uploadTwoQuizPhotos();

      expect(result?.cardCount).toBe(1);
      expect(result?.warning).toBe(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE);
      expect(result?.failedFileWarnings).toEqual([
        aiFileFailedWarning('quizzes.zip', 'stopped_early'),
      ]);
      expect(shownWarning(result ?? {})).toBe(
        AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT
      );
      expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
      expect(reservedCreditsFor(USER)).toBe(0);
    }, 60_000);

    it('refuses the upload when OpenAI refused every photo', async () => {
      openai.answers.push(...refusedFromHereOn());

      await expect(uploadTwoQuizPhotos()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);

      expect(reservedCreditsFor(USER)).toBe(0);
    }, 60_000);
  });
});
