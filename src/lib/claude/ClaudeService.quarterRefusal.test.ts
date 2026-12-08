import { vi } from 'vitest';
import { CHUNK_SIZE, generateDeckInfo, type DeckInfo } from './ClaudeService';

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

function declined() {
  return {
    content: [],
    stop_reason: 'refusal',
    usage: { input_tokens: 51, output_tokens: 0 },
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

const sentPieces: string[] = [];

function answerBy(answers: Record<string, () => unknown>) {
  mockStreamFn.mockImplementation((params: { messages: unknown }) => {
    const piece = markersIn(params);
    sentPieces.push(piece);
    return {
      on: vi.fn().mockReturnThis(),
      finalMessage: vi
        .fn()
        .mockResolvedValue((answers[piece] ?? (() => deckAnswer('top-up')))()),
    };
  });
}

function frontsOf(result: DeckInfo[]): string[] {
  return result.flatMap((deck) => deck.cards.map((card) => card.name));
}

const comprehensivePaying = { comprehensive: true, isPaying: true };

function runComprehensive() {
  return generateDeckInfo(
    htmlFourBlocks,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    comprehensivePaying
  );
}

describe('generateDeckInfo — a quarter of a cut-off half is declined', () => {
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

  it('keeps the cards of the half that parsed', async () => {
    answerBy({
      ABCD: cutOffWithNothing,
      AB: () => deckAnswer('from AB'),
      CD: cutOffWithNothing,
      C: declined,
      D: cutOffWithNothing,
    });

    const result = await generateDeckInfo(htmlFourBlocks, []);

    expect(frontsOf(result)).toEqual(['from AB']);
  });

  it('in comprehensive mode, top-ups never resend the chunk', async () => {
    answerBy({
      ABCD: cutOffWithNothing,
      AB: () => deckAnswer('from AB'),
      CD: cutOffWithNothing,
      C: declined,
      D: cutOffWithNothing,
    });

    await runComprehensive();

    expect(sentPieces.filter((piece) => piece === 'ABCD')).toHaveLength(1);
  });

  it('in comprehensive mode, top-ups do resend the chunk when no quarter was declined', async () => {
    let wholeChunkCalls = 0;
    answerBy({
      ABCD: () =>
        wholeChunkCalls++ === 0 ? cutOffWithNothing() : deckAnswer('top-up'),
      AB: () => deckAnswer('from AB'),
      CD: cutOffWithNothing,
      C: cutOffWithNothing,
      D: cutOffWithNothing,
    });

    await runComprehensive();

    expect(
      sentPieces.filter((piece) => piece === 'ABCD').length
    ).toBeGreaterThan(1);
  });
});
