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
  OUT_OF_CREDIT_402,
  createMistralEdge,
  type FakeMistralAnswer,
  type MistralEdge,
} from '../../../test/fakes/mistralEdge';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import { track } from '../../../services/events/track';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 61;
const PAGE_COUNT = 6;
const SECTION = `<p>${'The kidney filters blood through its nephrons. '.repeat(300)}</p>`;
const LONG_HTML = `<h1>Kidney</h1>${SECTION}${SECTION}${SECTION}`;
const CHUNK_COUNT = chunkHtmlByDetails(LONG_HTML).length;
const PAGES_HTML = `<html><body>${Array.from(
  { length: PAGE_COUNT },
  (_, i) => `<img src="pdf-pages/page-${i + 1}.png"/>`
).join('')}</body></html>`;

function deckReply(question: string): FakeMistralAnswer {
  return {
    text: JSON.stringify([
      { deck: 'Kidney', cards: [{ q: question, a: 'The nephron' }] },
    ]),
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
}

let pdfBaseDir: string;
let mistral: MistralEdge;

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

function convertLongDocument() {
  return generateDeckInfo(
    LONG_HTML,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { userId: USER, agreedAiProvider: 'mistral' }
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
    'mistral'
  );
}

function cardCount(decks: Array<{ cards: unknown[] }>): number {
  return decks.reduce((sum, deck) => sum + deck.cards.length, 0);
}

describe('a Mistral conversion that fans out while Mistral is out of credit', () => {
  beforeAll(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) =>
        mistral.fetch(input, init)
      )
    );
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mistral-fan-out-'));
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
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test-fan-out');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_mistral' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'mistral');
    mistral = createMistralEdge();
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
    mistral.answers.push(
      ...Array.from({ length: CHUNK_COUNT * 2 }, () => OUT_OF_CREDIT_402)
    );

    await expect(convertLongDocument()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(mistral.requests).toHaveLength(CHUNK_COUNT);
    expect(usageRecorded()).toEqual([]);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('refuses a scanned PDF, sends every page once, charges nothing and emails ops once', async () => {
    mistral.answers.push(
      ...Array.from({ length: PAGE_COUNT * 2 }, () => OUT_OF_CREDIT_402)
    );

    await expect(convertPdfPages()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(mistral.requests).toHaveLength(PAGE_COUNT);
    expect(usageRecorded()).toEqual([]);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('ships the chunks written before credit ran out, charging only those, with no error', async () => {
    mistral.answers.push(
      deckReply('What filters blood?'),
      ...Array.from({ length: CHUNK_COUNT * 2 }, () => OUT_OF_CREDIT_402)
    );

    const decks = await convertLongDocument();

    expect(cardCount(decks)).toBe(1);
    expect(mistral.requests).toHaveLength(CHUNK_COUNT);
    expect(usageRecorded()).toHaveLength(1);
    expect(usageRecorded()[0]?.[1]).toMatchObject({
      userId: USER,
      props: { provider: 'mistral' },
    });
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });

  it('ships the PDF pages read before credit ran out, charging only those, with no error', async () => {
    mistral.answers.push(
      deckReply('What filters blood?'),
      deckReply('What does the loop of Henle do?'),
      ...Array.from({ length: PAGE_COUNT * 2 }, () => OUT_OF_CREDIT_402)
    );

    const decks = await convertPdfPages();

    expect(cardCount(decks)).toBe(2);
    expect(mistral.requests).toHaveLength(PAGE_COUNT);
    expect(usageRecorded()).toHaveLength(2);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });
});
