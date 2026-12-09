import { vi } from 'vitest';
import { createHash } from 'node:crypto';
import * as trackModule from '../../services/events/track';
import { buildConversionCacheKey } from './conversionResultCache';
import {
  CONVERSION_MODEL,
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  expandCompactDeckInfo,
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
      return { messages: { stream: mockStreamFn } };
    }),
  };
});

interface StreamParams {
  system: Array<{ type: string; text: string }>;
  messages: Array<{ content: Array<{ type: string; text: string }> }>;
}

type ChunkAnswer = Array<{ deck: string; q: string }>;

function userText(params: StreamParams): string {
  return params.messages[0].content.map((block) => block.text).join('');
}

function answerWith(decks: ChunkAnswer) {
  return {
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
  };
}

function answerChunksByMarker(answers: Record<string, ChunkAnswer>) {
  mockStreamFn.mockImplementation((params: StreamParams) => {
    const text = userText(params);
    const marker = Object.keys(answers).find((m) => text.includes(m));
    return {
      on: vi.fn().mockReturnThis(),
      finalMessage: vi
        .fn()
        .mockResolvedValue(answerWith(marker ? answers[marker] : [])),
    };
  });
}

const HALF_CHUNK = 'x'.repeat(19_990);

function threeChunkDocument(head: string, heading: string): string {
  return `<html><head>${head}</head><body>${heading}<p>${HALF_CHUNK} MARKONE ${HALF_CHUNK}</p><p>${HALF_CHUNK} MARKTWO ${HALF_CHUNK}</p><p>MARKTHREE ${HALF_CHUNK}</p></body></html>`;
}

const DOCUMENT = threeChunkDocument(
  '<title>Ignored title</title>',
  '<h1>Photosynthesis</h1>'
);

const run = (html: string, options?: GenerateDeckInfoOptions) =>
  generateDeckInfo(
    html,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    options
  );

