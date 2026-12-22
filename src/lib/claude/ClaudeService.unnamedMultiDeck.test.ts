import { vi } from 'vitest';
import * as trackModule from '../../services/events/track';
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
      return { messages: { stream: mockStreamFn } };
    }),
  };
});

interface StreamParams {
  messages: Array<{ content: Array<{ type: string; text: string }> }>;
}

type ChunkAnswer = Array<{ deck: string; q: string }>;

function answerChunksByMarker(answers: Record<string, ChunkAnswer>) {
  mockStreamFn.mockImplementation((params: StreamParams) => {
    const text = params.messages[0].content.map((b) => b.text).join('');
    const marker = Object.keys(answers).find((m) => text.includes(m));
    const decks = marker == null ? [] : answers[marker];
    return {
      on: vi.fn().mockReturnThis(),
      finalMessage: vi.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              decks.map((d) => ({ deck: d.deck, cards: [{ q: d.q, a: 'A' }] }))
            ),
          },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    };
  });
}

const FILLER = `<p>${'x'.repeat(990)}</p>`;
const HALF_CHUNK = FILLER.repeat(
  Math.floor((CHUNK_SIZE * 0.45) / FILLER.length)
);
const TWO_CHUNK_UNNAMED = `<html><body>${HALF_CHUNK}<p>MARKONE</p>${HALF_CHUNK}${HALF_CHUNK}<p>MARKTWO</p>${HALF_CHUNK}</body></html>`;
const ONE_DECK_PER_CHAPTER = 'one deck per chapter';

function convert(): Promise<DeckInfo[]> {
  return generateDeckInfo(TWO_CHUNK_UNNAMED, [], ONE_DECK_PER_CHAPTER);
}

function cardsByDeck(decks: DeckInfo[]): Record<string, string[]> {
  return Object.fromEntries(
    decks.map((deck) => [deck.name, deck.cards.map((card) => card.name)])
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(trackModule, 'track').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

describe('an unnamed two-chunk document whose first chunk answers a deck per chapter', () => {
  it('nests every chapter under the first, keeping each chapter deck and card', async () => {
    answerChunksByMarker({
      MARKONE: [
        { deck: 'Chapter 1', q: 'Q1' },
        { deck: 'Chapter 2', q: 'Q2' },
      ],
      MARKTWO: [{ deck: 'Chapter 3', q: 'Q3' }],
    });

    const decks = await convert();

    expect(mockStreamFn).toHaveBeenCalledTimes(2);
    expect(cardsByDeck(decks)).toEqual({
      'Chapter 1': ['Q1'],
      'Chapter 1::Chapter 2': ['Q2'],
      'Chapter 1::Chapter 3': ['Q3'],
    });
  });

  it('keeps sub-decks a chapter answered with under that chapter', async () => {
    answerChunksByMarker({
      MARKONE: [
        { deck: 'Chapter 1', q: 'Q1' },
        { deck: 'Chapter 2::Cells', q: 'Q2' },
      ],
      MARKTWO: [{ deck: 'Untitled Deck', q: 'Q3' }],
    });

    const decks = await convert();

    expect(cardsByDeck(decks)).toEqual({
      'Chapter 1': ['Q1', 'Q3'],
      'Chapter 1::Chapter 2::Cells': ['Q2'],
    });
  });
});
