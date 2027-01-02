import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const deckBuilder = vi.hoisted(() => ({
  deckInfos: [] as unknown[],
  workspaces: [] as string[],
}));

vi.mock('node:child_process', async (importActual) => {
  const { EventEmitter: Emitter } =
    await vi.importActual<typeof import('node:events')>('node:events');
  const { readFileSync } =
    await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...(await importActual<typeof import('node:child_process')>()),
    spawn: vi.fn(
      (_python: string, argv: string[], options: { cwd: string }) => {
        deckBuilder.deckInfos.push(JSON.parse(readFileSync(argv[1], 'utf-8')));
        deckBuilder.workspaces.push(options.cwd);
        const proc = Object.assign(new Emitter(), {
          stdout: new Emitter(),
          stderr: new Emitter(),
        });
        setTimeout(() => {
          proc.stdout.emit('data', Buffer.from(`${options.cwd}/deck.apkg`));
          proc.emit('close', 0);
        }, 0);
        return proc;
      }
    ),
  };
});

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

import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  GEMINI_API_ORIGIN,
  createGeminiEdge,
  type GeminiEdge,
} from '../../test/fakes/geminiEdge';
import { PhotoToFlashcardsUseCase } from './PhotoToFlashcardsUseCase';

const USER = 64;
const RAW_LATEX_PHOTO_REPLY = String.raw`[{"deck":"Math","cards":[{"q":"What is \(\frac{1}{2} + \frac{1}{2}\)?","a":"\[ \begin{bmatrix} 1 \\ 2 \end{bmatrix} \]"}]}]`;

const photo = {
  imageBase64: Buffer.from('fake photo bytes').toString('base64'),
  mediaType: 'image/png' as const,
  deckName: 'Photo',
  owner: String(USER),
  consentedProvider: 'gemini' as const,
  isPaying: true,
  includeSourceImage: false,
  imageDimensions: { width: 200, height: 200 },
};

let gemini: GeminiEdge;
const elsewhere: string[] = [];

beforeEach(() => {
  resetAiBudgetEdge();
  elsewhere.length = 0;
  deckBuilder.deckInfos.length = 0;
  deckBuilder.workspaces.length = 0;
  gemini = createGeminiEdge();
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
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-photo-latex');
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
  for (const workspace of deckBuilder.workspaces) {
    fs.rmSync(path.resolve(workspace), { recursive: true, force: true });
  }
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a Gemini photo read with bare LaTeX', () => {
  it('keeps the LaTeX commands and line breaks on the card it builds', async () => {
    gemini.answers.push({ text: RAW_LATEX_PHOTO_REPLY });

    const outcome = await new PhotoToFlashcardsUseCase().executeOrOfferChoices(
      photo
    );

    expect(outcome).toMatchObject({ kind: 'deck', result: { cardCount: 1 } });
    expect(gemini.requests).toHaveLength(1);
    expect(elsewhere).toEqual([]);
    expect(deckBuilder.deckInfos).toMatchObject([
      [
        {
          cards: [
            {
              name: String.raw`What is \(\frac{1}{2} + \frac{1}{2}\)?`,
              back: String.raw`\[ \begin{bmatrix} 1 \\ 2 \end{bmatrix} \]`,
            },
          ],
        },
      ],
    ]);
  });
});
