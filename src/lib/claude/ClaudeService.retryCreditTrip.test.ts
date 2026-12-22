import { vi } from 'vitest';
import { AiCreditsExhaustedError } from './aiSpendGuard';
import {
  AiCreditsTrippedWithSalvage,
  CHUNK_SIZE,
  generateDeckInfo,
  type DeckInfo,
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

const unit = CHUNK_SIZE / 40;
const blocks: Array<[string, number]> = [
  ['MARKA', 10 * unit],
  ['MARKB', 10 * unit],
  ['MARKC', 12 * unit],
  ['MARKD', 6 * unit],
];
const htmlFourBlocks = blocks
  .map(
    ([marker, size]) =>
      `<details>${marker}${'x'.repeat(size - marker.length)}</details>`
  )
  .join('');

function deckAnswer(front: string) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify([
          { deck: 'Test Deck', cards: [{ q: front, a: 'A' }] },
        ]),
      },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

function cutOffWithNothing() {
  return {
    content: [{ type: 'text', text: '[{"deck":"Te' }],
    stop_reason: 'max_tokens',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

function cutOffAfter(front: string) {
  return {
    content: [
      {
        type: 'text',
        text: `[{"deck":"Test Deck","cards":[{"q":"${front}","a":"A"},`,
      },
    ],
    stop_reason: 'max_tokens',
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

const outOfCredits = Symbol('outOfCredits');
type Answer = () => unknown;

function markersIn(params: { messages: unknown }): string {
  const prompt = JSON.stringify(params.messages);
  return blocks
    .map(([marker]) => marker)
    .filter((marker) => prompt.includes(marker))
    .map((marker) => marker.slice(-1))
    .join('');
}

const sentPieces: string[] = [];

function answerBy(answers: Record<string, Answer>) {
  mockStreamFn.mockImplementation((params: { messages: unknown }) => {
    const piece = markersIn(params);
    sentPieces.push(piece);
    const answer = (answers[piece] ?? (() => deckAnswer('top-up')))();
    return {
      on: vi.fn().mockReturnThis(),
      finalMessage: vi.fn(() =>
        answer === outOfCredits
          ? Promise.reject(new AiCreditsExhaustedError())
          : Promise.resolve(answer)
      ),
    };
  });
}

function frontsOf(decks: DeckInfo[]): string[] {
  return decks.flatMap((deck) => deck.cards.map((card) => card.name));
}

const modes: Array<[string, string, GenerateDeckInfoOptions | undefined]> = [
  ['default', htmlFourBlocks, undefined],
  ['heading-driven', `<h1>Topic</h1>${htmlFourBlocks}`, undefined],
  ['comprehensive', htmlFourBlocks, { comprehensive: true, isPaying: true }],
];

function convert(
  html: string,
  options: GenerateDeckInfoOptions | undefined,
  cardStyle?: string
) {
  return generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    cardStyle,
    undefined,
    undefined,
    options
  ).catch((err: unknown) => err);
}

function convertIn(
  mode: string,
  html: string,
  options?: GenerateDeckInfoOptions
) {
  return convert(
    html,
    options,
    mode === 'heading-driven' ? 'heading-driven' : undefined
  );
}

describe('generateDeckInfo — credits run out on a truncation retry call', () => {
  beforeEach(() => {
    sentPieces.length = 0;
    mockStreamFn.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(modes)(
    'reports the credit stop on a quarter with the cards already made (%s)',
    async (mode, html, options) => {
      answerBy({
        ABCD: cutOffWithNothing,
        AB: () => deckAnswer('from AB'),
        CD: cutOffWithNothing,
        C: () => deckAnswer('from C'),
        D: () => outOfCredits,
      });

      const caught = await convertIn(mode, html, options);

      expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
      expect(
        frontsOf((caught as AiCreditsTrippedWithSalvage).salvagedDecks).sort()
      ).toEqual(['from AB', 'from C']);
    }
  );

  it.each(modes)(
    'reports the credit stop on a half with the sibling half’s cards (%s)',
    async (mode, html, options) => {
      answerBy({
        ABCD: cutOffWithNothing,
        AB: () => deckAnswer('from AB'),
        CD: () => outOfCredits,
      });

      const caught = await convertIn(mode, html, options);

      expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
      expect(
        frontsOf((caught as AiCreditsTrippedWithSalvage).salvagedDecks)
      ).toEqual(['from AB']);
    }
  );

  it.each(modes)(
    'keeps the cut-off chunk’s own cards when both halves hit the credit stop (%s)',
    async (mode, html, options) => {
      answerBy({
        ABCD: () => cutOffAfter('salvaged'),
        AB: () => outOfCredits,
        CD: () => outOfCredits,
      });

      const caught = await convertIn(mode, html, options);

      expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
      expect(
        frontsOf((caught as AiCreditsTrippedWithSalvage).salvagedDecks)
      ).toEqual(['salvaged']);
    }
  );

  it.each(modes)(
    'sends no call after the credit stop (%s)',
    async (mode, html, options) => {
      answerBy({
        ABCD: cutOffWithNothing,
        AB: () => deckAnswer('from AB'),
        CD: cutOffWithNothing,
        C: () => deckAnswer('from C'),
        D: () => outOfCredits,
      });

      await convertIn(mode, html, options);

      expect(sentPieces.sort()).toEqual(['AB', 'ABCD', 'C', 'CD', 'D']);
    }
  );

  it('in comprehensive mode, a credit stop on a top-up quarter keeps the first round and the top-up cards', async () => {
    let wholeChunkCalls = 0;
    answerBy({
      ABCD: () =>
        wholeChunkCalls++ === 0
          ? deckAnswer('first round')
          : cutOffWithNothing(),
      AB: () => deckAnswer('top-up AB'),
      CD: cutOffWithNothing,
      C: () => deckAnswer('top-up C'),
      D: () => outOfCredits,
    });

    const caught = await convert(htmlFourBlocks, {
      comprehensive: true,
      isPaying: true,
    });

    expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
    expect(
      frontsOf((caught as AiCreditsTrippedWithSalvage).salvagedDecks).sort()
    ).toEqual(['first round', 'top-up AB', 'top-up C']);
  });
});
