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
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../../test/fakes/aiBudgetEdge';
import { track } from '../../services/events/track';
import {
  storedAccountEmails,
  storedAiProviderChoices,
  unconfirmedAccounts,
} from '../../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../test/fakes/builtCardModelProviders';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import {
  REJECTED_400,
  captureProviderRequests,
} from '../../test/fakes/providerRequests';
import { OPS_OWNER_EMAIL } from '../../lib/ops/opsOwner';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
  zipPhotoReadsCappedAt,
} from '../../test/fakes/zipPhotoReads';

const USER = 46;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const modelCalls: unknown[] = [];
const modelHosts: string[] = [];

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
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  modelHosts.push(new URL(input instanceof Request ? input.url : input).host);
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  modelCalls.push(body);
  return imageQuizReply(body.stream === true);
}

function zipOfQuizPhotos(): Uint8Array {
  return zipSync(
    {
      'quiz-1.png': PNG_HEADER,
      'quiz-2.png': PNG_HEADER,
      'notes.md': strToU8('- What holds DNA?\n  - The nucleus\n'),
    },
    { level: 0 }
  );
}

const companyInForce = () => storedAiProviderChoices.get(USER) ?? 'anthropic';

function uploadZipOfQuizPhotos(
  agreed = companyInForce(),
  options: Parameters<typeof getPackagesFromZip>[6] = {}
) {
  return getPackagesFromZip(
    zipOfQuizPhotos(),
    true,
    new CardOption({
      'image-quiz-html-to-anki': 'true',
      'ai-provider': agreed,
    }),
    new Workspace(true, 'fs'),
    undefined,
    USER,
    options
  );
}

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

