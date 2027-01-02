import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { generateDeckInfoFromPdfImages } from './generateDeckInfoFromPdfImages';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  GEMINI_API_ORIGIN,
  createGeminiEdge,
  type GeminiEdge,
} from '../../test/fakes/geminiEdge';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../featureFlags/getFeatureFlag';

const USER = 73;
const PAGE_HTML = '<html><body><img src="pdf-pages/page-1.png"/></body></html>';
const RAW_LATEX_PAGE_REPLY = String.raw`[{"deck":"Math","cards":[{"q":"What is \(\frac{1}{2} + \frac{1}{2}\)?","a":"\[ \begin{bmatrix} 1 \\ 2 \end{bmatrix} \]"}]}]`;

let pdfBaseDir: string;
let gemini: GeminiEdge;
const elsewhere: string[] = [];

beforeEach(() => {
  resetAiBudgetEdge();
  elsewhere.length = 0;
  gemini = createGeminiEdge();
  pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-pdf-latex-'));
  fs.mkdirSync(path.join(pdfBaseDir, 'pdf-pages'));
  fs.writeFileSync(
    path.join(pdfBaseDir, 'pdf-pages', 'page-1.png'),
    Buffer.from('fake page bytes')
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(GEMINI_API_ORIGIN)) return gemini.fetch(url, init);
      elsewhere.push(url);
      return Promise.resolve(new Response('{}', { status: 500 }));
    })
  );
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-pdf-latex');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_gemini' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
  storedAiProviderChoices.set(USER, 'gemini');
});

afterEach(() => {
  fs.rmSync(pdfBaseDir, { recursive: true, force: true });
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a Gemini PDF page read with bare LaTeX', () => {
  it('keeps the LaTeX commands and line breaks on the card', async () => {
    gemini.answers.push({ text: RAW_LATEX_PAGE_REPLY });

    const decks = await generateDeckInfoFromPdfImages(
      PAGE_HTML,
      { mediaBaseDir: pdfBaseDir, attachPageImages: false },
      undefined,
      undefined,
      USER,
      undefined,
      undefined,
      undefined,
      undefined,
      'gemini'
    );

    expect(gemini.requests).toHaveLength(1);
    expect(elsewhere).toEqual([]);
    expect(decks.flatMap((deck) => deck.cards)).toMatchObject([
      {
        name: String.raw`What is \(\frac{1}{2} + \frac{1}{2}\)?`,
        back: String.raw`\[ \begin{bmatrix} 1 \\ 2 \end{bmatrix} \]`,
      },
    ]);
  });
});
