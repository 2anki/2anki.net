import { vi } from 'vitest';
import * as trackModule from '../../services/events/track';
import { buildConversionCacheKey } from './conversionResultCache';
import { deterministicId } from './deterministicId';
import { AiCreditsExhaustedError } from './aiSpendGuard';
import {
  AiCreditsTrippedWithSalvage,
  CHUNK_SIZE,
  CONVERSION_MODEL,
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  buildUserContentBlocks,
  generateDeckInfo,
  type DeckInfo,
  type GenerateDeckInfoOptions,
} from './ClaudeService';
import { prepareDocument } from './prepareDocument';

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

const TRUNCATED = {
  content: [],
  stop_reason: 'max_tokens',
  usage: { input_tokens: 100, output_tokens: 32768 },
};

function streamOf(response: unknown) {
  return {
    on: vi.fn().mockReturnThis(),
    finalMessage: vi.fn().mockResolvedValue(response),
  };
}

const DECK_LINE = 'Deck: put every card in the deck "Photosynthesis"';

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

const FILLER = `<p>${'x'.repeat(990)}</p>`;
const HALF_CHUNK = FILLER.repeat(
  Math.floor((CHUNK_SIZE * 0.45) / FILLER.length)
);
const FULL_CHUNK_REQUEST = CHUNK_SIZE * 0.6;

