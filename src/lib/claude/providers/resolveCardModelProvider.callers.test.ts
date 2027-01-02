import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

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

import {
  CONVERSION_MODEL,
  PROMPT_VERSION,
  generateDeckInfo,
} from '../ClaudeService';
import { buildConversionCacheKey } from '../conversionResultCache';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { AiProviderChangedError } from './AiProviderChangedError';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { generateDeckInfoFromPdfImages } from '../generateDeckInfoFromPdfImages';
import { convertImageToHTML } from '../../../infrastracture/adapters/fileConversion/convertImageToHTML';
import { PhotoToFlashcardsUseCase } from '../../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Biology', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);

const captured: Record<string, unknown>[] = [];
let replyText = '';
const stopReasons: string[] = [];

function messageJson(model: string, text: string, stopReason = 'end_turn') {
  return {
    id: 'msg_provider_choice_test',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text }],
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

function streamedMessage(model: string, text: string): string {
  const events: Array<[string, unknown]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: { ...messageJson(model, ''), content: [], stop_reason: null },
      },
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
        delta: { type: 'text_delta', text },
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
  return events
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    )
    .join('');
}

async function fakeAnthropicEdge(
  _input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  captured.push(body);
  const model = String(body.model);
  if (body.stream === true) {
    return new Response(streamedMessage(model, replyText), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  const answer = messageJson(model, replyText, stopReasons.shift());
  return new Response(JSON.stringify(answer), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const USER = 45;
let pdfBaseDir: string;

const surfaces = [
  {
    name: 'document conversion',
    run: (agreed = storedAiProviderChoices.get(USER)) =>
      generateDeckInfo(
        '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { userId: USER, agreedAiProvider: agreed }
      ),
  },
  {
    name: 'PDF page vision',
    run: (agreed = storedAiProviderChoices.get(USER)) =>
      generateDeckInfoFromPdfImages(
        '<html><body><img src="pdf-wire/page-1.png"/></body></html>',
        { mediaBaseDir: pdfBaseDir },
        undefined,
        undefined,
        USER,
        undefined,
        undefined,
        undefined,
        undefined,
        agreed
      ),
  },
  {
    name: 'file conversion',
    run: (agreed = storedAiProviderChoices.get(USER)) =>
      convertImageToHTML(Buffer.from('fake image bytes').toString('base64'), {
        userId: USER,
        agreedAiProvider: agreed,
        anonymousPassId: null,
      }),
  },
  {
    name: 'photo to deck',
    run: (agreed = storedAiProviderChoices.get(USER)) =>
      new PhotoToFlashcardsUseCase().generateCards({
        imageBase64: Buffer.from('fake photo bytes').toString('base64'),
        mediaType: 'image/png',
        deckName: 'Photo',
        owner: String(USER),
        isPaying: true,
        ...(agreed == null
          ? {}
          : { aiProviderSubject: { userId: USER, agreed } }),
        imageDimensions: { width: 200, height: 200 },
      }),
  },
];

describe('the card-writing calls of an account that picked an AI provider', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-provider-choice';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-choice-'));
    fs.mkdirSync(path.join(pdfBaseDir, 'pdf-wire'));
    fs.writeFileSync(
      path.join(pdfBaseDir, 'pdf-wire', 'page-1.png'),
      Buffer.from('fake page bytes')
    );
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    vi.stubEnv('CLAUDE_FILE_CONVERSION_MODEL', undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    captured.length = 0;
    stopReasons.length = 0;
    replyText = COMPACT_DECK_REPLY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    fs.rmSync(pdfBaseDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(surfaces)(
    '$name refuses a provider that is not offered, sends nothing and holds no credits',
    async (surface) => {
      storedAiProviderChoices.set(USER, 'openai');

      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(captured).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(console.warn).toHaveBeenCalledWith(
        '[ai-provider] refused a call',
        { provider: 'openai', reason: 'not_offered' }
      );
    }
  );

  it.each(surfaces)(
    '$name of an upload agreed to for OpenAI sends nothing once the account is on Anthropic',
    async (surface) => {
      storedAiProviderChoices.set(USER, 'anthropic');

      await expect(surface.run('openai')).rejects.toBeInstanceOf(
        AiProviderChangedError
      );

      expect(captured).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(aiBudgetEdge.balanceReads).toBe(0);
      expect(console.warn).toHaveBeenCalledWith(
        '[ai-provider] refused a call',
        { provider: 'anthropic', reason: 'not_agreed' }
      );
    }
  );

  it('finishes a document it started with the agreed company when the account switches midway', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    vi.mocked(fetch).mockImplementationOnce((input, init) => {
      storedAiProviderChoices.set(USER, 'openai');
      return fakeAnthropicEdge(input, init);
    });
    const section = `<p>${'A leaf turns light and water into sugar. '.repeat(400)}</p>`;

    await generateDeckInfo(
      Array.from({ length: 12 }, (_, i) => `<h1>Leaf ${i}</h1>${section}`).join(
        ''
      ),
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { userId: USER, agreedAiProvider: 'anthropic' }
    );

    expect(captured.length).toBeGreaterThan(1);
    expect(
      captured.every((body) => String(body.model).startsWith('claude-'))
    ).toBe(true);
  });

  it.each(surfaces)(
    '$name with no credits left refuses the provider that is not offered, not the empty balance',
    async (surface) => {
      storedAiProviderChoices.set(USER, 'openai');
      spendEveryCredit();

      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(captured).toEqual([]);
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );

  it('document conversion does not serve a cached deck to an account whose provider is not offered', async () => {
    storedAiProviderChoices.set(USER, 'openai');
    const cache = {
      get: vi.fn().mockResolvedValue([]),
      save: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      generateDeckInfo(
        '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          userId: USER,
          agreedAiProvider: 'openai',
          conversionResultCache: cache,
        }
      )
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);

    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.save).not.toHaveBeenCalled();
  });

  it.each([
    { account: 'an account that picked Anthropic', userId: USER },
    { account: 'an account with no stored choice', userId: USER + 1 },
    { account: 'a signed-out conversion', userId: null },
  ])(
    'document conversion for $account asks the cache for the Anthropic key',
    async ({ userId }) => {
      storedAiProviderChoices.set(USER, 'anthropic');
      const html =
        '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>';
      const cache = {
        get: vi.fn().mockResolvedValue(undefined),
        save: vi.fn().mockResolvedValue(undefined),
      };

      await generateDeckInfo(
        html,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { userId, conversionResultCache: cache }
      );

      expect(cache.get).toHaveBeenCalledWith(
        buildConversionCacheKey({
          content: html,
          mediaFiles: [],
          provider: 'anthropic',
          model: CONVERSION_MODEL,
          promptVersion: PROMPT_VERSION,
        })
      );
    }
  );

  it('photo to deck for a signed-out owner goes to Anthropic', async () => {
    storedAiProviderChoices.set(USER, 'openai');

    await new PhotoToFlashcardsUseCase().generateCards({
      imageBase64: Buffer.from('fake photo bytes').toString('base64'),
      mediaType: 'image/png',
      deckName: 'Photo',
      owner: 'anon-visitor',
      isPaying: true,
      imageDimensions: { width: 200, height: 200 },
    });

    expect(captured.map((body) => body.model)).toEqual([
      expect.stringMatching(/^claude-/),
    ]);
  });

  it('photo to deck from the page or the connector goes to Anthropic for an account that picked Anthropic', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');

    await new PhotoToFlashcardsUseCase().generateCards({
      imageBase64: Buffer.from('fake photo bytes').toString('base64'),
      mediaType: 'image/png',
      deckName: 'Photo',
      owner: String(USER),
      isPaying: true,
      imageDimensions: { width: 200, height: 200 },
    });

    expect(captured.map((body) => body.model)).toEqual([
      expect.stringMatching(/^claude-/),
    ]);
  });

  it.each(surfaces)(
    '$name still goes to Anthropic for an account that picked Anthropic',
    async (surface) => {
      storedAiProviderChoices.set(USER, 'anthropic');

      await Promise.allSettled([surface.run()]);

      expect(captured.length).toBeGreaterThan(0);
    }
  );
});
