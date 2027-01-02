import { vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));
const recoveredArchive = vi.hoisted(() => vi.fn());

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

vi.mock('../../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

vi.mock('../../lib/zip/fallback/decompress', () => ({
  decompress: recoveredArchive,
}));

vi.mock('../../lib/anki/CardGenerator', () => ({
  default: class {
    runBatch(entries: Array<{ output: string }>): Promise<string[]> {
      return Promise.resolve(entries.map((entry) => entry.output));
    }
  },
}));

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../test/fakes/openaiEdge';
import { __resetProviderOutOfCreditAlertsForTests } from '../../lib/claude/providers/providerOutOfCreditAlert';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { resetZipPhotoReadEdge } from '../../test/fakes/zipPhotoReads';
import { AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE } from '../../lib/claude/aiCredits/uploadWarning';
import { aiFileFailedWarning } from '../../lib/claude/aiFileFailure';

const USER = 51;
const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const NOTES = '- What holds DNA?\n  - The nucleus\n';
const EMPTY_NOTES = 'Nothing to ask here.\n';

let openai: OpenAIEdge;

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.openai.com/')) return openai.fetch(url, init);
  return new Response('{}', { status: 500 });
}

function truncatedZip(entries: Record<string, Uint8Array>): Uint8Array {
  const zip = zipSync(entries, { level: 0 });
  return zip.slice(0, zip.length - 30);
}

function uploadTruncatedZip(notes: Record<string, string>) {
  const entries: Record<string, Uint8Array> = { 'quiz.png': PNG_HEADER };
  for (const [name, text] of Object.entries(notes)) {
    entries[name] = strToU8(text);
  }
  recoveredArchive.mockResolvedValue({
    files: [
      { name: 'quiz.png', contents: PNG_HEADER, size: PNG_HEADER.length },
      ...Object.entries(notes).map(([name, text]) => ({
        name,
        contents: Buffer.from(text),
        size: text.length,
      })),
    ],
    entries: Object.keys(entries).length,
    directories: 0,
  });
  return getPackagesFromZip(
    truncatedZip(entries),
    true,
    new CardOption({
      'image-quiz-html-to-anki': 'true',
      'ai-provider': 'openai',
    }),
    new Workspace(true, 'fs'),
    undefined,
    USER
  );
}

describe('a truncated zip whose recovered photo OpenAI refuses, built in per-file batches', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    recoveredArchive.mockReset();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-recovered');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-openai-recovered');
    vi.stubEnv('MAX_PYTHON_WORKERS', '1');
    vi.stubEnv('CONVERSION_WORKERS', '1');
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
    openai.answers.push(OUT_OF_CREDIT_429, OUT_OF_CREDIT_429);
    __resetProviderOutOfCreditAlertsForTests();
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
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('ships the notes cards with the stopped-partway notice instead of dropping the refused photo silently', async () => {
    const result = await uploadTruncatedZip({
      'a.md': NOTES,
      'b.md': NOTES,
    });

    expect(openai.requests.length).toBeGreaterThan(0);
    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1, 1]);
    expect(result.warnings).toContain(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        aiFileFailedWarning('a.md', 'stopped_early'),
        aiFileFailedWarning('b.md', 'stopped_early'),
      ])
    );
  }, 60_000);

  it('leaves a file out with the refusal when the refused photo was all it would have made', async () => {
    const result = await uploadTruncatedZip({
      'a.md': NOTES,
      'empty.md': EMPTY_NOTES,
    });

    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1]);
    expect(openai.requests).toHaveLength(2);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
        aiFileFailedWarning('a.md', 'stopped_early'),
        expect.stringMatching(
          /^empty\.md could not be converted and was skipped/
        ),
      ])
    );
  }, 60_000);
});