function threeChunkDocument(head: string, heading: string): string {
  return `<html><head>${head}</head><body>${heading}${HALF_CHUNK}<p>MARKONE</p>${HALF_CHUNK}${HALF_CHUNK}<p>MARKTWO</p>${HALF_CHUNK}${HALF_CHUNK}<p>MARKTHREE</p>${HALF_CHUNK}</body></html>`;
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

  it('gives the document deck the id of its own name', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Plant biology', q: 'Q1' }],
      MARKTWO: [{ deck: 'Photosynthesis in plants', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Light reactions', q: 'Q3' }],
    });

    const decks = await run(DOCUMENT);

    expect(decks).toHaveLength(1);
    expect(decks[0].id).toBe(deterministicId('Photosynthesis'));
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
        'Deck: put every card in the deck "Photosynthesis"'
      );
      expect(userText(request)).toContain(
        'must start with "Photosynthesis::".'
      );
    }
  });

  it('sends the system prompt unchanged', async () => {
    answerChunksByMarker({ MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }] });

    await run(DOCUMENT);

    for (const request of sentRequests()) {
      expect(request.system).toEqual([{ type: 'text', text: SYSTEM_PROMPT }]);
    }
  });

  it('keeps the one name every chunk chose, such as one a user instruction asked for', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'My biology deck', q: 'Q1' }],
      MARKTWO: [{ deck: 'My biology deck::Calvin cycle', q: 'Q2' }],
      MARKTHREE: [{ deck: 'My biology deck', q: 'Q3' }],
    });

    const decks = await generateDeckInfo(
      DOCUMENT,
      [],
      'Name the deck My biology deck'
    );

    expect(decks.map((d) => d.name).sort()).toEqual([
      'My biology deck',
      'My biology deck::Calvin cycle',
    ]);
    expect(decks[0].id).toBe(deterministicId(decks[0].name));
  });

  it('gives the name to both halves of a truncated chunk', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const content = params.messages[0].content[0].text;
      if (
        content.includes('Photosynthesis</h1>') &&
        content.length > FULL_CHUNK_REQUEST
      ) {
        return streamOf(TRUNCATED);
      }
      return streamOf(
        answerWith([
          {
            deck: content.includes('MARKTHREE') ? 'Three' : 'Half',
            q: `Q${content.length}`,
          },
        ])
      );
    });

    const decks = await run(DOCUMENT);

    const requests = sentRequests();
    expect(requests).toHaveLength(5);
    for (const request of requests) {
      expect(userText(request)).toContain(DECK_LINE);
    }
    expect(decks.map((d) => d.name)).toEqual(['Photosynthesis']);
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
        'Deck: put every card in the deck "Biology: Cells"'
      );
    }
    expect(new Set(decks.map((d) => d.name.split('::')[0]))).toEqual(
      new Set(['Biology: Cells'])
    );
    expect(decks.map((d) => d.name).sort()).toEqual([
      'Biology: Cells',
      'Biology: Cells::Meiosis',
      'Biology: Cells::Mitosis',
    ]);
  });

  it('never offers a sub-deck form with three colons for an h1 ending in a colon', async () => {
    answerChunksByMarker({ MARKONE: [{ deck: 'Biology::Cells', q: 'Q1' }] });

    const decks = await run(threeChunkDocument('', '<h1>Biology:</h1>'));

    for (const request of sentRequests()) {
      expect(userText(request)).toContain('must start with "Biology::".');
      expect(userText(request)).not.toContain(':::');
    }
    expect(decks.map((d) => d.name)).toEqual(['Biology::Cells']);
  });

  it('collapses line breaks in the h1 before it names the deck', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Other', q: 'Q1' }],
      MARKTWO: [{ deck: 'Another', q: 'Q2' }],
    });

    const decks = await run(
      threeChunkDocument('', '<h1>Cell\n\n  biology</h1>')
    );

    expect(decks.map((d) => d.name)).toEqual(['Cell biology']);
  });

  it('makes one deck named by the first chunk when no name can be found', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'One', q: 'Q1' }],
      MARKTWO: [{ deck: 'Two', q: 'Q2' }],
      MARKTHREE: [{ deck: 'One::Three', q: 'Q3' }],
    });

    const decks = await run(threeChunkDocument('', ''));

    expect(decks.map((d) => d.name).sort()).toEqual(['One', 'One::Three']);
    expect(decks.flatMap((d) => d.cards.map((c) => c.name)).sort()).toEqual([
      'Q1',
      'Q2',
      'Q3',
    ]);
    for (const request of sentRequests()) {
      expect(userText(request)).not.toContain(
        'Deck: put every card in the deck'
      );
    }
  });

  it('makes one deck of a document shorter than the old 40,000-character chunk that is now sent as several', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Untitled Deck', q: 'Q1' }],
      MARKTWO: [{ deck: 'Cells', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Genes', q: 'Q3' }],
    });
    const html = threeChunkDocument('', '');
    expect(html.length).toBeGreaterThan(CHUNK_SIZE * 2);
    expect(html.length).toBeLessThan(40_000);

    const decks = await run(html);

    expect(mockStreamFn).toHaveBeenCalledTimes(3);
    expect(decks.map((d) => d.name)).toEqual(['Cells']);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual([
      'Q1',
      'Q2',
      'Q3',
    ]);
  });

  it('makes one deck on the comprehensive (floor v1) path when no name can be found', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Cells', q: 'Q1' }],
      MARKTWO: [{ deck: 'Genes', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Proteins', q: 'Q3' }],
    });

    const decks = await run(threeChunkDocument('', ''), {
      isPaying: true,
      comprehensive: true,
    });

    expect(new Set(decks.map((d) => d.name.split('::')[0]))).toEqual(
      new Set(['Cells'])
    );
    expect(decks.flatMap((d) => d.cards.map((c) => c.name))).toEqual(
      expect.arrayContaining(['Q1', 'Q2', 'Q3'])
    );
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

  it('gives a floor v1 top-up round the deck name too', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Photosynthesis', q: 'Q1' }],
      MARKTWO: [{ deck: 'Other', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Third', q: 'Q3' }],
    });

    await run(DOCUMENT, { isPaying: true, comprehensive: true });

    const topUps = sentRequests().filter((request) =>
      userText(request).includes('Do NOT repeat any of these fronts')
    );
    expect(topUps.length).toBeGreaterThan(0);
    for (const request of topUps) {
      expect(userText(request)).toContain(DECK_LINE);
    }
  });

  it('puts each section of a heading-driven document under the document deck as a sub-deck', async () => {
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
    expect(decks.map((d) => d.name).sort()).toEqual([
      'Photosynthesis::First section',
      'Photosynthesis::Second section',
    ]);
  });

  it('keeps each section of an unnamed heading-driven document as its own deck', async () => {
    answerChunksByMarker({
      'First section': [{ deck: 'First section', q: 'Q1' }],
      'Second section': [{ deck: 'Second section', q: 'Q2' }],
    });

    const decks = await generateDeckInfo(
      '<html><body><h2>First section</h2><p>One fact.</p><h2>Second section</h2><p>Another fact.</p></body></html>',
      [],
      undefined,
      undefined,
      'heading-driven'
    );

    expect(mockStreamFn).toHaveBeenCalledTimes(2);
    expect(decks.map((d) => d.name).sort()).toEqual([
      'First section',
      'Second section',
    ]);
  });
});

