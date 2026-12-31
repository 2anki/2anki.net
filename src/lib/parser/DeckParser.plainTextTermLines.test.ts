import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import { EmptyDeckError } from '../../usecases/jobs/EmptyDeckError';
import { ANONYMOUS_CARD_CAP } from '../../usecases/users/CheckMonthlyCardLimitUseCase';
import Workspace from './WorkSpace';

vi.mock(
  '../../services/observability/instrumentedAxios',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../services/observability/instrumentedAxios')
    >()),
    default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  })
);

beforeEach(() => {
  setupTests();
  vi.clearAllMocks();
});

const lines = (...rows: string[]) => rows.join('\n');

const colonTerms = lines(
  'Osmosis: water moving toward more solute',
  'Diffusion: particles spreading out',
  'Active transport: moving against the gradient'
);

const COLON_FACES = [
  { front: 'Osmosis', back: 'water moving toward more solute' },
  { front: 'Diffusion', back: 'particles spreading out' },
  { front: 'Active transport', back: 'moving against the gradient' },
];

async function convertWithLimit(
  name: string,
  contents: string,
  cardLimit?: number
) {
  return PrepareDeck({
    name,
    files: [{ name, contents: Buffer.from(contents) }],
    settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
    noLimits: false,
    workspace: new Workspace(true, 'fs'),
    ...(cardLimit == null ? {} : { cardLimit }),
  });
}

async function convert(name: string, contents: string) {
  const result = await convertWithLimit(name, contents);
  return {
    deckName: result?.deck[0]?.name,
    cards: (result?.deck ?? [])
      .flatMap((deck) => deck.cards)
      .map((card) => ({ front: card.name, back: card.back })),
  };
}

const manyTerms = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `Term ${i + 1}: meaning ${i + 1}`
  ).join('\n');

