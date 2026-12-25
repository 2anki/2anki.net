import { vi } from 'vitest';
import { buildModernCollection } from '../../test/fixtures/apkg/buildModernCollection';
import { buildTinyApkg } from '../../test/fixtures/apkg/buildTinyApkg';
import ApkgPreviewService, { type DeckSource } from './ApkgPreviewService';
import { ApkgTooLargeError } from './extractApkg';
import { parseCollection } from './parseCollection';
import { resetPreviewMemoryLimitsForTesting } from './previewMemoryLimits';
import { NormalizedCollection } from './types';

beforeEach(() => {
  resetPreviewMemoryLimitsForTesting();
});

const IO_TEMPLATE_QFMT =
  '<div id="image-occlusion-container">{{Image}}<canvas id="image-occlusion-canvas"></canvas></div><script>anki.imageOcclusion.setup();</script>';

function makeIoCollection(): NormalizedCollection {
  const noteType = {
    id: 1,
    name: 'Image Occlusion',
    type: 0 as const,
    css: '.card { font-family: arial; }',
    fields: [
      { name: 'Occlusion', ord: 0 },
      { name: 'Image', ord: 1 },
      { name: 'Header', ord: 2 },
    ],
    templates: [
      {
        name: 'Image Occlusion',
        ord: 0,
        qfmt: IO_TEMPLATE_QFMT,
        afmt: IO_TEMPLATE_QFMT,
      },
    ],
  };

  const note = {
    id: 10,
    mid: 1,
    tags: '',
    fields: [
      'rect:left=0.1:top=0.2:width=0.3:height=0.4:oi=1',
      '<img src="study.png">',
      'Chapter 1',
    ],
  };

  return {
    noteTypes: new Map([[1, noteType]]),
    notes: new Map([[10, note]]),
    decks: new Map([[2, { id: 2, name: 'Biology' }]]),
    cards: [{ id: 100, nid: 10, did: 2, ord: 0 }],
  };
}

const MCQ_TEMPLATE_QFMT =
  '<div class="front">{{Question}}<form id="shuffle"></form></div><script>buildOptions();</script>';
const MCQ_TEMPLATE_AFMT =
  '<div class="back">{{Question}}<form id="shuffle"></form>{{#Extra}}<div>{{Extra}}</div>{{/Extra}}</div><script>buildOptions();</script>';

function makeMcqCollection(
  options: {
    question?: string;
    choices?: string;
    correct?: string;
    extra?: string;
  } = {}
): NormalizedCollection {
  const noteType = {
    id: 1,
    name: 'n2a-mcq',
    type: 0 as const,
    css: '#myCard { display: flex; }',
    fields: [
      { name: 'Question', ord: 0 },
      { name: 'Multiple Choice', ord: 1 },
      { name: 'Correct Answer', ord: 2 },
      { name: 'Extra', ord: 3 },
    ],
    templates: [
      {
        name: 'n2a-mcq',
        ord: 0,
        qfmt: MCQ_TEMPLATE_QFMT,
        afmt: MCQ_TEMPLATE_AFMT,
      },
    ],
  };

  const note = {
    id: 10,
    mid: 1,
    tags: '',
    fields: [
      options.question ?? 'What is the capital of Switzerland?',
      options.choices ?? 'Zurich<br>Bern<br>Geneva<br>Basel',
      options.correct ?? 'Bern',
      options.extra ?? 'Bern has been the capital since 1848.',
    ],
  };

  return {
    noteTypes: new Map([[1, noteType]]),
    notes: new Map([[10, note]]),
    decks: new Map([[2, { id: 2, name: 'Switzerland' }]]),
    cards: [{ id: 100, nid: 10, did: 2, ord: 0 }],
  };
}

function makeParsed(collection: NormalizedCollection) {
  return {
    collection,
    mediaMap: new Map<string, string>(),
    mediaEntries: new Map<string, Buffer>(),
    parsedAt: Date.now(),
  };
}