describe('generateDeckInfo — a single-chunk document is unchanged', () => {
  const SINGLE_CHUNK =
    '<html><head><title>Cell biology</title></head><body><h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p></body></html>';

  it('sends the user message it sent before the fix, with no deck line', async () => {
    answerChunksByMarker({
      Chlorophyll: [{ deck: 'Something else', q: 'Q1' }],
    });

    const decks = await run(SINGLE_CHUNK, { sourceFileName: 'cells.html' });

    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    const [request] = sentRequests();
    expect(request.messages[0].content).toEqual([
      {
        type: 'text',
        text: 'Convert this HTML content into the compact deck JSON:\n\n<h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p>',
        cache_control: { type: 'ephemeral' },
      },
    ]);
    expect(request.system).toEqual([{ type: 'text', text: SYSTEM_PROMPT }]);
    expect(decks.map((d) => d.name)).toEqual(['Something else']);
  });

  it('names only the halves when a single chunk is cut off at max_tokens', async () => {
    const half = (marker: string) => `<p>${marker} ${'z'.repeat(1_000)}</p>`;
    const html = `<html><body><h1>Photosynthesis</h1>${half('FIRSTHALF')}${half('SECONDHALF')}</body></html>`;
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      if (text.includes('FIRSTHALF') && text.includes('SECONDHALF')) {
        return streamOf(TRUNCATED);
      }
      return streamOf(
        answerWith([
          {
            deck: text.includes('FIRSTHALF') ? 'Light' : 'Dark',
            q: text.includes('FIRSTHALF') ? 'Q1' : 'Q2',
          },
        ])
      );
    });

    const decks = await run(html);

    const [first, ...halves] = sentRequests();
    expect(first.messages[0].content).toEqual(
      buildUserContentBlocks(prepareDocument(html).stripped, [], undefined, '')
    );
    expect(halves).toHaveLength(2);
    for (const request of halves) {
      expect(userText(request)).toContain(DECK_LINE);
    }
    expect(decks.map((d) => d.name)).toEqual(['Photosynthesis']);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual(['Q1', 'Q2']);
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
        provider: 'anthropic',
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
      provider: 'anthropic',
      model: CONVERSION_MODEL,
      promptVersion: PROMPT_VERSION,
    });
    expect(store.get).toHaveBeenCalledWith(
      buildConversionCacheKey({
        content: DOCUMENT,
        mediaFiles: [],
        provider: 'anthropic',
        model: CONVERSION_MODEL,
        promptVersion: PROMPT_VERSION,
        documentDeckName: 'Photosynthesis',
      })
    );
    expect(store.get).not.toHaveBeenCalledWith(keyBeforeTheFix);
  });
});

function memoryCache() {
  const entries = new Map<string, DeckInfo[]>();
  return {
    entries,
    get: vi.fn(async (key: string) => entries.get(key)),
    save: vi.fn(async (entry: { key: string; result: DeckInfo[] }) => {
      entries.set(entry.key, entry.result);
    }),
  };
}

