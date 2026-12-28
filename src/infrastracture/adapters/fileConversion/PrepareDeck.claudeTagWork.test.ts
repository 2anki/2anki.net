import { vi, type MockedFunction } from 'vitest';
import fs from 'node:fs';

const { mockStreamFn } = vi.hoisted(() => ({ mockStreamFn: vi.fn() }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn } };
    }),
  };
});

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../lib/claude/aiSpendGuard', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/aiSpendGuard')
  >('../../../lib/claude/aiSpendGuard');
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

vi.mock(
  '../../../data_layer/ConversionResultCacheRepository',
  async (importActual) => {
    const actual =
      await importActual<
        typeof import('../../../data_layer/ConversionResultCacheRepository')
      >();
    return { ...actual, getConversionResultCache: () => undefined };
  }
);

vi.mock('../../../lib/htmlRead/readHtmlOffThread', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../lib/htmlRead/readHtmlOffThread')
    >();
  return { ...actual, readHtmlOffThread: vi.fn(actual.readHtmlOffThread) };
});

import * as htmlRead from '../../../lib/htmlRead/readHtmlOffThread';
import { HtmlNestedTooDeeplyError } from '../../../lib/parser/htmlTooLargeToParse';
import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { isHtmlNestedTooDeeplyError } from '../../../lib/parser/htmlTooLargeToParse';
import { pageOverHalfTheTagWork } from '../../../test/fakes/nestedHtml';
import {
  ConversionQueueRefusedError,
  isConversionQueueRefusedError,
} from '../../../lib/workerTermination';
import { setupTests } from '../../../test/configure-jest';

const readSpy = htmlRead.readHtmlOffThread as MockedFunction<
  typeof htmlRead.readHtmlOffThread
>;

function sentText(): string {
  return JSON.stringify(mockStreamFn.mock.calls.map((call) => call[0]));
}

function answeredWithOneCard() {
  return {
    on: vi.fn().mockReturnThis(),
    finalMessage: vi.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: JSON.stringify([
            {
              deck: 'Capitals',
              cards: [{ q: 'Capital of France', a: 'Paris' }],
            },
          ]),
        },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    }),
  };
}

function claudeOn(): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
  });
}

describe('PrepareDeck: AI cards from pages that each take over half the tag work limit', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => {
    setupTests();
    mockStreamFn.mockReset();
    mockStreamFn.mockImplementation(answeredWithOneCard);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  function prepare(pageCount: number) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return PrepareDeck({
      name: 'pages.zip',
      files: Array.from({ length: pageCount }, (_unused, page) => ({
        name: `page-${page}.html`,
        contents: Buffer.from(pageOverHalfTheTagWork(`Page ${page}`)),
      })),
      settings: claudeOn(),
      noLimits: true,
      workspace,
    });
  }

  it('reads one such page', async () => {
    const result = await prepare(1);

    expect(result?.cardCount).toBe(1);
  }, 60_000);

  it('refuses the second page out of the budget the first spent', async () => {
    const failure = await prepare(2).catch((error: unknown) => error);

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
    await vi.waitFor(() => expect(sentText()).toContain('Page 0'), {
      timeout: 10_000,
    });
    expect(sentText()).not.toContain('Page 1');
  }, 60_000);

  it('refuses a page whose off-thread read is refused and asks Claude nothing', async () => {
    readSpy.mockClear();
    readSpy.mockRejectedValueOnce(new HtmlNestedTooDeeplyError());

    const failure = await prepare(1).catch((error: unknown) => error);

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
    expect(readSpy.mock.calls.map(([task]) => task)).toEqual([
      'claudeDocument',
    ]);
    expect(mockStreamFn).not.toHaveBeenCalled();
  }, 60_000);

  it('turns a page the busy reader refused away as busy and asks Claude nothing', async () => {
    readSpy.mockClear();
    readSpy.mockRejectedValueOnce(
      new ConversionQueueRefusedError('lane_busy', 0)
    );

    const failure = await prepare(1).catch((error: unknown) => error);

    expect(isConversionQueueRefusedError(failure)).toBe(true);
    expect(isHtmlNestedTooDeeplyError(failure)).toBe(false);
    expect(readSpy.mock.calls.map(([, , owner]) => owner)).toEqual([
      'lane:claudeDocument',
    ]);
    expect(mockStreamFn).not.toHaveBeenCalled();
  }, 60_000);
});
