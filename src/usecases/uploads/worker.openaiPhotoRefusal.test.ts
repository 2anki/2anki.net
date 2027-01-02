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

const USER = 57;
const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) What holds DNA?</summary><p>The nucleus</p></details></li></ul>\n```';

function photo(originalname: string): UploadedFile {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype: 'image/png',
    size: PNG_HEADER.length,
    destination: '',
    filename: `stored-${originalname}`,
    path: '',
    key: `key-${originalname}`,
    buffer: PNG_HEADER,
    stream: null as never,
  };
}

describe('loose image-quiz photos from an account that picked OpenAI, when OpenAI runs out of credit partway', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  const workspaces: Workspace[] = [];
  const cleanups: (() => Promise<void>)[] = [];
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
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-loose-photos');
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

  async function uploadTwoQuizPhotos() {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const pinned = await pinConversionTaskInput({
      paying: true,
      files: [photo('quiz-1.png'), photo('quiz-2.png')],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'ai-provider': 'openai',
        'image-quiz-html-to-anki': 'true',
      }),
      workspace,
      enqueuedAt: 0,
      userId: USER,
    });
    cleanups.push(pinned.cleanup);
    return runUploadGenerationInWorker(pinned.task);
  }

  it('keeps the cards from the photo read before the refusal and names the refused photo among the files that made no cards', async () => {
    openai.answers.push(
      { text: IMAGE_QUIZ_HTML },
      OUT_OF_CREDIT_429,
      OUT_OF_CREDIT_429
    );

    const result = await uploadTwoQuizPhotos();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1]);
    expect(result.warnings).toContain(
      aiFileFailedWarning('quiz-2.png', 'provider_unavailable')
    );
    expect(result.warnings).not.toContain(
      AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE
    );
    expect(result.warnings).not.toContain(
      aiFileFailedWarning('quiz-2.png', 'stopped_early')
    );
    expect(resolveUploadWarning(result.warnings, null)).toBe(
      'No cards from quiz-2.png: the AI provider you picked is not available right now, so pick another one on your account page and upload it again. The other files are in your deck.'
    );
    expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
    expect(reservedCreditsFor(USER)).toBe(0);
  }, 60_000);

  it('refuses the upload with the provider refusal when OpenAI refused every photo', async () => {
    openai.answers.push(
      OUT_OF_CREDIT_429,
      OUT_OF_CREDIT_429,
      OUT_OF_CREDIT_429,
      OUT_OF_CREDIT_429
    );

    const result = await uploadTwoQuizPhotos();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.name).toBe('AiProviderUnavailableError');
    expect([...new Set(openai.hosts)]).toEqual(['api.openai.com']);
    expect(reservedCreditsFor(USER)).toBe(0);
  }, 60_000);
});