function withStopReason(stopReason: string, decks: ChunkAnswer) {
  return { ...answerWith(decks), stop_reason: stopReason };
}

describe('generateDeckInfo — the cache never keeps a name its key lacks', () => {
  const half = (marker: string) => `<p>${marker} ${'z'.repeat(1_000)}</p>`;

  function truncateWholeAnswerHalves() {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      if (text.includes('FIRSTHALF') && text.includes('SECONDHALF')) {
        return streamOf(TRUNCATED);
      }
      return streamOf(
        answerWith([
          {
            deck: text.includes('FIRSTHALF') ? 'Light' : 'Dark',
            q: text.includes('FIRSTHALF') ? 'Q1' : 'Q2',
          },
        ])
      );
    });
  }

  it('never names the halves of a single chunk after a title that is the file name', async () => {
    const html = `<html><head><title>grades.xlsx</title></head><body>${half('FIRSTHALF')}${half('SECONDHALF')}</body></html>`;
    truncateWholeAnswerHalves();

    const decks = await run(html, { sourceFileName: 'grades.xlsx.html' });

    expect(decks.map((d) => d.name).sort()).toEqual(['Dark', 'Light']);
    for (const request of sentRequests()) {
      expect(userText(request)).not.toContain('put every card in the deck');
    }
  });

  it('never names the halves of a single chunk after the file, so the result caches once', async () => {
    const html = `<html><body>${half('FIRSTHALF')}${half('SECONDHALF')}</body></html>`;
    truncateWholeAnswerHalves();
    const store = memoryCache();

    const first = await run(html, {
      sourceFileName: 'alpha notes.html',
      conversionResultCache: store,
    });
    const second = await run(html, {
      sourceFileName: 'beta notes.html',
      conversionResultCache: store,
    });

    expect(first.map((d) => d.name).sort()).toEqual(['Dark', 'Light']);
    expect(second.map((d) => d.name).sort()).toEqual(['Dark', 'Light']);
    for (const request of sentRequests()) {
      expect(userText(request)).not.toContain(
        'Deck: put every card in the deck'
      );
    }
    expect(store.save).toHaveBeenCalledTimes(1);
  });

  it('still caches a truncated single chunk named by its own heading', async () => {
    const html = `<html><body><h1>Photosynthesis</h1>${half('FIRSTHALF')}${half('SECONDHALF')}</body></html>`;
    truncateWholeAnswerHalves();
    const store = memoryCache();

    await run(html, {
      sourceFileName: 'alpha notes.html',
      conversionResultCache: store,
    });

    expect(store.save).toHaveBeenCalledTimes(1);
  });
});

describe('generateDeckInfo — partial chunks stay partial after rooting', () => {
  it('does not cache a chunked document when one chunk was declined partway', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      if (text.includes('MARKTWO')) {
        return streamOf(
          withStopReason('refusal', [{ deck: 'Declined', q: 'Q2' }])
        );
      }
      return streamOf(
        answerWith([
          {
            deck: text.includes('MARKONE') ? 'Photosynthesis' : 'Other',
            q: text.includes('MARKONE') ? 'Q1' : 'Q3',
          },
        ])
      );
    });
    const store = memoryCache();

    const decks = await run(DOCUMENT, { conversionResultCache: store });

    expect(decks.map((d) => d.name)).toEqual(['Photosynthesis']);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('does not cache a comprehensive run when one chunk was declined partway', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      if (text.includes('MARKTWO')) {
        return streamOf(
          withStopReason('refusal', [{ deck: 'Declined', q: 'Q2' }])
        );
      }
      return streamOf(answerWith([{ deck: 'Other', q: `Q${text.length}` }]));
    });
    const store = memoryCache();

    await run(DOCUMENT, {
      isPaying: true,
      comprehensive: true,
      conversionResultCache: store,
    });

    expect(store.save).not.toHaveBeenCalled();
  });

  it('roots the cards salvaged from a truncated chunk whose halves failed', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      const content = params.messages[0].content[0].text;
      if (text.includes('MARKTWO') && content.length > FULL_CHUNK_REQUEST) {
        return streamOf(
          withStopReason('max_tokens', [{ deck: 'Salvaged', q: 'Q2' }])
        );
      }
      if (!text.includes('MARKONE') && !text.includes('MARKTHREE')) {
        return {
          on: vi.fn().mockReturnThis(),
          finalMessage: vi.fn().mockRejectedValue(new Error('half failed')),
        };
      }
      return streamOf(
        answerWith([
          {
            deck: text.includes('MARKONE') ? 'Photosynthesis' : 'Other',
            q: text.includes('MARKONE') ? 'Q1' : 'Q3',
          },
        ])
      );
    });

    const decks = await run(DOCUMENT);

    expect(decks.map((d) => d.name)).toEqual(['Photosynthesis']);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual([
      'Q1',
      'Q2',
      'Q3',
    ]);
  });
});