describe('a .txt of term and definition lines split by a colon or a dash', () => {
  it('turns each Term: definition line into a card in a deck named after the file', async () => {
    const { deckName, cards } = await convert('Biology.txt', colonTerms);

    expect(deckName).toBe('Biology');
    expect(cards).toEqual(COLON_FACES);
  });

  it.each([
    ['a double colon', 'Osmosis :: water moving', 'Diffusion::particles'],
    ['a full-width colon', 'Osmosis：water moving', 'Diffusion：particles'],
    ['a spaced en dash', 'Osmosis – water moving', 'Diffusion – particles'],
    ['a spaced em dash', 'Osmosis — water moving', 'Diffusion — particles'],
    [
      'a space before the colon',
      'Osmosis : water moving',
      'Diffusion : particles',
    ],
  ])('splits lines on %s', async (_label, first, second) => {
    const { cards } = await convert('notes.txt', lines(first, second));

    expect(cards).toEqual([
      { front: 'Osmosis', back: 'water moving' },
      { front: 'Diffusion', back: 'particles' },
    ]);
  });

  it('reads non-English terms', async () => {
    const { cards } = await convert(
      'vocab.txt',
      lines('perro: dog', 'кошка: cat', '猫：cat')
    );

    expect(cards).toEqual([
      { front: 'perro', back: 'dog' },
      { front: 'кошка', back: 'cat' },
      { front: '猫', back: 'cat' },
    ]);
  });

  it('splits at the first separator and keeps the rest of the line on the back', async () => {
    const { cards } = await convert(
      'notes.txt',
      lines('Ratio: 3:1 – dominant to recessive', 'Unit: mole')
    );

    expect(cards).toEqual([
      { front: 'Ratio', back: '3:1 – dominant to recessive' },
      { front: 'Unit', back: 'mole' },
    ]);
  });

  it('takes a bullet dot off the front', async () => {
    const { cards } = await convert(
      'notes.txt',
      lines(
        '• Osmosis: water moving',
        '• Diffusion: particles',
        '• Ion: charged atom'
      )
    );

    expect(cards).toEqual([
      { front: 'Osmosis', back: 'water moving' },
      { front: 'Diffusion', back: 'particles' },
      { front: 'Ion', back: 'charged atom' },
    ]);
  });

  it('names the deck after a heading and keeps it, a title line and blank lines off the cards', async () => {
    const { deckName, cards } = await convert(
      'notes.txt',
      lines('# Cell transport', '', 'Week three', colonTerms, '')
    );

    expect(deckName).toBe('Cell transport');
    expect(cards).toEqual(COLON_FACES);
  });

  it('keeps every file of a zip whose files are term .txt files', async () => {
    const result = await PrepareDeck({
      name: 'a.txt',
      files: [
        { name: 'a.txt', contents: Buffer.from(colonTerms) },
        {
          name: 'b.txt',
          contents: Buffer.from(lines('Gax – a light gas', 'Nob – a knob')),
        },
      ],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: false,
      workspace: new Workspace(true, 'fs'),
    });

    expect(
      (result?.deck ?? []).map((deck) => deck.cards.map((card) => card.name))
    ).toEqual([
      ['Osmosis', 'Diffusion', 'Active transport'],
      ['Gax', 'Nob'],
    ]);
  });

  it('shows markup in a line as text', async () => {
    const { cards } = await convert(
      'notes.txt',
      lines('<b>Bold</b>: a <i>tag</i>', 'Amp: a & b')
    );

    expect(cards).toEqual([
      { front: '&lt;b&gt;Bold&lt;/b&gt;', back: 'a &lt;i&gt;tag&lt;/i&gt;' },
      { front: 'Amp', back: 'a &amp; b' },
    ]);
  });

  it('reads a 200 KB line without a separator in linear time', async () => {
    const started = Date.now();
    const error = await convert('notes.txt', `x${' '.repeat(200_000)}x`).catch(
      (thrown: unknown) => thrown
    );

    expect(error).toBeInstanceOf(EmptyDeckError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('a .txt the line readers already make cards from converts exactly as before', () => {
  it.each([
    [
      'term - definition lines among colon lines',
      lines(
        'Gax - a light gas',
        'Nob - a door knob',
        'Zorb: round',
        'Flim: flat'
      ),
      [
        { front: 'Gax', back: 'a light gas' },
        { front: 'Nob', back: 'a door knob' },
      ],
    ],
    [
      'Q: and A: pairs among colon lines',
      lines(
        'Q: Zorb shape?',
        'A: Round',
        '',
        'Gax: a light gas',
        'Nob: a knob'
      ),
      [{ front: 'Zorb shape?', back: 'Round' }],
    ],
  ])('%s', async (_label, text, expected) => {
    const { cards } = await convert('notes.txt', text);

    expect(cards).toEqual(expected);
  });
});

describe('a .txt that stays without cards', () => {
  it.each([
    [
      'prose with one colon line',
      lines(
        'Note: read chapter two first.',
        'The cell membrane controls what enters the cell.',
        'Mitochondria produce ATP through respiration.'
      ),
    ],
    [
      'YAML',
      lines(
        'name: build',
        'on: push',
        'jobs:',
        '  test:',
        '    steps:',
        '      - run: npm ci'
      ),
    ],
    [
      'lettered options and answer labels',
      lines(
        'Q: Capital of Zorbland?',
        'A: Flimtown',
        'B: Gaxville',
        'C: Nimburg',
        'Answer: B'
      ),
    ],
    [
      'questions with no answer line',
      lines('Q: Zorb shape?', 'Q1: Gax colour?', 'Question: Nob size?'),
    ],
    [
      'times, ratios and links with no space after the colon',
      lines(
        'Meet at 10:30',
        'Mix 3:1',
        'See https://example.com/notes',
        'Read chapter two'
      ),
    ],
    [
      'unspaced dashes in ranges and compounds',
      lines('1990–1995', 'well—known', 'Pages 4–9'),
    ],
    [
      'a sentence with a colon past the first 80 characters',
      lines(
        `${'This sentence runs on for a long while before it reaches '.repeat(2)}the point: here`,
        `${'Another sentence that also keeps going for quite some time '.repeat(2)}then: this`
      ),
    ],
    ['lines that end in a colon', lines('Ingredients:', 'Method:', 'Notes:')],
    [
      'cloze lines',
      lines(
        'The {{c1::mitochondria}} makes ATP',
        'Cells divide by {{c2::mitosis}}'
      ),
    ],
    [
      'a chat transcript whose speakers repeat',
      lines(
        'Teacher: Good morning everyone.',
        'Student: Good morning.',
        'Teacher: Open your books to page ten.',
        'Student: Which chapter?'
      ),
    ],
    [
      'a log with timestamped lines',
      lines(
        '2026-12-31 10:30:00 ERROR: db failed',
        '2026-12-31 10:31:00 WARN: retry',
        '2026-12-31 10:32:00 INFO: connected'
      ),
    ],
    [
      'a chat log with bracketed times',
      lines('[10:30] Gax: hello', '[10:31] Nob: hi there', '[10:32] Zorb: hey'),
    ],
    [
      'a log whose levels repeat',
      lines(
        'ERROR: db failed',
        'WARN: retry',
        'ERROR: db failed again',
        'WARN: retry again'
      ),
    ],
    [
      'a syslog with month-name timestamps',
      lines(
        'Dec 31 10:30:00 host sshd[1201]: Accepted publickey for a',
        'Dec 31 10:31:02 host cron[88]: Started daily job',
        'Dec  1 9:05:40 host kernel: eth0 link up',
        'Jan 1 00:00:01 host systemd[1]: Reached target sleep'
      ),
    ],
    [
      'a log with bracketed levels',
      lines(
        '[INFO] server: started on port 80',
        '[WARN] cache: miss rate high',
        '[ERROR] db: connection refused'
      ),
    ],
    [
      'email headers',
      lines('From: a', 'To: b', 'Subject: c', 'Date: Mon, 1 Jan 2026'),
    ],
    [
      'a JSON object',
      lines(
        '{',
        '  "name": "build",',
        '  "private": true,',
        '  "scripts": {',
        '    "test": "vitest run"',
        '  },',
        '  "version": "1.0.0"',
        '}'
      ),
    ],
    [
      'JSON lines',
      lines('{"name": "gax", "size": 1}', '{"name": "nob", "size": 2}'),
    ],
    [
      'mostly-labelled prose',
      lines(
        'Note: this is a sentence.',
        'Example: another sentence.',
        'Tip: a third sentence.'
      ),
    ],
  ])('makes no cards from %s', async (_label, text) => {
    const error = await convert('notes.txt', text).catch(
      (thrown: unknown) => thrown
    );

    expect(error).toBeInstanceOf(EmptyDeckError);
    expect(error).toMatchObject({ reason: 'no_toggles' });
  });
});

describe('card limits on term lines from a .txt', () => {
  it('cuts a signed-out upload at the anonymous cap and holds the rest', async () => {
    const result = await convertWithLimit(
      'notes.txt',
      manyTerms(25),
      ANONYMOUS_CARD_CAP
    );

    expect(result).toMatchObject({
      cardCount: 21,
      cardsHeldBack: 4,
      cardsLeftOut: 0,
    });
  });

  it('cuts a free account to the cards left this month', async () => {
    const result = await convertWithLimit('notes.txt', manyTerms(10), 3);

    expect(result).toMatchObject({ cardCount: 3, cardsHeldBack: 7 });
  });

  it('builds the whole deck when no card limit is passed', async () => {
    const result = await convertWithLimit('notes.txt', manyTerms(30));

    expect(result).toMatchObject({ cardCount: 30, cardsHeldBack: 0 });
  });
});