function sentRequests(): StreamParams[] {
  return mockStreamFn.mock.calls.map((call) => call[0] as StreamParams);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(trackModule, 'track').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('generateDeckInfo — one deck per chunked document', () => {
  it('ends a three-chunk document whose chunks chose three names as one deck with every card', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }],
      MARKTWO: [{ deck: 'Photosynthesis in plants', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Light reactions', q: 'Q3' }],
    });

    const decks = await run(DOCUMENT);

    expect(mockStreamFn).toHaveBeenCalledTimes(3);
    expect(decks.map((d) => d.name)).toEqual(['Photosynthesis']);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual([
      'Q1',
      'Q2',
      'Q3',
    ]);
  });

  it('gives the document deck the id a deck of that name has', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Plant biology', q: 'Q1' }],
      MARKTWO: [{ deck: 'Photosynthesis in plants', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Light reactions', q: 'Q3' }],
    });

    const decks = await run(DOCUMENT);

    const [expected] = expandCompactDeckInfo(
      [{ deck: 'Photosynthesis', cards: [] }],
      [],
      null
    );
    expect(decks).toHaveLength(1);
    expect(decks[0].id).toBe(expected.id);
  });

  it('puts sub-decks from different chunks under the one document deck', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }],
      MARKTWO: [{ deck: 'Plant biology::Calvin cycle', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Photosynthesis::Light reactions', q: 'Q3' }],
    });

    const decks = await run(DOCUMENT);

    expect(decks.map((d) => d.name).sort()).toEqual([
      'Photosynthesis',
      'Photosynthesis::Calvin cycle',
      'Photosynthesis::Light reactions',
    ]);
  });

  it('merges the cards of a sub-deck two chunks both named', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Photosynthesis::Calvin cycle', q: 'Q1' }],
      MARKTWO: [{ deck: 'Plants::Calvin cycle', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Photosynthesis', q: 'Q3' }],
    });

    const decks = await run(DOCUMENT);

    const subDeck = decks.filter(
      (d) => d.name === 'Photosynthesis::Calvin cycle'
    );
    expect(subDeck).toHaveLength(1);
    expect(subDeck[0].cards.map((c) => c.name).sort()).toEqual(['Q1', 'Q2']);
  });

  it("tells every chunk the document's deck name in the user message", async () => {
    answerChunksByMarker({});

    await run(DOCUMENT).catch(() => undefined);

    const requests = sentRequests();
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(userText(request)).toContain(
        'Put every card in the deck "Photosynthesis"'
      );
      expect(userText(request)).toContain('"Photosynthesis::<section>"');
    }
  });

  it('leaves the system prompt and its digest as they are', async () => {
    answerChunksByMarker({ MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }] });

    await run(DOCUMENT);

    for (const request of sentRequests()) {
      expect(request.system).toEqual([{ type: 'text', text: SYSTEM_PROMPT }]);
    }
    expect(PROMPT_VERSION).toBe('739e3b3a9fe0');
  });

  it('names the deck after the <title> when the document has no h1', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'One', q: 'Q1' }],
      MARKTWO: [{ deck: 'Two', q: 'Q2' }],
    });

    const decks = await run(
      threeChunkDocument('<title>Cell biology</title>', '')
    );

    expect(decks.map((d) => d.name)).toEqual(['Cell biology']);
  });

  it.each([
    ['notes/Lecture 4 0123456789abcdef0123456789abcdef.html', 'Lecture 4'],
    ['week 3.pdf.html', 'week 3'],
    ['chapter.md', 'chapter'],
  ])(
    'falls back to the uploaded file name %s when the document has no h1 or title',
    async (sourceFileName, expected) => {
      answerChunksByMarker({
        MARKONE: [{ deck: 'One', q: 'Q1' }],
        MARKTWO: [{ deck: 'Two', q: 'Q2' }],
      });

      const decks = await run(threeChunkDocument('', ''), { sourceFileName });

      expect(decks.map((d) => d.name)).toEqual([expected]);
    }
  );

  it('caps an oversized h1 so each chunk message grows by a bounded amount', async () => {
    answerChunksByMarker({
      MARKTWO: [{ deck: 'Two', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Three', q: 'Q3' }],
    });

    const decks = await run(
      threeChunkDocument('', `<h1>${'long '.repeat(6_000)}</h1>`)
    );

    const requests = sentRequests();
    expect(requests.length).toBeGreaterThan(1);
    for (const request of requests) {
      expect(request.messages[0].content).toHaveLength(2);
      expect(request.messages[0].content[1].text.length).toBeLessThan(400);
    }
    for (const deck of decks) {
      expect(deck.name.length).toBeLessThanOrEqual(120);
    }
  });

  it('roots every deck under an h1 holding :: as one top-level deck', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Biology::Cells::Mitosis', q: 'Q1' }],
      MARKTWO: [{ deck: 'Biology: Cells::Meiosis', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Biology', q: 'Q3' }],
    });

    const decks = await run(threeChunkDocument('', '<h1>Biology::Cells</h1>'));

    for (const request of sentRequests()) {
      expect(userText(request)).toContain(
        'Put every card in the deck "Biology: Cells"'
      );
    }
    expect(new Set(decks.map((d) => d.name.split('::')[0]))).toEqual(
      new Set(['Biology: Cells'])
    );
    expect(decks.map((d) => d.name).sort()).toEqual([
      'Biology: Cells',
      'Biology: Cells::Cells::Mitosis',
      'Biology: Cells::Meiosis',
    ]);
  });

  it('collapses line breaks in the h1 before it names the deck', async () => {
    answerChunksByMarker({ MARKONE: [{ deck: 'Other', q: 'Q1' }] });

    const decks = await run(
      threeChunkDocument('', '<h1>Cell\n\n  biology</h1>')
    );

    expect(decks.map((d) => d.name)).toEqual(['Cell biology']);
  });

  it('keeps the chunk names as they are when no name can be found', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'One', q: 'Q1' }],
      MARKTWO: [{ deck: 'Two', q: 'Q2' }],
    });

    const decks = await run(threeChunkDocument('', ''));

    expect(decks.map((d) => d.name).sort()).toEqual(['One', 'Two']);
    for (const request of sentRequests()) {
      expect(userText(request)).not.toContain('Put every card in the deck');
    }
  });

  it('roots the comprehensive (floor v1) path under the document deck too', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }],
      MARKTWO: [{ deck: 'Photosynthesis in plants', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Plants::Light reactions', q: 'Q3' }],
    });

    const decks = await run(DOCUMENT, {
      isPaying: true,
      comprehensive: true,
    });

    expect(new Set(decks.map((d) => d.name.split('::')[0]))).toEqual(
      new Set(['Photosynthesis'])
    );
    expect(decks.flatMap((d) => d.cards.map((c) => c.name))).toEqual(
      expect.arrayContaining(['Q1', 'Q2', 'Q3'])
    );
  });

  it('roots a heading-driven document of several sections under the document deck', async () => {
    answerChunksByMarker({
      'First section': [{ deck: 'First section', q: 'Q1' }],
      'Second section': [{ deck: 'Second section', q: 'Q2' }],
    });

    const decks = await generateDeckInfo(
      '<html><body><h1>Photosynthesis</h1><h2>First section</h2><p>One fact.</p><h2>Second section</h2><p>Another fact.</p></body></html>',
      [],
      undefined,
      undefined,
      'heading-driven'
    );

    expect(mockStreamFn).toHaveBeenCalledTimes(2);
    expect(decks.map((d) => d.name)).toEqual(['Photosynthesis']);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual(['Q1', 'Q2']);
  });
});

