import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import { EmptyDeckError } from '../../usecases/jobs/EmptyDeckError';
import { ANONYMOUS_CARD_CAP } from '../../usecases/users/CheckMonthlyCardLimitUseCase';
import Workspace from './WorkSpace';
import instrumentedAxios from '../../services/observability/instrumentedAxios';
import { guessMarkdownCards } from './guessMarkdownCards';
import { handleNestedBulletPointsInMarkdown } from './handleNestedBulletPointsInMarkdown';

vi.mock(
  '../../services/observability/instrumentedAxios',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../services/observability/instrumentedAxios')
    >()),
    default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  })
);
vi.mock('./guessMarkdownCards', { spy: true });
vi.mock('./handleNestedBulletPointsInMarkdown', { spy: true });

beforeEach(() => {
  setupTests();
  vi.clearAllMocks();
});

const lines = (...rows: string[]) => rows.join('\n');

const questionAnswerLabels = lines(
  'Q: What is the capital of France?',
  'A: Paris',
  '',
  'Q: What year did the war in this made-up quiz end?',
  'A: 1945',
  '',
  'Q: Who wrote the play?',
  'A: An invented author'
);

const termLines = lines(
  'Propranolol - non-selective beta blocker',
  'Metoprolol - beta-1 selective blocker'
);

type ConvertFile = { name: string; contents: string };

async function convertFiles(files: ConvertFile[], cardLimit?: number) {
  return PrepareDeck({
    name: files[0].name,
    files: files.map((file) => ({
      name: file.name,
      contents: Buffer.from(file.contents),
    })),
    settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
    noLimits: false,
    workspace: new Workspace(true, 'fs'),
    ...(cardLimit == null ? {} : { cardLimit }),
  });
}

async function convert(name: string, contents: string) {
  const result = await convertFiles([{ name, contents }]);
  return {
    deckName: result?.deck[0]?.name,
    cards: (result?.deck ?? [])
      .flatMap((deck) => deck.cards)
      .map((card) => ({ front: card.name, back: card.back })),
  };
}

const manyPairs = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `Q: Question ${i + 1}?\nA: Answer ${i + 1}`
  ).join('\n\n');

describe('a .txt made of Q: and A: pairs', () => {
  it('turns each answered question into a card in a deck named after the file', async () => {
    const { deckName, cards } = await convert(
      'Geography.txt',
      questionAnswerLabels
    );

    expect(deckName).toBe('Geography');
    expect(cards).toEqual([
      { front: 'What is the capital of France?', back: 'Paris' },
      {
        front: 'What year did the war in this made-up quiz end?',
        back: '1945',
      },
      { front: 'Who wrote the play?', back: 'An invented author' },
    ]);
  });

  it('names the deck after a leading markdown heading, as other text decks do', async () => {
    const { deckName } = await convert(
      'notes.txt',
      lines('# Biology', '', 'Q: Unit of life?', 'A: The cell')
    );

    expect(deckName).toBe('Biology');
  });

  it('makes no card from multiple-choice questions and keeps the plain pairs', async () => {
    const { cards } = await convert(
      'quiz.txt',
      lines(
        'Q: Nob colour?',
        'A: Grey',
        '',
        'Q: Which is a glorp?',
        'a) zorb',
        'b) gax',
        'A: b',
        '',
        'Q: Capital of Zorbland?',
        '',
        'A: Flimtown, the old',
        'river town',
        '',
        'B: Gaxville',
        '',
        'Answer: B',
        '',
        'Q: Gax colour?',
        'A: Teal'
      )
    );

    expect(cards).toEqual([
      { front: 'Nob colour?', back: 'Grey' },
      { front: 'Gax colour?', back: 'Teal' },
    ]);
  });

  it('names the deck after the file when the only heading line is a lone #', async () => {
    const { deckName, cards } = await convert(
      'Zorbs.txt',
      lines('#', 'Q: zorb?', 'A: ball')
    );

    expect(deckName).toBe('Zorbs');
    expect(cards).toEqual([{ front: 'zorb?', back: 'ball' }]);
  });

  it('names the deck after the first heading with text', async () => {
    const { deckName } = await convert(
      'notes.txt',
      lines(
        '## ',
        '# Glorp facts',
        'Q: zorb?',
        'A: ball',
        '# Part two',
        'Q: gax?',
        'A: teal'
      )
    );

    expect(deckName).toBe('Glorp facts');
  });

  it('reads pairs under a plain title line the line readers make nothing of', async () => {
    const { deckName, cards } = await convert(
      'Quiz.txt',
      lines(
        'Chapter quiz',
        '',
        'Q: Zorb shape?',
        'A: Round',
        '',
        'Q: Gax colour?',
        'A: Teal'
      )
    );

    expect(deckName).toBe('Quiz');
    expect(cards).toEqual([
      { front: 'Zorb shape?', back: 'Round' },
      { front: 'Gax colour?', back: 'Teal' },
    ]);
  });

  it('keeps a heading between pairs off both cards', async () => {
    const { cards } = await convert(
      'notes.txt',
      lines(
        'Q: Zorb shape?',
        'A: Round',
        '# Chapter two',
        'Q: Gax colour?',
        'A: Teal',
        '## Notes'
      )
    );

    expect(cards).toEqual([
      { front: 'Zorb shape?', back: 'Round' },
      { front: 'Gax colour?', back: 'Teal' },
    ]);
  });

  it('keeps every file of a zip whose first file is a question .txt', async () => {
    const result = await convertFiles([
      { name: 'a.txt', contents: questionAnswerLabels },
      { name: 'b.txt', contents: termLines },
    ]);

    expect(
      (result?.deck ?? []).map((deck) => deck.cards.map((card) => card.name))
    ).toEqual([
      [
        'What is the capital of France?',
        'What year did the war in this made-up quiz end?',
        'Who wrote the play?',
      ],
      ['Propranolol', 'Metoprolol'],
    ]);
  });

  it('shows image and link syntax as text and fetches nothing', async () => {
    const { cards } = await convert(
      'notes.txt',
      lines(
        'Q: What is shown here? ![cell](https://example.com/cell.png)',
        'A: <img src="https://example.com/answer.png"> a cell'
      )
    );

    expect(cards).toEqual([
      {
        front: 'What is shown here? ![cell](https://example.com/cell.png)',
        back: '&lt;img src=&quot;https://example.com/answer.png&quot;&gt; a cell',
      },
    ]);
    expect(vi.mocked(instrumentedAxios.get)).not.toHaveBeenCalled();
  });

  it('reads a 200 KB cloze-marker line without the markdown heuristics', async () => {
    const longLine = '{{c1::'.repeat(34_000);

    const { cards } = await convert('notes.txt', `Q: ${longLine}?\nA: Done`);

    expect(cards).toHaveLength(1);
    expect(cards[0].back).toBe('Done');
    expect(vi.mocked(guessMarkdownCards)).not.toHaveBeenCalled();
    expect(
      vi.mocked(handleNestedBulletPointsInMarkdown)
    ).not.toHaveBeenCalled();
  });
});

