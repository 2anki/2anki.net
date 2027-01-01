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

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';

const USER = 46;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const modelCalls: unknown[] = [];

function imageQuizReply(): Response {
  return new Response(
    JSON.stringify({
      id: 'msg_zip_image_quiz',
      type: 'message',
      role: 'assistant',
      model: 'claude-test',
      content: [
        {
          type: 'text',
          text: '```html\n<ul class="toggle"><li><details><summary>1) Q</summary><p>A</p></details></li></ul>\n```',
        },
      ],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

async function fakeAnthropicEdge(
  _input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  modelCalls.push(JSON.parse(String(init?.body)));
  return imageQuizReply();
}

function zipOfQuizPhotos(): Uint8Array {
  return zipSync(
    {
      'quiz-1.png': PNG_HEADER,
      'quiz-2.png': PNG_HEADER,
      'notes.md': strToU8('# Notes'),
    },
    { level: 0 }
  );
}

function uploadZipOfQuizPhotos() {
  return getPackagesFromZip(
    zipOfQuizPhotos(),
    true,
    new CardOption({ 'image-quiz-html-to-anki': 'true' }),
    new Workspace(true, 'fs'),
    undefined,
    USER
  );
}

describe('a zip of image-quiz photos from an account that picked an AI provider', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-zip-provider-choice';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    modelCalls.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is refused when the chosen provider is not offered, sends no photo and holds no credits', async () => {
    storedAiProviderChoices.set(USER, 'openai');

    await expect(uploadZipOfQuizPhotos()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(modelCalls).toEqual([]);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'openai',
      reason: 'not_offered',
    });
  });

  it('still reads the photos through Anthropic for an account that picked Anthropic', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await Promise.allSettled([uploadZipOfQuizPhotos()]);

    expect(modelCalls.length).toBeGreaterThan(0);
  });
});