function makeClozeCollection(cardOrds: number[]): NormalizedCollection {
  const noteType = {
    id: 1,
    name: 'n2a-cloze',
    type: 1 as const,
    css: '',
    fields: [{ name: 'Text', ord: 0 }],
    templates: [
      {
        name: 'Cloze',
        ord: 0,
        qfmt: '{{cloze:Text}}',
        afmt: '{{cloze:Text}}',
      },
    ],
  };

  const note = {
    id: 10,
    mid: 1,
    tags: '',
    fields: ['{{c1::Paris}} is the capital of {{c2::France}}'],
  };

  const cards = cardOrds.map((ord, i) => ({
    id: 100 + i,
    nid: 10,
    did: 2,
    ord,
  }));

  return {
    noteTypes: new Map([[1, noteType]]),
    notes: new Map([[10, note]]),
    decks: new Map([[2, { id: 2, name: 'Demo' }]]),
    cards,
  };
}

function makeBadOrdClozeCollection(): NormalizedCollection {
  const noteType = {
    id: 1,
    name: 'n2a-cloze',
    type: 0 as const,
    css: '',
    fields: [{ name: 'Text', ord: 0 }],
    templates: [
      {
        name: 'Cloze',
        ord: 0,
        qfmt: '{{cloze:Text}}',
        afmt: '{{cloze:Text}}',
      },
    ],
  };

  const note = {
    id: 10,
    mid: 1,
    tags: '',
    fields: ['{{c1::Paris}} is the capital of {{c2::France}}'],
  };

  const validCard = { id: 100, nid: 10, did: 2, ord: 0 };
  const badOrdCard = { id: 101, nid: 10, did: 2, ord: 1 };

  return {
    noteTypes: new Map([[1, noteType]]),
    notes: new Map([[10, note]]),
    decks: new Map([[2, { id: 2, name: 'Demo' }]]),
    cards: [validCard, badOrdCard],
  };
}