describe('a .txt main makes cards from converts exactly as before', () => {
  it.each([
    [
      'term - definition lines',
      termLines,
      [
        { front: 'Propranolol', back: 'non-selective beta blocker' },
        { front: 'Metoprolol', back: 'beta-1 selective blocker' },
      ],
    ],
    [
      'tab-separated lines',
      'hola\thello\nperro\tdog',
      [
        { front: 'hola', back: 'hello' },
        { front: 'perro', back: 'dog' },
      ],
    ],
    [
      'term = definition lines',
      'H2O = water\nNaCl = salt',
      [
        { front: 'H2O', back: 'water' },
        { front: 'NaCl', back: 'salt' },
      ],
    ],
    [
      'a Q: pair followed by term lines',
      lines(
        'Q: What is osmosis?',
        'A: Water crossing a membrane',
        '',
        termLines
      ),
      [
        { front: 'Propranolol', back: 'non-selective beta blocker' },
        { front: 'Metoprolol', back: 'beta-1 selective blocker' },
      ],
    ],
    [
      'a vocabulary list plus one pair',
      lines(
        'Gax - a light gas',
        'Nob - a door knob',
        '',
        'Q: Zorb shape?',
        'A: Round'
      ),
      [
        { front: 'Gax', back: 'a light gas' },
        { front: 'Nob', back: 'a door knob' },
      ],
    ],
    [
      'term lines directly under a Q: and an empty A:',
      lines(
        'Q: Vocabulary week three',
        'A:',
        'Gax - a light gas',
        'Nob - a door knob'
      ),
      [
        { front: 'Gax', back: 'a light gas' },
        { front: 'Nob', back: 'a door knob' },
      ],
    ],
    [
      'tab rows plus a pair',
      lines(
        'Q: Which words follow?',
        'A: These',
        'hola\thello',
        'perro\tdog',
        'gato\tcat'
      ),
      [
        { front: 'hola', back: 'hello' },
        { front: 'perro', back: 'dog' },
        { front: 'gato', back: 'cat' },
      ],
    ],
    [
      'formula rows under an A: line',
      lines(
        'Q: Which formulas?',
        'A: formulas',
        'v = d / t',
        'a = v / t',
        'F = m a'
      ),
      [
        { front: 'v', back: 'd / t' },
        { front: 'a', back: 'v / t' },
        { front: 'F', back: 'm a' },
      ],
    ],
    [
      'pairs with a spaced = on one Q: line',
      lines(
        'Q: If gax = 3, what is 2 gax?',
        'A: 6',
        '',
        'Q: Zorb shape?',
        'A: Round'
      ),
      [{ front: 'Q: If gax', back: '3, what is 2 gax?' }],
    ],
  ])('%s', async (_label, text, expected) => {
    const { cards } = await convert('notes.txt', text);

    expect(cards).toEqual(expected);
  });
});

