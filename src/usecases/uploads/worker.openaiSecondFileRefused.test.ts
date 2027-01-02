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

import { runUploadGenerationInWorker } from './worker';
import { pinConversionTaskInput } from '../../lib/conversionTaskInput';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import type { UploadedFile } from '../../lib/storage/types';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../test/fakes/openaiEdge';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import { __resetProviderOutOfCreditAlertsForTests } from '../../lib/claude/providers/providerOutOfCreditAlert';
import { AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE } from '../../lib/claude/aiCredits/uploadWarning';
import { aiFileFailedWarning } from '../../lib/claude/aiFileFailure';
import { resolveUploadWarning } from '../../services/UploadService';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';

const USER = 63;
const HEART_HTML = '<h1>Heart</h1><p>The heart has four chambers.</p>';
const KIDNEY_HTML = '<h1>Kidney</h1><p>The kidney filters blood.</p>';

function htmlFile(originalname: string, html: string): UploadedFile {
  const buffer = Buffer.from(html);
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype: 'text/html',
    size: buffer.length,
    destination: '',
    filename: `stored-${originalname}`,
    path: '',
    key: `key-${originalname}`,
    buffer,
    stream: null as never,
  };
}

describe('two HTML files with AI flashcards on, from an account that picked OpenAI, when OpenAI refuses the second', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  const workspaces: Workspace[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  let heartAnswers: OpenAIEdge;
  let kidneyAnswers: OpenAIEdge;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        String(init?.body).includes('Kidney')
          ? kidneyAnswers.fetch(input, init)
          : heartAnswers.fetch(input, init)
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
    heartAnswers = createOpenAIEdge();
    kidneyAnswers = createOpenAIEdge();
    email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    storedAiProviderChoices.delete(USER);
    for (const cleanup of cleanups.splice(0)) await cleanup();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  it('keeps the first file cards and names the refused file among the files that made no cards', async () => {
    heartAnswers.answers.push({
      text: JSON.stringify([
        {
          deck: 'Heart',
          cards: [{ q: 'How many chambers?', a: 'Four' }],
        },
      ]),
      usage: { input_tokens: 100, output_tokens: 20 },
    });
    kidneyAnswers.answers.push(
      ...Array.from({ length: 20 }, () => OUT_OF_CREDIT_429)
    );
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const pinned = await pinConversionTaskInput({
      paying: true,
      files: [
        htmlFile('heart.html', HEART_HTML),
        htmlFile('kidney.html', KIDNEY_HTML),
      ],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'ai-provider': 'openai',
        'claude-ai-flashcards': 'true',
      }),
      workspace,
      enqueuedAt: 0,
      userId: USER,
    });
    cleanups.push(pinned.cleanup);

    const result = await runUploadGenerationInWorker(pinned.task);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1]);
    expect(result.warnings).toContain(
      aiFileFailedWarning('kidney.html', 'provider_unavailable')
    );
    expect(result.warnings).not.toContain(
      AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE
    );
    expect(result.warnings).not.toContain(
      aiFileFailedWarning('kidney.html', 'stopped_early')
    );
    expect(resolveUploadWarning(result.warnings, null)).toBe(
      'No cards from kidney.html: the AI provider you picked is not available right now, so pick another one on your account page and upload it again. The other files are in your deck.'
    );
    expect([
      ...new Set([...heartAnswers.hosts, ...kidneyAnswers.hosts]),
    ]).toEqual(['api.openai.com']);
    expect(reservedCreditsFor(USER)).toBe(0);
  }, 60_000);
});