describe('ApkgPreviewService.getCardsPage', () => {
  const service = new ApkgPreviewService();

  it('renders a cloze card at ord=0', () => {
    const parsed = makeParsed(makeClozeCollection([0]));
    const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0].ord).toBe(0);
    expect(result.cards[0].noteTypeName).toBe('n2a-cloze');
  });

  it('renders cloze cards at ord=1 and higher without the template-ord warning', () => {
    const parsed = makeParsed(makeClozeCollection([0, 1]));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');
    warnSpy.mockRestore();

    expect(result.cards).toHaveLength(2);
    expect(result.cards[1].ord).toBe(1);
  });

  it('does not emit the template-ord warning for cloze cards with ord >= 1', () => {
    const parsed = makeParsed(makeClozeCollection([0, 1, 2]));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    service.getCardsPage(parsed, 0, 10, 'http://example.com');

    const templateOrdWarnings = warnSpy.mock.calls.filter(([msg]) =>
      String(msg).includes('template ord=')
    );
    warnSpy.mockRestore();

    expect(templateOrdWarnings).toHaveLength(0);
  });

  describe('ord-out-of-range fallback', () => {
    it('emits a debug log when a card ord exceeds the noteType template count', () => {
      const parsed = makeParsed(makeBadOrdClozeCollection());
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

      service.getCardsPage(parsed, 0, 10, 'http://example.com');

      const templateOrdDebugs = debugSpy.mock.calls.filter(([msg]) =>
        String(msg).includes('template ord=')
      );
      debugSpy.mockRestore();

      expect(templateOrdDebugs).toHaveLength(1);
      expect(String(templateOrdDebugs[0][0])).toContain('n2a-cloze');
    });

    it('still renders the out-of-range card against ord=0 instead of dropping it', () => {
      const parsed = makeParsed(makeBadOrdClozeCollection());
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');
      warnSpy.mockRestore();

      expect(result.cards).toHaveLength(2);
      expect(result.cards.every((c) => c.noteTypeName === 'n2a-cloze')).toBe(
        true
      );
    });

    it('does not throw when a card ord exceeds the noteType template count', () => {
      const parsed = makeParsed(makeBadOrdClozeCollection());
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() =>
        service.getCardsPage(parsed, 0, 10, 'http://example.com')
      ).not.toThrow();
      warnSpy.mockRestore();
    });
  });

  describe('Image Occlusion masked preview', () => {
    function makeIoParsed() {
      return {
        collection: makeIoCollection(),
        mediaMap: new Map<string, string>([['study.png', '0']]),
        mediaEntries: new Map<string, Buffer>(),
        parsedAt: Date.now(),
      };
    }

    it('renders the masked image as an inline SVG over the base image', () => {
      const parsed = makeIoParsed();
      const result = service.getCardsPage(
        parsed,
        0,
        10,
        'http://example.com/media/'
      );

      expect(result.cards).toHaveLength(1);
      expect(result.cards[0].front).toContain('<svg');
      expect(result.cards[0].front).toContain('<image');
      expect(result.cards[0].front).toContain('<rect');
    });

    it('points the base image at the bundled media url, not a raw filename', () => {
      const parsed = makeIoParsed();
      const result = service.getCardsPage(
        parsed,
        0,
        10,
        'http://example.com/media/'
      );

      expect(result.cards[0].front).toContain(
        'href="http://example.com/media/study.png"'
      );
    });

    it('does not include <canvas> in the rendered output', () => {
      const parsed = makeIoParsed();
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.cards[0].front).not.toContain('<canvas');
      expect(result.cards[0].back).not.toContain('<canvas');
    });

    it('does not include <script> in the rendered output', () => {
      const parsed = makeIoParsed();
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.cards[0].front).not.toContain('<script');
      expect(result.cards[0].back).not.toContain('<script');
    });

    it('still includes the IO card in the deck list — does not drop it', () => {
      const parsed = makeIoParsed();
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.total).toBe(1);
      expect(result.cards).toHaveLength(1);
      expect(result.cards[0].noteTypeName).toBe('Image Occlusion');
    });
  });

  describe('MCQ static option list', () => {
    it('lists every option on the front, unmarked', () => {
      const parsed = makeParsed(makeMcqCollection());
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      const front = result.cards[0].front;
      expect(front).toContain('Zurich');
      expect(front).toContain('Bern');
      expect(front).toContain('Geneva');
      expect(front).toContain('Basel');
      expect(front).not.toContain('<mark>');
    });

    it('marks the correct option on the back and keeps the rest plain', () => {
      const parsed = makeParsed(makeMcqCollection());
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      const back = result.cards[0].back;
      expect(back).toContain('<mark>✓ <strong>Bern</strong></mark>');
      expect(back).not.toContain('<mark>✓ <strong>Zurich</strong></mark>');
    });

    it('renders the Extra explanation on the back', () => {
      const parsed = makeParsed(makeMcqCollection());
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.cards[0].back).toContain(
        'Bern has been the capital since 1848.'
      );
    });

    it('falls back to a labeled answer line when Correct Answer matches no option', () => {
      const parsed = makeParsed(makeMcqCollection({ correct: 'Lausanne' }));
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      const back = result.cards[0].back;
      expect(back).not.toContain('<mark>');
      expect(back).toContain('Correct answer: Lausanne');
    });

    it('does not include <script> or <form> in the rendered output', () => {
      const parsed = makeParsed(makeMcqCollection());
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.cards[0].front).not.toContain('<script');
      expect(result.cards[0].front).not.toContain('<form');
      expect(result.cards[0].back).not.toContain('<script');
      expect(result.cards[0].back).not.toContain('<form');
    });

    it('marks a bracket-escaped option and shows it with its bracket', () => {
      const parsed = makeParsed(
        makeMcqCollection({
          choices: '&#91;a] Zurich<br>&#91;b] Bern',
          correct: '&#91;b] Bern',
        })
      );
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.cards[0].back).toContain(
        '<mark>✓ <strong>[b] Bern</strong></mark>'
      );
      expect(result.cards[0].front).toContain('[a] Zurich');
    });

    it('still includes the MCQ card in the deck list — does not drop it', () => {
      const parsed = makeParsed(makeMcqCollection());
      const result = service.getCardsPage(parsed, 0, 10, 'http://example.com');

      expect(result.total).toBe(1);
      expect(result.cards).toHaveLength(1);
      expect(result.cards[0].noteTypeName).toBe('n2a-mcq');
    });
  });
});