describe('a .txt main makes no cards from', () => {
  it.each([
    [
      'lettered options spread over blank lines',
      lines(
        'Q: Capital of Zorbland?',
        '',
        'A: Flimtown',
        '',
        'B: Gaxville',
        '',
        'C: Nimburg',
        '',
        'Answer: B'
      ),
    ],
    [
      'numbered questions with the answer below',
      lines(
        '1. What is osmosis?',
        'Water crossing a membrane.',
        '2. What is diffusion?',
        'Particles spreading out.'
      ),
    ],
    [
      'a made-up recipe',
      lines(
        'Lemon pancakes',
        '',
        'Ingredients',
        '1. 2 eggs',
        '2. 1 cup flour',
        '3. 1 lemon',
        '',
        'Method',
        'Whisk everything and fry.'
      ),
    ],
    [
      'a table of contents',
      lines(
        'Contents',
        '1. Introduction',
        '2. Cell structure',
        '3. Metabolism',
        'Index'
      ),
    ],
    [
      'a log file',
      lines(
        '2026-12-01 10:00:01 INFO server started',
        '2026-12-01 10:00:02 WARN slow query',
        '- retrying',
        '2026-12-01 10:00:03 ERROR timeout'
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
      'a code listing',
      lines(
        'def total(xs):',
        '    # add them up',
        '    return sum(xs)',
        '',
        'x = [',
        '- 1,',
        ']'
      ),
    ],
    [
      'a numbered shopping list',
      lines('1. bread', '2. milk', '3. eggs', 'Bring the bags'),
    ],
    [
      'made-up meeting minutes',
      lines(
        'Team sync',
        '- Did the build pass?',
        'Mostly, one flaky test.',
        '- Who owns the release?',
        'Sam will.'
      ),
    ],
    [
      'a made-up chat log',
      lines(
        '- are you coming tonight?',
        'yes after work',
        '- should I bring snacks?',
        'sure, chips'
      ),
    ],
    [
      'invented verse lines',
      lines(
        '- Why does the grey gull circle?',
        'It circles for the tide',
        '- Where does the slow boat wander?',
        'It wanders far and wide'
      ),
    ],
    [
      'a made-up exam sheet',
      lines(
        '1. Explain how a made-up pump moves water?',
        '(5 marks)',
        '2. Describe the invented valve?',
        '(3 marks)'
      ),
    ],
    [
      'prose',
      lines(
        'The cell membrane controls what enters the cell.',
        '',
        'Mitochondria produce ATP through respiration.'
      ),
    ],
  ])('makes no cards from %s', async (_label, text) => {
    const error = await convert('notes.txt', text).catch(
      (thrown: unknown) => thrown
    );

    expect(error).toBeInstanceOf(EmptyDeckError);
    expect(error).toMatchObject({
      reason: 'no_toggles',
      sourceFormat: undefined,
    });
  });
});

describe('card limits on Q: and A: cards from a .txt', () => {
  it('cuts a signed-out upload at the anonymous cap and holds the rest', async () => {
    const result = await convertFiles(
      [{ name: 'notes.txt', contents: manyPairs(25) }],
      ANONYMOUS_CARD_CAP
    );

    expect(result).toMatchObject({
      cardCount: 21,
      cardsHeldBack: 4,
      cardsLeftOut: 0,
    });
  });

  it('cuts a free account to the cards left this month', async () => {
    const result = await convertFiles(
      [{ name: 'notes.txt', contents: manyPairs(25) }],
      2
    );

    expect(result).toMatchObject({
      cardCount: 2,
      cardsHeldBack: 23,
      cardsLeftOut: 0,
    });
  });

  it('builds the whole deck when no card limit is passed, for the monthly check to refuse', async () => {
    const result = await convertFiles([
      { name: 'notes.txt', contents: manyPairs(25) },
    ]);

    expect(result).toMatchObject({
      cardCount: 25,
      cardsHeldBack: 0,
      cardsLeftOut: 0,
    });
  });
});
