import { vi } from 'vitest';
import fs from 'node:fs';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => email,
}));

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

vi.mock(
  '../../data_layer/ConversionResultCacheRepository',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../../data_layer/ConversionResultCacheRepository')
      >();
    return { ...actual, getConversionResultCache: () => undefined };
  }
);

import { RetryPdfWithCredentialUseCase } from './RetryPdfWithCredentialUseCase';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../test/fakes/openaiEdge';
import { buildTextPdf } from '../../test/fakes/textPdf';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import { __resetProviderOutOfCreditAlertsForTests } from '../../lib/claude/providers/providerOutOfCreditAlert';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';

const USER = 65;

const LONG_NOTES = buildTextPdf(
  Array.from({ length: 10 }, (_, page) => ({
    lines: [
      `Chapter ${page + 1}`,
      ...Array.from(
        { length: 40 },
        (_, line) =>
          `Sentence ${line + 1} explains how the cell keeps its energy balance over the day.`
      ),
    ],
  }))
);

describe('retrying a locked PDF with AI flashcards on, from an account that picked OpenAI, when OpenAI runs out of credit partway', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  const workspaces: Workspace[] = [];
  let openai: OpenAIEdge;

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
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-second-file');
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
    email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    storedAiProviderChoices.delete(USER);
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  it('ships the partial deck and returns no partial-stop warning', async () => {
    openai.answers.push(
      {
        text: JSON.stringify([
          {
            deck: 'Notes',
            cards: [{ q: 'What keeps the energy balance?', a: 'The cell' }],
          },
        ]),
        usage: { input_tokens: 100, output_tokens: 20 },
      },
      ...Array.from({ length: 80 }, () => OUT_OF_CREDIT_429)
    );
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);

    const result = await new RetryPdfWithCredentialUseCase().execute(
      LONG_NOTES,
      'notes.pdf',
      'secret',
      true,
      new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'ai-provider': 'openai',
        'claude-ai-flashcards': 'true',
      }),
      workspace,
      USER
    );

    expect(openai.requests.length).toBeGreaterThan(1);
    expect(result).toMatchObject({ cardCount: 1, name: expect.any(String) });
    expect(Object.keys(result).sort()).toEqual(['apkg', 'cardCount', 'name']);
    expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
    expect(reservedCreditsFor(USER)).toBe(0);
  }, 60_000);
});