describe('ApkgPreviewService — note type without templates', () => {
  it('leaves the card out of the page', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parsed = makeParsed({
      noteTypes: new Map([
        [
          1,
          { id: 1, name: 'Basic', type: 0, css: '', fields: [], templates: [] },
        ],
      ]),
      notes: new Map([[10, { id: 10, mid: 1, tags: '', fields: ['Q', 'A'] }]]),
      decks: new Map([[2, { id: 2, name: 'Demo' }]]),
      cards: [{ id: 100, nid: 10, did: 2, ord: 0 }],
    });

    try {
      const result = new ApkgPreviewService().getCardsPage(
        parsed,
        0,
        10,
        'http://example.com'
      );

      expect(result).toEqual({ cards: [], nextCursor: null, total: 1 });
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('ApkgPreviewService — modern-schema cloze export', () => {
  const service = new ApkgPreviewService();

  function parseModernCloze() {
    const collection = parseCollection(
      buildModernCollection({
        noteType: {
          id: 1,
          name: 'Cloze',
          kind: 1,
          css: '',
          fields: ['Text', 'Extra'],
          templates: [
            { name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}' },
          ],
        },
        deck: { id: 2, name: 'Demo' },
        note: {
          id: 10,
          fields: ['{{c1::Paris}} is the capital of {{c2::France}}', ''],
        },
        cards: [
          { id: 100, ord: 0 },
          { id: 101, ord: 1 },
        ],
      })
    );
    return makeParsed(collection);
  }

  it('renders card ord 1 with cloze c2 active on the front', () => {
    const result = service.getCardsPage(
      parseModernCloze(),
      0,
      10,
      'http://example.com'
    );

    const second = result.cards.find((c) => c.ord === 1);
    expect(second?.front).toContain('<span class="cloze">[…]</span>');
    expect(second?.front).toContain('Paris is the capital of');
    expect(second?.back).toContain('<span class="cloze">France</span>');
  });

  it('does not fall back to template 0 for cloze card ord 1', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    service.getCardsPage(parseModernCloze(), 0, 10, 'http://example.com');

    const fallbacks = debugSpy.mock.calls.filter(([msg]) =>
      String(msg).includes('template ord=')
    );
    debugSpy.mockRestore();
    expect(fallbacks).toHaveLength(0);
  });
});

function storedDeck(
  read: () => Promise<Buffer | null | undefined>,
  storedBytes = 4096
): DeckSource {
  return { storedSize: async () => storedBytes, read };
}

describe('ApkgPreviewService.load', () => {
  it('parses the bytes the reader returns', async () => {
    const service = new ApkgPreviewService();

    const parsed = await service.load(
      'owner-1:deck.apkg',
      storedDeck(async () => buildTinyApkg())
    );

    expect(parsed?.collection.cards).toHaveLength(1);
  });

  it('answers a cached deck without calling the reader again', async () => {
    const service = new ApkgPreviewService();
    const readBytes = vi.fn().mockResolvedValue(buildTinyApkg());

    await service.load('owner-1:deck.apkg', storedDeck(readBytes));
    await service.load('owner-1:deck.apkg', storedDeck(readBytes));

    expect(readBytes).toHaveBeenCalledTimes(1);
  });

  it('shares one read and one parse between concurrent loads of one key', async () => {
    const service = new ApkgPreviewService();
    let release: (bytes: Buffer) => void = () => {};
    const readBytes = vi.fn(
      () =>
        new Promise<Buffer>((resolve) => {
          release = resolve;
        })
    );

    const loads = Array.from({ length: 8 }, () =>
      service.load('owner-1:deck.apkg', storedDeck(readBytes))
    );
    await vi.waitFor(() => expect(readBytes).toHaveBeenCalledTimes(1));
    release(buildTinyApkg());
    const results = await Promise.all(loads);

    expect(readBytes).toHaveBeenCalledTimes(1);
    expect(new Set(results).size).toBe(1);
    expect(results[0]?.collection.cards).toHaveLength(1);
  });

  it('passes a refusal to every waiting load and lets the next load read again', async () => {
    const service = new ApkgPreviewService();
    const storedSize = vi
      .fn()
      .mockRejectedValueOnce(new ApkgTooLargeError())
      .mockResolvedValueOnce(4096);
    const source: DeckSource = {
      storedSize,
      read: async () => buildTinyApkg(),
    };

    const first = service.load('owner-1:deck.apkg', source);
    const second = service.load('owner-1:deck.apkg', source);

    await expect(first).rejects.toBeInstanceOf(ApkgTooLargeError);
    await expect(second).rejects.toBeInstanceOf(ApkgTooLargeError);
    expect(storedSize).toHaveBeenCalledTimes(1);

    const retried = await service.load('owner-1:deck.apkg', source);
    expect(retried?.collection.cards).toHaveLength(1);
  });

  it('returns null and caches nothing when the reader finds no deck', async () => {
    const service = new ApkgPreviewService();
    const readBytes = vi.fn().mockResolvedValue(null);

    expect(
      await service.load('owner-1:gone.apkg', storedDeck(readBytes))
    ).toBeNull();
    expect(
      await service.load('owner-1:gone.apkg', storedDeck(readBytes))
    ).toBeNull();
    expect(readBytes).toHaveBeenCalledTimes(2);
  });

  it('keeps loads of different keys apart', async () => {
    const service = new ApkgPreviewService();
    const readA = vi.fn().mockResolvedValue(buildTinyApkg('A front', 'A'));
    const readB = vi.fn().mockResolvedValue(buildTinyApkg('B front', 'B'));

    const [a, b] = await Promise.all([
      service.load('owner-1:a.apkg', storedDeck(readA)),
      service.load('owner-1:b.apkg', storedDeck(readB)),
    ]);

    expect(readA).toHaveBeenCalledTimes(1);
    expect(readB).toHaveBeenCalledTimes(1);
    expect(a).not.toBe(b);
  });

  it('shares one parse between concurrent parses of bytes already in memory', async () => {
    const service = new ApkgPreviewService();
    const bytes = buildTinyApkg();

    const [a, b] = await Promise.all([
      service.parse('mcp:deck', bytes),
      service.parse('mcp:deck', bytes),
    ]);

    expect(a).toBe(b);
  });
});

describe('ApkgPreviewService.getEditableCardsPage', () => {
  const service = new ApkgPreviewService();
  const RAW_FRONT = 'Line one<br>Line&nbsp;two <img src="diagram.png">';
  const RAW_BACK = 'Answer [sound:say.mp3]';

  function basicTwoDeckCollection(): NormalizedCollection {
    return {
      noteTypes: new Map([
        [
          1,
          {
            id: 1,
            name: 'Basic',
            type: 0 as const,
            css: '',
            fields: [
              { name: 'Front', ord: 0 },
              { name: 'Back', ord: 1 },
            ],
            templates: [
              {
                name: 'Card 1',
                ord: 0,
                qfmt: '{{Front}}',
                afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
              },
            ],
          },
        ],
      ]),
      notes: new Map([
        [10, { id: 10, mid: 1, tags: '', fields: [RAW_FRONT, RAW_BACK] }],
        [11, { id: 11, mid: 1, tags: '', fields: ['Q2', 'A2'] }],
      ]),
      decks: new Map([
        [2, { id: 2, name: 'A' }],
        [3, { id: 3, name: 'B' }],
      ]),
      cards: [
        { id: 100, nid: 10, did: 2, ord: 0 },
        { id: 101, nid: 11, did: 3, ord: 0 },
      ],
    };
  }

  it('returns the stored field values, not the rendered card', () => {
    const parsed = makeParsed(basicTwoDeckCollection());
    parsed.mediaMap.set('diagram.png', '0');

    const [card] = service.getEditableCardsPage(
      parsed,
      0,
      1,
      '/api/apkg/deck.apkg/media/'
    ).cards;

    expect(card.editable).toEqual({
      front: { fieldIndex: 0, fieldName: 'Front', value: RAW_FRONT },
      back: { fieldIndex: 1, fieldName: 'Back', value: RAW_BACK },
    });
    expect(card.front).toContain('/api/apkg/deck.apkg/media/');
  });

  it('keeps each card paired with its own fields under a deck filter', () => {
    const parsed = makeParsed(basicTwoDeckCollection());

    const { cards } = service.getEditableCardsPage(parsed, 0, 10, '', 3);

    expect(cards.map((card) => [card.id, card.editable.front?.value])).toEqual([
      [101, 'Q2'],
    ]);
  });

  function withSecondCardOnNote10(): NormalizedCollection {
    const collection = basicTwoDeckCollection();
    collection.cards.push({ id: 102, nid: 10, did: 3, ord: 1 });
    return collection;
  }

  it('says whether the note of each card makes other cards in the deck', () => {
    const { cards } = service.getEditableCardsPage(
      makeParsed(withSecondCardOnNote10()),
      0,
      10,
      ''
    );

    expect(cards.map((card) => [card.id, card.noteHasOtherCards])).toEqual([
      [100, true],
      [101, false],
      [102, true],
    ]);
  });

  it('counts a card of the same note in another deck under a deck filter', () => {
    const { cards } = service.getEditableCardsPage(
      makeParsed(withSecondCardOnNote10()),
      0,
      10,
      '',
      2
    );

    expect(cards.map((card) => [card.id, card.noteHasOtherCards])).toEqual([
      [100, true],
    ]);
  });

  it('offers no editable field on an Image Occlusion card', () => {
    const { cards } = service.getEditableCardsPage(
      makeParsed(makeIoCollection()),
      0,
      1,
      ''
    );

    expect(cards[0].editable).toEqual({ front: null, back: null });
  });

  it('leaves the plain card page without editable fields', () => {
    const { cards } = service.getCardsPage(
      makeParsed(basicTwoDeckCollection()),
      0,
      10,
      ''
    );

    expect(cards.map((card) => 'editable' in card)).toEqual([false, false]);
  });
});

describe('ApkgPreviewService.getCardsPage with sound tags', () => {
  const service = new ApkgPreviewService();

  function basicCollection(front: string): NormalizedCollection {
    return {
      noteTypes: new Map([
        [
          1,
          {
            id: 1,
            name: 'Basic',
            type: 0 as const,
            css: '',
            fields: [
              { name: 'Front', ord: 0 },
              { name: 'Back', ord: 1 },
            ],
            templates: [
              { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' },
            ],
          },
        ],
      ]),
      notes: new Map([
        [10, { id: 10, mid: 1, tags: '', fields: [front, 'A'] }],
      ]),
      decks: new Map([[2, { id: 2, name: 'A' }]]),
      cards: [{ id: 100, nid: 10, did: 2, ord: 0 }],
    };
  }

  it('renders a field of unclosed sound tags in linear time', () => {
    const hostileField = '[sound:'.repeat(40_000);
    const parsed = makeParsed(basicCollection(hostileField));

    const started = performance.now();
    const [card] = service.getCardsPage(
      parsed,
      0,
      10,
      'http://example.com/'
    ).cards;
    const elapsedMs = performance.now() - started;

    expect(card.front).toContain('[sound:[sound:');
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it.each([
    [
      'Q [sound:a.mp3]',
      'Q <audio controls preload="none" src="http://example.com/a.mp3"></audio>',
    ],
    [
      '[sound:a.mp3][sound:gone.mp3]',
      '<audio controls preload="none" src="http://example.com/a.mp3"></audio><span class="apkg-missing-media">[missing: gone.mp3]</span>',
    ],
    ['Q [sound:] tail', 'Q [sound:] tail'],
    ['Q [sound:a.mp3', 'Q [sound:a.mp3'],
  ])('renders the sound tags in %j', (front, expected) => {
    const parsed = makeParsed(basicCollection(front));
    parsed.mediaMap.set('a.mp3', '0');

    const [card] = service.getCardsPage(
      parsed,
      0,
      10,
      'http://example.com/'
    ).cards;

    expect(card.front).toContain(expected);
  });
});
