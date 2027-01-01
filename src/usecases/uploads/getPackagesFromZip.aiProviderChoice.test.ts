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

const giftReaders = vi.hoisted(() => ({
  grant: null as null | {
    id: number;
    userId: number;
    credits: number;
    claimedAt: Date;
    expiresAt: Date;
  },
}));

vi.mock('../../data_layer/createAiGiftReaders', () => {
  const readers = () => ({
    isEnabled: async () => true,
    findGrant: async () => giftReaders.grant,
    giftCostSince: async () => 0,
    now: () => new Date(),
    planSpent: async () => true,
    startGrant: async () => null,
  });
  return {
    getAiGiftReaders: readers,
    createAiGiftReaders: readers,
    markAiGiftFirstUse: async () => undefined,
  };
});

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../../test/fakes/aiBudgetEdge';
import { track } from '../../services/events/track';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import { AiCreditsExhaustedError } from '../../lib/claude/aiSpendGuard';
import type { AiGiftMode } from '../../lib/claude/aiCredits/gift/giftBalance';

const USER = 46;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const modelCalls: unknown[] = [];

const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) Q</summary><p>A</p></details></li></ul>\n```';

function imageQuizMessage(text: string, stopReason: string | null) {
  return {
    id: 'msg_zip_image_quiz',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: text === '' ? [] : [{ type: 'text', text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  };
}

function streamedImageQuizReply(): Response {
  const events: Array<[string, unknown]> = [
    [
      'message_start',
      { type: 'message_start', message: imageQuizMessage('', null) },
    ],
    [
      'content_block_start',
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    ],
    [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: IMAGE_QUIZ_HTML },
      },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 5 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  const body = events
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    )
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function imageQuizReply(stream: boolean): Response {
  if (stream) return streamedImageQuizReply();
  return new Response(
    JSON.stringify(imageQuizMessage(IMAGE_QUIZ_HTML, 'end_turn')),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

async function fakeAnthropicEdge(
  _input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  modelCalls.push(body);
  return imageQuizReply(body.stream === true);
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

function uploadZipOfQuizPhotos(aiGift?: AiGiftMode) {
  return getPackagesFromZip(
    zipOfQuizPhotos(),
    true,
    new CardOption({ 'image-quiz-html-to-anki': 'true' }),
    new Workspace(true, 'fs'),
    undefined,
    USER,
    aiGift == null ? {} : { aiGift }
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const GIFT_ID = 901;

function uploadZipOfNotesForClaudeCards() {
  return getPackagesFromZip(
    zipSync({ 'notes.md': strToU8('# Notes\n\nA leaf makes sugar.') }),
    true,
    new CardOption({ 'claude-ai-flashcards': 'true' }),
    new Workspace(true, 'fs'),
    undefined,
    USER
  );
}

describe('a zip of notes for Claude cards from an account that picked an AI provider', () => {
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

  it.each([
    ['credits left', () => undefined],
    ['no credits left', spendEveryCredit],
  ])(
    'with %s is refused before the balance is read when the chosen provider is not offered',
    async (_label, setCredits) => {
      storedAiProviderChoices.set(USER, 'openai');
      setCredits();

      await expect(uploadZipOfNotesForClaudeCards()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(modelCalls).toEqual([]);
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );
});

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
    vi.mocked(track).mockClear();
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
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'openai',
      reason: 'not_offered',
    });
  });

  it('with no credits left is refused for the provider that is not offered, not the empty balance', async () => {
    storedAiProviderChoices.set(USER, 'openai');
    spendEveryCredit();

    await expect(uploadZipOfQuizPhotos()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(modelCalls).toEqual([]);
    expect(aiBudgetEdge.balanceReads).toBe(0);
  });

  it('charges each photo read through Anthropic to the uploader', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await uploadZipOfQuizPhotos();

    const charges = vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
    expect(charges).toHaveLength(2);
    for (const [, payload] of charges) {
      expect(payload).toMatchObject({
        userId: USER,
        props: { surface: 'file_conversion', provider: 'anthropic' },
      });
    }
    expect(aiBudgetEdge.readUserIds).toContain(USER);
  });

  it('still reads the photos through Anthropic for an account that picked Anthropic', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await Promise.allSettled([uploadZipOfQuizPhotos()]);

    expect(modelCalls.length).toBeGreaterThan(0);
  });
});

describe('a zip of image-quiz photos from a paying account whose plan credits are spent', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-zip-provider-choice';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    spendEveryCredit();
    modelCalls.length = 0;
    giftReaders.grant = null;
    vi.mocked(track).mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads each photo on the unspent gift when the upload may fall back to it', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    giftReaders.grant = {
      id: GIFT_ID,
      userId: USER,
      credits: 100,
      claimedAt: new Date(Date.now() - DAY_MS),
      expiresAt: new Date(Date.now() + 30 * DAY_MS),
    };

    await uploadZipOfQuizPhotos('fallback');

    const charges = vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
    expect(charges).toHaveLength(2);
    for (const [, payload] of charges) {
      expect(payload).toMatchObject({
        userId: USER,
        props: { surface: 'file_conversion', gift_id: GIFT_ID },
      });
    }
    expect(modelCalls).toHaveLength(2);
  });

  it('with no gift is refused for the spent credits, reads no photo, and converts none of the zip', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await expect(uploadZipOfQuizPhotos()).rejects.toBeInstanceOf(
      AiCreditsExhaustedError
    );

    expect(modelCalls).toEqual([]);
  });
});