describe('generateDeckInfo — credit trip mid-document', () => {
  it('roots the decks it salvages under the document deck', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      if (text.includes('MARKTHREE')) {
        return {
          on: vi.fn().mockReturnThis(),
          finalMessage: vi
            .fn()
            .mockRejectedValue(new AiCreditsExhaustedError()),
        };
      }
      return streamOf(
        answerWith([
          {
            deck: text.includes('MARKONE') ? 'Plant biology' : 'Light::Calvin',
            q: text.includes('MARKONE') ? 'Q1' : 'Q2',
          },
        ])
      );
    });

    const caught = await run(DOCUMENT).catch((err: unknown) => err);

    expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
    expect(
      (caught as AiCreditsTrippedWithSalvage).salvagedDecks
        .map((d) => d.name)
        .sort()
    ).toEqual(['Photosynthesis', 'Photosynthesis::Calvin']);
  });

  it.each([
    ['default', undefined],
    ['comprehensive (floor v1)', { isPaying: true, comprehensive: true }],
  ])(
    'ships one deck when an unnamed document trips on its third chunk (%s)',
    async (_path, options) => {
      mockStreamFn.mockImplementation((params: StreamParams) => {
        const text = userText(params);
        if (text.includes('MARKTHREE')) {
          return {
            on: vi.fn().mockReturnThis(),
            finalMessage: vi
              .fn()
              .mockRejectedValue(new AiCreditsExhaustedError()),
          };
        }
        return streamOf(
          answerWith([
            {
              deck: text.includes('MARKONE') ? 'Cells' : 'Genes',
              q: text.includes('MARKONE') ? 'Q1' : 'Q2',
            },
          ])
        );
      });

      const caught = await run(threeChunkDocument('', ''), options).catch(
        (err: unknown) => err
      );

      expect(caught).toBeInstanceOf(AiCreditsTrippedWithSalvage);
      const salvaged = (caught as AiCreditsTrippedWithSalvage).salvagedDecks;
      expect(new Set(salvaged.map((d) => d.name.split('::')[0]))).toEqual(
        new Set(['Cells'])
      );
      expect(
        salvaged.flatMap((d) => d.cards.map((c) => c.name)).sort()
      ).toEqual(['Q1', 'Q2']);
    }
  );
});

