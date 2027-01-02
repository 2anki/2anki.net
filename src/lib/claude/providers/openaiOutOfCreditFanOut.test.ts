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

import { chunkHtmlByDetails, generateDeckInfo } from '../ClaudeService';
import { generateDeckInfoFromPdfImages } from '../generateDeckInfoFromPdfImages';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type FakeOpenAIAnswer,
  type OpenAIEdge,
} from '../../../test/fakes/openaiEdge';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import { track } from '../../../services/events/track';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 51;
const PAGE_COUNT = 6;
const SECTION = `<p>${'The kidney filters blood through its nephrons. '.repeat(300)}</p>`;
const LONG_HTML = `<h1>Kidney</h1>${SECTION}${SECTION}${SECTION}`;
const CHUNK_COUNT = chunkHtmlByDetails(LONG_HTML).length;
const PAGES_HTML = `<html><body>${Array.from(
  { length: PAGE_COUNT },
  (_, i) => `<img src="pdf-pages/page-${i + 1}.png"/>`
).join('')}</body></html>`;

function deckReply(question: string): FakeOpenAIAnswer {
  return {
    text: JSON.stringify([
      { deck: 'Kidney', cards: [{ q: question, a: 'The nephron' }] },
    ]),
    usage: { input_tokens: 100, output_tokens: 20 },
  };
}

let pdfBaseDir: string;
let openai: OpenAIEdge;

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

const onStoppedByProvider = vi.fn();

function convertLongDocument() {
  return generateDeckInfo(
    LONG_HTML,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { userId: USER, agreedAiProvider: 'openai', onStoppedByProvider }
  );
}

function convertPdfPages() {
  return generateDeckInfoFromPdfImages(
    PAGES_HTML,
    { mediaBaseDir: pdfBaseDir },
    undefined,
    undefined,
    USER,
    undefined,
    undefined,
    undefined,
    undefined,
    'openai',
    onStoppedByProvider
  );
}

function cardCount(decks: Array<{ cards: unknown[] }>): number {
  return decks.reduce((sum, deck) => sum + deck.cards.length, 0);
}

describe('an OpenAI conversion that fans out while OpenAI is out of credit', () => {
  beforeAll(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        openai.fetch(input, init)
      )
    );
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openai-fan-out-'));
    fs.mkdirSync(path.join(pdfBaseDir, 'pdf-pages'));
    for (let page = 1; page <= PAGE_COUNT; page++) {
      fs.writeFileSync(
        path.join(pdfBaseDir, 'pdf-pages', `page-${page}.png`),
        Buffer.from(`fake page ${page} bytes`)
      );
    }
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    __resetProviderOutOfCreditAlertsForTests();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-fan-out');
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
    onStoppedByProvider.mockClear();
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

  it('splits the long document into more than one chunk', () => {
    expect(CHUNK_COUNT).toBeGreaterThan(1);
  });

  it('refuses a long document, sends every chunk once, charges nothing and emails ops once', async () => {
    openai.answers.push(
      ...Array.from({ length: CHUNK_COUNT * 2 }, () => OUT_OF_CREDIT_429)
    );

    await expect(convertLongDocument()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(openai.requests).toHaveLength(CHUNK_COUNT);
    expect(usageRecorded()).toEqual([]);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  const UNPARSEABLE_BILLED: FakeOpenAIAnswer = {
    text: 'not a deck',
    usage: { input_tokens: 100, output_tokens: 20 },
  };

  it.each([
    [
      'the billed chunk answered first',
      [
        UNPARSEABLE_BILLED,
        UNPARSEABLE_BILLED,
        ...Array.from({ length: CHUNK_COUNT * 2 }, () => OUT_OF_CREDIT_429),
      ],
    ],
    [
      'the refused chunk answered first',
      [
        OUT_OF_CREDIT_429,
        ...Array.from({ length: CHUNK_COUNT * 2 }, () => UNPARSEABLE_BILLED),
      ],
    ],
  ])(
    'does not say no credits were used when one chunk was billed before it failed to parse and %s',
    async (_label, answers) => {
      openai.answers.push(...answers);

      const outcome = await convertLongDocument().then(
        () => null,
        (error: unknown) => error
      );

      expect(outcome).toBeInstanceOf(Error);
      expect(outcome).not.toBeInstanceOf(AiProviderUnavailableError);
      expect((outcome as Error).message).not.toContain('No credits were used');
      expect(usageRecorded().length).toBeGreaterThan(0);
    }
  );

  it('refuses a scanned PDF, sends every page once, charges nothing and emails ops once', async () => {
    openai.answers.push(
      ...Array.from({ length: PAGE_COUNT * 2 }, () => OUT_OF_CREDIT_429)
    );

    await expect(convertPdfPages()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(openai.requests).toHaveLength(PAGE_COUNT);
    expect(usageRecorded()).toEqual([]);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('ships the chunks written before credit ran out, charging only those, and tells the caller it stopped partway', async () => {
    openai.answers.push(
      deckReply('What filters blood?'),
      ...Array.from({ length: CHUNK_COUNT * 2 }, () => OUT_OF_CREDIT_429)
    );

    const decks = await convertLongDocument();

    expect(cardCount(decks)).toBe(1);
    expect(onStoppedByProvider).toHaveBeenCalledTimes(1);
    expect(openai.requests).toHaveLength(CHUNK_COUNT);
    expect(usageRecorded()).toHaveLength(1);
    expect(usageRecorded()[0]?.[1]).toMatchObject({
      userId: USER,
      props: { provider: 'openai' },
    });
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('ships the PDF pages read before credit ran out, charging only those, and tells the caller it stopped partway', async () => {
    openai.answers.push(
      deckReply('What filters blood?'),
      deckReply('What does the loop of Henle do?'),
      ...Array.from({ length: PAGE_COUNT * 2 }, () => OUT_OF_CREDIT_429)
    );

    const decks = await convertPdfPages();

    expect(cardCount(decks)).toBe(2);
    expect(onStoppedByProvider).toHaveBeenCalledTimes(1);
    expect(openai.requests).toHaveLength(PAGE_COUNT);
    expect(usageRecorded()).toHaveLength(2);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a long document', convertLongDocument, CHUNK_COUNT],
    ['a scanned PDF', convertPdfPages, PAGE_COUNT],
  ])(
    'does not say %s stopped partway when OpenAI answered every request',
    async (_label, convert, requestCount) => {
      openai.answers.push(
        ...Array.from({ length: requestCount }, (_, i) =>
          deckReply(`Question ${i}`)
        )
      );

      const decks = await convert();

      expect(cardCount(decks)).toBe(requestCount);
      expect(onStoppedByProvider).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['a long document', convertLongDocument, CHUNK_COUNT],
    ['a scanned PDF', convertPdfPages, PAGE_COUNT],
  ])(
    'refuses %s without saying it stopped partway when nothing came back',
    async (_label, convert, requestCount) => {
      openai.answers.push(
        ...Array.from({ length: requestCount * 2 }, () => OUT_OF_CREDIT_429)
      );

      await expect(convert()).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );

      expect(onStoppedByProvider).not.toHaveBeenCalled();
    }
  );
});