function uploadZipOfNotesForClaudeCards(agreed = companyInForce()) {
  return getPackagesFromZip(
    zipSync({ 'notes.md': strToU8('# Notes\n\nA leaf makes sugar.') }),
    true,
    new CardOption({
      'claude-ai-flashcards': 'true',
      'ai-provider': agreed,
    }),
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

describe('a zip from the ops owner who picked a built provider with its flag off', () => {
  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    modelCalls.length = 0;
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-zip-provider-choice');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    onlyBuiltProviders('anthropic', 'openai');
    storedAiProviderChoices.set(USER, 'openai');
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    restoreBuiltProviders();
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    {
      name: 'notes for AI cards',
      run: uploadZipOfNotesForClaudeCards,
      call: 'openai.writeChunkCards',
    },
    {
      name: 'image-quiz photos',
      run: uploadZipOfQuizPhotos,
      call: 'openai.convertFile',
    },
  ])('sends $name to that provider, never Anthropic', async ({ run, call }) => {
    await Promise.allSettled([run()]);

    expect([...new Set(fakeProviderCalls)]).toEqual([call]);
    expect(modelCalls).toEqual([]);
  });

  it.each([
    { name: 'notes for AI cards', run: uploadZipOfNotesForClaudeCards },
    { name: 'image-quiz photos', run: uploadZipOfQuizPhotos },
  ])(
    'sends $name nowhere when Anthropic was agreed to and the account moved on',
    async ({ run }) => {
      await expect(run('anthropic')).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(fakeProviderCalls).toEqual([]);
      expect(modelCalls).toEqual([]);
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(zipPhotoReadEdge.reserved).toEqual([]);
    }
  );

  it.each([
    { name: 'notes for AI cards', run: uploadZipOfNotesForClaudeCards },
    { name: 'image-quiz photos', run: uploadZipOfQuizPhotos },
  ])('sends $name to OpenAI itself, never Anthropic', async ({ run }) => {
    restoreBuiltProviders();
    const requests = captureProviderRequests(REJECTED_400, REJECTED_400);

    await Promise.allSettled([run()]);

    expect(requests.openai.requests.length).toBeGreaterThan(0);
    expect(requests.elsewhere).toEqual([]);
    expect(modelCalls).toEqual([]);
  });

  it.each([
    { name: 'notes for AI cards', run: uploadZipOfNotesForClaudeCards },
    { name: 'image-quiz photos', run: uploadZipOfQuizPhotos },
  ])(
    'refuses $name of any other account before any request',
    async ({ run }) => {
      restoreBuiltProviders();
      storedAccountEmails.set(USER, 'learner@example.com');
      const requests = captureProviderRequests();

      await expect(run()).rejects.toBeInstanceOf(AiProviderUnavailableError);

      expect(requests).toMatchObject({
        openai: { requests: [] },
        elsewhere: [],
      });
      expect(modelCalls).toEqual([]);
    }
  );

  it.each([
    { name: 'notes for AI cards', run: uploadZipOfNotesForClaudeCards },
    { name: 'image-quiz photos', run: uploadZipOfQuizPhotos },
  ])(
    'refuses $name of the ops owner address while it is unconfirmed before any request',
    async ({ run }) => {
      restoreBuiltProviders();
      storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
      unconfirmedAccounts.add(USER);
      const requests = captureProviderRequests();

      await expect(run()).rejects.toBeInstanceOf(AiProviderUnavailableError);

      expect(requests).toMatchObject({
        openai: { requests: [] },
        elsewhere: [],
      });
      expect(modelCalls).toEqual([]);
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
    resetZipPhotoReadEdge();
    modelCalls.length = 0;
    modelHosts.length = 0;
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
    expect(zipPhotoReadEdge.reserved).toEqual([]);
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

  it('records each photo read against the uploader without charging or reading a balance', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await uploadZipOfQuizPhotos(companyInForce(), {
      requestId: 'req-zip-quiz',
    });

    const recorded = usageRecorded();
    expect(recorded).toHaveLength(2);
    for (const [, payload] of recorded) {
      expect(payload).toMatchObject({
        userId: USER,
        anonymousPassId: null,
        props: {
          surface: 'zip_image_quiz',
          provider: 'anthropic',
          billable: false,
          request_id: 'req-zip-quiz',
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      });
    }
    expect(modelCalls).toHaveLength(2);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('counts the reads earlier this month for the uploader from the start of the month', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-19T15:30:00.000Z'));

    try {
      await uploadZipOfQuizPhotos();
    } finally {
      vi.useRealTimers();
    }

    const monthCount = {
      owner: { userId: USER, anonymousPassId: null, requestId: undefined },
      surface: 'zip_image_quiz',
      since: new Date('2027-01-01T00:00:00.000Z'),
    };
    expect(zipPhotoReadEdge.counted).toEqual([monthCount, monthCount]);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
  });

  it('sends no photo to the model once the month is used up when AI writes the cards', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 2000;

    await getPackagesFromZip(
      zipOfQuizPhotos(),
      true,
      new CardOption({
        'image-quiz-html-to-anki': 'true',
        'claude-ai-flashcards': 'true',
      }),
      new Workspace(true, 'fs'),
      undefined,
      USER
    ).catch(() => undefined);

    expect(modelCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(modelCalls)).not.toContain('"type":"image"');
  });

  it('records a pass holder read against the pass', async () => {
    await getPackagesFromZip(
      zipOfQuizPhotos(),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      new Workspace(true, 'fs'),
      undefined,
      null,
      { anonymousPassId: 31 }
    );

    const recorded = usageRecorded();
    expect(recorded).toHaveLength(2);
    for (const [, payload] of recorded) {
      expect(payload).toMatchObject({
        userId: null,
        anonymousPassId: 31,
        props: { surface: 'zip_image_quiz', billable: false },
      });
    }
    expect(zipPhotoReadEdge.counted[0].owner).toEqual({
      userId: null,
      anonymousPassId: 31,
    });
    expect(aiBudgetEdge.readPassIds).toEqual([]);
  });

  it('reads a pass holder photo through Anthropic even when the settings carry OpenAI, and records it against the pass', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');

    try {
      await getPackagesFromZip(
        zipOfQuizPhotos(),
        true,
        new CardOption({
          'image-quiz-html-to-anki': 'true',
          'ai-provider': 'openai',
        }),
        new Workspace(true, 'fs'),
        undefined,
        null,
        { anonymousPassId: 31 }
      );
    } finally {
      vi.unstubAllEnvs();
    }

    expect(modelHosts).toEqual(['api.anthropic.com', 'api.anthropic.com']);
    for (const [, payload] of usageRecorded()) {
      expect(payload).toMatchObject({
        userId: null,
        anonymousPassId: 31,
        props: { surface: 'zip_image_quiz', provider: 'anthropic' },
      });
    }
    expect(usageRecorded()).toHaveLength(2);
    expect(zipPhotoReadEdge.counted[0].owner).toEqual({
      userId: null,
      anonymousPassId: 31,
    });
  });

  it('still reads the photos through Anthropic for an account that picked Anthropic', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await Promise.allSettled([uploadZipOfQuizPhotos()]);

    expect(modelCalls.length).toBeGreaterThan(0);
  });
});