describe('generateDeckInfo — heading-driven sections keep their sub-deck', () => {
  const SECTIONS =
    '<html><body><h1>Photosynthesis</h1><h2>First section</h2><p>One fact.</p><h2>Second section</h2><p>Another fact.</p></body></html>';

  const runSections = (html: string) =>
    generateDeckInfo(html, [], undefined, undefined, 'heading-driven');

  function answerEverySection(deckFor: (section: string) => string) {
    mockStreamFn.mockImplementation((params: StreamParams) => {
      const text = userText(params);
      const section = text.includes('First section')
        ? 'First section'
        : 'Second section';
      return streamOf(
        answerWith([{ deck: deckFor(section), q: `Q ${section}` }])
      );
    });
  }

  it("tells each chunk its section's sub-deck", async () => {
    answerEverySection((section) => `Photosynthesis::${section}`);

    await runSections(SECTIONS);

    const sectionLines = new Map([
      [
        'first',
        'Deck: put every card in the deck "Photosynthesis::First section"',
      ],
      [
        'second',
        'Deck: put every card in the deck "Photosynthesis::Second section"',
      ],
    ]);
    const sectionTold = (request: StreamParams) =>
      [...sectionLines].find(([, line]) =>
        userText(request).includes(line)
      )?.[0];

    expect(sentRequests().map(sectionTold).sort()).toEqual(['first', 'second']);
  });

  it('keeps answers that use the section sub-deck', async () => {
    answerEverySection((section) => `Photosynthesis::${section}`);

    const decks = await runSections(SECTIONS);

    expect(decks.map((d) => d.name).sort()).toEqual([
      'Photosynthesis::First section',
      'Photosynthesis::Second section',
    ]);
  });

  it('puts a bare document-deck answer under its section', async () => {
    answerEverySection(() => 'Photosynthesis');

    const decks = await runSections(SECTIONS);

    expect(decks.map((d) => d.name).sort()).toEqual([
      'Photosynthesis::First section',
      'Photosynthesis::Second section',
    ]);
  });

  it('does not double a section that was split into two chunks, root from the file name', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) =>
      streamOf(
        answerWith([{ deck: 'Anchor', q: `Q${userText(params).length}` }])
      )
    );
    const html = `<html><body><h2>Anchor</h2><p>${'w '.repeat(25_000)}</p><p>${'v '.repeat(25_000)}</p></body></html>`;

    const decks = await generateDeckInfo(
      html,
      [],
      undefined,
      undefined,
      'heading-driven',
      undefined,
      undefined,
      { sourceFileName: 'Root.html' }
    );

    expect(mockStreamFn.mock.calls.length).toBeGreaterThan(1);
    expect(decks.map((d) => d.name)).toEqual(['Root::Anchor']);
  });

  it('does not double a section that was split into two chunks', async () => {
    mockStreamFn.mockImplementation((params: StreamParams) =>
      streamOf(
        answerWith([{ deck: 'Anchor', q: `Q${userText(params).length}` }])
      )
    );
    const html = `<html><head><title>Root</title></head><body><h2>Anchor</h2><p>${'w '.repeat(25_000)}</p><p>${'v '.repeat(25_000)}</p></body></html>`;

    const decks = await runSections(html);

    expect(mockStreamFn.mock.calls.length).toBeGreaterThan(1);
    expect(decks.map((d) => d.name)).toEqual(['Root::Anchor']);
  });
});

describe('generateDeckInfo — single chunk on the other paths', () => {
  const ONE_CHUNK =
    '<html><body><h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p></body></html>';
  const HEADING_EXPECTED_CONTENT = [
    {
      type: 'text',
      text: 'Convert this HTML content into the compact deck JSON:\n\n<h1>Light</h1>\nChlorophyll absorbs light.',
      cache_control: { type: 'ephemeral' },
    },
    {
      type: 'text',
      text: "\n\nCard style: For each chunk, produce 2–6 cards. Each card's front references this chunk's heading; each card's back holds one fact.",
    },
  ];
  const EXPECTED_CONTENT = [
    {
      type: 'text',
      text: 'Convert this HTML content into the compact deck JSON:\n\n<h1>Photosynthesis</h1><p>Chlorophyll absorbs light.</p>',
      cache_control: { type: 'ephemeral' },
    },
  ];

  it('sends a comprehensive (floor v1) single chunk with no deck line', async () => {
    answerChunksByMarker({ Chlorophyll: [{ deck: 'Cells', q: 'Q1' }] });

    await run(ONE_CHUNK, { isPaying: true, comprehensive: true });

    expect(sentRequests()[0].messages[0].content).toEqual(EXPECTED_CONTENT);
  });

  it('sends a heading-driven single section with no deck line, though it has a title and a file name', async () => {
    answerChunksByMarker({ Chlorophyll: [{ deck: 'Cells', q: 'Q1' }] });

    await generateDeckInfo(
      '<html><head><title>Light notes</title></head><body><h2>Light</h2><p>Chlorophyll absorbs light.</p></body></html>',
      [],
      undefined,
      undefined,
      'heading-driven',
      undefined,
      undefined,
      { sourceFileName: 'light notes.html' }
    );

    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    expect(sentRequests()[0].messages[0].content).toEqual(
      HEADING_EXPECTED_CONTENT
    );
  });
});

