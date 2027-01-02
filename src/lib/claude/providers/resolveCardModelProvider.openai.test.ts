import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

import { PROMPT_VERSION, generateDeckInfo } from '../ClaudeService';
import { buildConversionCacheKey } from '../conversionResultCache';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import { generateDeckInfoFromPdfImages } from '../generateDeckInfoFromPdfImages';
import { convertImageToHTML } from '../../../infrastracture/adapters/fileConversion/convertImageToHTML';
import { PhotoToFlashcardsUseCase } from '../../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { track } from '../../../services/events/track';
import { ChatUseCase } from '../../../usecases/chat/ChatUseCase';
import { TagCardsUseCase } from '../../../usecases/chat/TagCardsUseCase';
import { AINoteTypeUseCase } from '../../../usecases/ai/AINoteTypeUseCase';
import { InMemoryChatMessagesRepository } from '../../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../../data_layer/ConversationsRepository';
import type Anthropic from '@anthropic-ai/sdk';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Biology', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);
const HTML =
  '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>';

const USER = 46;
const unusedAnthropic = {} as Anthropic;
let pdfBaseDir: string;
let openai: OpenAIEdge;
const anthropicRequests: string[] = [];

function flagsOn(...keys: string[]) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) => Promise.resolve(keys.includes(key) ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.openai.com/')) return openai.fetch(url, init);
  anthropicRequests.push(url);
  return new Response('{}', { status: 500 });
}

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

const surfaces = [
  {
    name: 'document conversion',
    run: () =>
      generateDeckInfo(
        HTML,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { userId: USER }
      ),
  },
  {
    name: 'PDF page vision',
    run: () =>
      generateDeckInfoFromPdfImages(
        '<html><body><img src="pdf-wire/page-1.png"/></body></html>',
        { mediaBaseDir: pdfBaseDir },
        undefined,
        undefined,
        USER
      ),
  },
  {
    name: 'file conversion',
    run: () =>
      convertImageToHTML(Buffer.from('fake image bytes').toString('base64'), {
        userId: USER,
        anonymousPassId: null,
      }),
  },
  {
    name: 'chat',
    run: () =>
      new ChatUseCase(
        new InMemoryChatMessagesRepository(),
        new InMemoryConversationsRepository(),
        unusedAnthropic
      ).execute({
        user: { owner: USER },
        content: 'Make cards about leaves',
        conversationHistory: [],
      }),
  },
  {
    name: 'chat tagging',
    run: () =>
      new TagCardsUseCase(unusedAnthropic).execute({
        cards: [{ front: 'What does a leaf make?', back: 'Sugar' }],
        userId: USER,
      }),
  },
  {
    name: 'AI note types',
    run: () => new AINoteTypeUseCase().generate('A vocabulary card', USER),
  },
  {
    name: 'photo to deck',
    run: () =>
      new PhotoToFlashcardsUseCase().generateCards({
        imageBase64: Buffer.from('fake photo bytes').toString('base64'),
        mediaType: 'image/png',
        deckName: 'Photo',
        owner: String(USER),
        isPaying: true,
        imageDimensions: { width: 200, height: 200 },
      }),
  },
];

describe('the card-writing calls of an account that picked OpenAI', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-openai-'));
    fs.mkdirSync(path.join(pdfBaseDir, 'pdf-wire'));
    fs.writeFileSync(
      path.join(pdfBaseDir, 'pdf-wire', 'page-1.png'),
      Buffer.from('fake page bytes')
    );
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-wire');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-openai-wire');
    flagsOn('ai_provider_openai');
    storedAiProviderChoices.set(USER, 'openai');
    openai = createOpenAIEdge();
    anthropicRequests.length = 0;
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
  });

  afterAll(() => {
    fs.rmSync(pdfBaseDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(surfaces)(
    '$name writes through OpenAI, unstored, and records its usage as openai',
    async (surface) => {
      openai.answers.push(
        {
          text: COMPACT_DECK_REPLY,
          usage: { input_tokens: 120, cached_tokens: 20, output_tokens: 40 },
        },
        { text: COMPACT_DECK_REPLY },
        { text: COMPACT_DECK_REPLY }
      );

      await Promise.allSettled([surface.run()]);

      expect(anthropicRequests).toEqual([]);
      expect(openai.requests.length).toBeGreaterThan(0);
      expect(openai.requests.every((body) => body.store === false)).toBe(true);
      expect(usageRecorded()[0]?.[1]).toMatchObject({
        userId: USER,
        props: {
          provider: 'openai',
          model: expect.stringMatching(/^gpt-6/),
          usage: {
            input_tokens: 100,
            output_tokens: 40,
            cache_read_input_tokens: 20,
          },
        },
      });
    }
  );

  it.each(surfaces)(
    '$name out of OpenAI credit refuses, charges nothing, asks once and never falls back',
    async (surface) => {
      openai.answers.push(OUT_OF_CREDIT_429, OUT_OF_CREDIT_429);

      await expect(surface.run()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(openai.requests).toHaveLength(1);
      expect(anthropicRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
      expect(usageRecorded()).toEqual([]);
      expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
      expect(email.sendOpsAlertEmail).toHaveBeenCalledWith(
        'ai-provider-out-of-credit',
        expect.any(String),
        '[2anki] openai is out of API credit',
        expect.any(String)
      );
    }
  );

  it('emails ops once for two out-of-credit conversions in a row', async () => {
    openai.answers.push(OUT_OF_CREDIT_429, OUT_OF_CREDIT_429);

    await Promise.allSettled([surfaces[0].run()]);
    await Promise.allSettled([surfaces[0].run()]);

    expect(openai.requests).toHaveLength(2);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps an OpenAI deck apart from the Anthropic deck in the conversion cache', async () => {
    openai.answers.push({ text: COMPACT_DECK_REPLY });
    const cache = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
    };

    await generateDeckInfo(
      HTML,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { userId: USER, conversionResultCache: cache }
    );

    expect(cache.get).toHaveBeenCalledWith(
      buildConversionCacheKey({
        content: HTML,
        mediaFiles: [],
        provider: 'openai',
        model: 'gpt-6.2-sol',
        promptVersion: PROMPT_VERSION,
      })
    );
  });

  it('refuses before any request when the OpenAI flag is off', async () => {
    flagsOn();

    await expect(surfaces[0].run()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(openai.requests).toEqual([]);
    expect(anthropicRequests).toEqual([]);
  });
});
