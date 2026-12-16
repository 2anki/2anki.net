import { vi } from 'vitest';
import { AiCreditsExhaustedError } from './aiSpendGuard';
import {
  AiCreditsTrippedWithSalvage,
  ClaudeTruncatedError,
  generateDeckInfo,
  type GenerateDeckInfoOptions,
} from './ClaudeService';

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
      return { messages: { stream: mockStreamFn, create: vi.fn() } };
    }),
  };
});

const blocks: Array<[string, number]> = [
  ['MARKA', 10_000],
  ['MARKB', 10_000],
  ['MARKC', 12_000],
  ['MARKD', 6_000],
];
const htmlFourBlocks = blocks
  .map(
    ([marker, size]) =>
      `<details>${marker}${'x'.repeat(size - marker.length)}</details>`
  )
  .join('');

function cutOffWithNothing() {
  return {
    content: [{ type: 'text', text: '[{"deck":"Te' }],
    stop_reason: 'max_tokens',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

function markersIn(params: { messages: unknown }): string {
  const prompt = JSON.stringify(params.messages);
  return blocks
    .map(([marker]) => marker)
    .filter((marker) => prompt.includes(marker))
    .map((marker) => marker.slice(-1))
    .join('');
}

function cutOffChunkThenOutOfCredits() {
  mockStreamFn.mockImplementation((params: { messages: unknown }) => {
    const isWholeChunk = markersIn(params) === 'ABCD';
    return {
      on: vi.fn().mockReturnThis(),
      finalMessage: vi.fn(() =>
        isWholeChunk
          ? Promise.resolve(cutOffWithNothing())
          : Promise.reject(new AiCreditsExhaustedError())
      ),
    };
  });
}

const modes: Array<[string, string, GenerateDeckInfoOptions | undefined]> = [
  ['default', htmlFourBlocks, undefined],
  ['heading-driven', `<h1>Topic</h1>${htmlFourBlocks}`, undefined],
  ['comprehensive', htmlFourBlocks, { comprehensive: true, isPaying: true }],
];

function convertIn(
  mode: string,
  html: string,
  options: GenerateDeckInfoOptions | undefined
) {
  return generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    mode === 'heading-driven' ? 'heading-driven' : undefined,
    undefined,
    undefined,
    options
  ).catch((err: unknown) => err);
}

describe('generateDeckInfo — credits run out on both halves and nothing was salvaged', () => {
  beforeEach(() => {
    mockStreamFn.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(modes)(
    'ends as a credit stop with no cards, not the truncation error (%s)',
    async (mode, html, options) => {
      cutOffChunkThenOutOfCredits();

      const caught = await convertIn(mode, html, options);

      expect(caught).not.toBeInstanceOf(ClaudeTruncatedError);
      expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
      expect((caught as AiCreditsTrippedWithSalvage).salvagedDecks).toEqual([]);
    }
  );
});