describe('generateDeckInfo — connector text with a placeholder file name', () => {
  it('sends no deck line when the only name is the placeholder deck.md', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: 'Cells', q: 'Q1' }],
      MARKTWO: [{ deck: 'Genes', q: 'Q2' }],
      MARKTHREE: [{ deck: 'Cells', q: 'Q3' }],
    });

    const decks = await run(threeChunkDocument('', ''), {
      sourceFileName: 'deck.md',
    });

    expect(mockStreamFn).toHaveBeenCalledTimes(3);
    for (const request of sentRequests()) {
      expect(userText(request)).not.toContain(
        'Deck: put every card in the deck'
      );
    }
    expect(decks.map((d) => d.name)).toEqual(['Cells']);
    expect(decks[0].cards.map((c) => c.name).sort()).toEqual([
      'Q1',
      'Q2',
      'Q3',
    ]);
  });
});

describe('generateDeckInfo — a name that ends in a legacy joiner', () => {
  const withJoiner = String.fromCodePoint(0xd05, 0xd35, 0xd28, 0xd4d, 0x200d);
  const withoutJoiner = withJoiner.slice(0, -1);

  it.each([
    ['default', {}],
    ['comprehensive', { isPaying: true, comprehensive: true }],
  ])(
    'keeps the joiner on the one deck of a %s document whose chunks drop it',
    async (_path, options) => {
      answerChunksByMarker({
        MARKONE: [{ deck: withoutJoiner, q: 'Q1' }],
        MARKTWO: [{ deck: withJoiner, q: 'Q2' }],
        MARKTHREE: [{ deck: withoutJoiner, q: 'Q3' }],
      });

      const decks = await run(
        threeChunkDocument('', `<h1>${withJoiner}</h1>`),
        options
      );

      expect(decks.map((d) => d.name)).toEqual([withJoiner]);
    }
  );

  it('keeps the joiner of a name that comes from the source file', async () => {
    answerChunksByMarker({
      MARKONE: [{ deck: withoutJoiner, q: 'Q1' }],
      MARKTWO: [{ deck: withoutJoiner, q: 'Q2' }],
      MARKTHREE: [{ deck: withoutJoiner, q: 'Q3' }],
    });

    const decks = await run(threeChunkDocument('', ''), {
      sourceFileName: `${withJoiner}.html`,
    });

    expect(decks.map((d) => d.name)).toEqual([withJoiner]);
  });

  it('keeps a heading-driven section whose answer drops the joiner', async () => {
    answerChunksByMarker({
      'One fact': [{ deck: `${withoutJoiner}::Sub`, q: 'Q1' }],
      'Another fact': [{ deck: 'Second section', q: 'Q2' }],
    });

    const decks = await generateDeckInfo(
      `<html><body><h1>Photosynthesis</h1><h2>${withJoiner}</h2><p>One fact.</p><h2>Second section</h2><p>Another fact.</p></body></html>`,
      [],
      undefined,
      undefined,
      'heading-driven'
    );

    expect(decks.map((d) => d.name).sort()).toEqual([
      'Photosynthesis::Second section',
      `Photosynthesis::${withJoiner}::Sub`,
    ]);
  });
});