describe('a zip of image-quiz photos from a paying account whose plan credits are spent', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-zip-provider-choice';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    spendEveryCredit();
    modelCalls.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    if (skipCreateDeck === undefined) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('with no gift converts the whole zip, photos read through Anthropic and notes included', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    const result = await uploadZipOfQuizPhotos();

    expect(modelCalls).toHaveLength(2);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(result.warnings).toEqual([]);
    expect(
      result.packages.map((pkg) => ({ name: pkg.name, cards: pkg.cardCount }))
    ).toEqual([
      { name: '- What holds DNA?.apkg', cards: 1 },
      { name: 'Image Quiz.apkg', cards: 2 },
    ]);
  });

  it('keeps the photos past the monthly cap in the deck as plain images and says so', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    zipPhotoReadEdge.readsEarlierThisMonth = 1999;

    const result = await uploadZipOfQuizPhotos();

    expect(modelCalls).toHaveLength(1);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(result.warnings).toEqual(['zip-photo-reads-capped:month:1:1:2000']);
    expect(
      result.packages.map((pkg) => ({ name: pkg.name, cards: pkg.cardCount }))
    ).toEqual([
      { name: '- What holds DNA?.apkg', cards: 1 },
      { name: 'Image Quiz.apkg', cards: 2 },
    ]);
  });

  it('reads no photo once the month is used up and still builds every card', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    zipPhotoReadEdge.readsEarlierThisMonth = 2000;

    const result = await uploadZipOfQuizPhotos();

    expect(modelCalls).toEqual([]);
    expect(result.warnings).toEqual(['zip-photo-reads-capped:month:0:2:2000']);
    expect(
      result.packages.map((pkg) => ({ name: pkg.name, cards: pkg.cardCount }))
    ).toEqual([
      { name: '- What holds DNA?.apkg', cards: 1 },
      { name: 'Image Quiz.apkg', cards: 2 },
    ]);
  });

  it('reads no photo when the monthly count fails and says the reads could not be checked', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    zipPhotoReadEdge.failure = new Error('lock timeout');

    const result = await uploadZipOfQuizPhotos();

    expect(modelCalls).toEqual([]);
    expect(result.warnings).toEqual([
      'zip-photo-reads-capped:unavailable:0:2:2000',
    ]);
    expect(
      result.packages.map((pkg) => ({ name: pkg.name, cards: pkg.cardCount }))
    ).toEqual([
      { name: '- What holds DNA?.apkg', cards: 1 },
      { name: 'Image Quiz.apkg', cards: 2 },
    ]);
  });

  it('holds the monthly cap across two zips from one account read at the same time', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    zipPhotoReadEdge.readsEarlierThisMonth = 1998;

    const results = await Promise.all([
      uploadZipOfQuizPhotos(),
      uploadZipOfQuizPhotos(),
    ]);

    expect(modelCalls).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(results.flatMap((result) => result.warnings)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^zip-photo-reads-capped:month:/),
      ])
    );
  });

  it('keeps the photos past the per-zip cap in the deck as plain images', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    const photoReads = zipPhotoReadsCappedAt({ perZip: 1, perMonth: 10 }, 0, {
      userId: USER,
      anonymousPassId: null,
    });

    const result = await uploadZipOfQuizPhotos(companyInForce(), {
      photoReads,
    });

    expect(modelCalls).toHaveLength(1);
    expect(result.warnings).toEqual(['zip-photo-reads-capped:zip:1:1:1']);
  });
});