describe('generateDeckInfo — a single-chunk document is unchanged', () => {
  const SINGLE_CHUNK =
    '<html><head><title>Cell biology</title></head><body><h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p></body></html>';

  it('sends the same request it sent before the fix', async () => {
    answerChunksByMarker({
      Chlorophyll: [{ deck: 'Something else', q: 'Q1' }],
    });

    const decks = await run(SINGLE_CHUNK, { sourceFileName: 'cells.html' });

    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    const digest = createHash('sha256')
      .update(JSON.stringify(mockStreamFn.mock.calls[0][0]))
      .digest('hex');
    expect(digest).toBe(
      'fdb01fb5407b1ee1c6a8dfaa27d6b9644c117af4db76a9a8dd4e01ac84e6bb5b'
    );
    expect(decks.map((d) => d.name)).toEqual(['Something else']);
  });

  it('keeps the conversion cache key it had before the fix', async () => {
    answerChunksByMarker({ Chlorophyll: [{ deck: 'Cells', q: 'Q1' }] });
    const store = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
    };

    await run(SINGLE_CHUNK, {
      sourceFileName: 'cells.html',
      conversionResultCache: store,
    });

    expect(store.get).toHaveBeenCalledWith(
      buildConversionCacheKey({
        content: SINGLE_CHUNK,
        mediaFiles: [],
        model: CONVERSION_MODEL,
        promptVersion: PROMPT_VERSION,
      })
    );
  });
});

describe('generateDeckInfo — cache key of a chunked document', () => {
  it('folds the document deck name into the key so decks cached before the fix are not served', async () => {
    answerChunksByMarker({ MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }] });
    const store = {
      get: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
    };

    await run(DOCUMENT, { conversionResultCache: store });

    const keyBeforeTheFix = buildConversionCacheKey({
      content: DOCUMENT,
      mediaFiles: [],
      model: CONVERSION_MODEL,
      promptVersion: PROMPT_VERSION,
    });
    expect(store.get).toHaveBeenCalledWith(
      buildConversionCacheKey({
        content: DOCUMENT,
        mediaFiles: [],
        model: CONVERSION_MODEL,
        promptVersion: PROMPT_VERSION,
        documentDeckName: 'Photosynthesis',
      })
    );
    expect(store.get).not.toHaveBeenCalledWith(keyBeforeTheFix);
  });
});
