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
  'Q: What year did World War II end?',
  'A: 1945',
  '',
  'Q: Who wrote Hamlet?',
  'A: William Shakespeare'
);

const numberedQuestions = lines(
  '1. What is osmosis?',
  'Movement of water across a semipermeable membrane.',
  '2. What is diffusion?',
  'Movement of particles from high to low concentration.',
  '3. What is active transport?',
  'Movement against the concentration gradient using ATP.'
);

const termLines = lines(
  'Propranolol - non-selective beta blocker',
  'Metoprolol - beta-1 selective blocker'
);

type ConvertFile = { name: string; contents: string };

async function convertFiles(
  files: ConvertFile[],
  extra: { cardLimit?: number; options?: Record<string, string> } = {}
) {
  return PrepareDeck({
    name: files[0].name,
    files: files.map((file) => ({
      name: file.name,
      contents: Buffer.from(file.contents),
    })),
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      ...extra.options,
    }),
    noLimits: false,
    workspace: new Workspace(true, 'fs'),
    ...(extra.cardLimit == null ? {} : { cardLimit: extra.cardLimit }),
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

async function emptyDeckErrorFor(name: string, contents: string) {
  return convert(name, contents).catch((thrown: unknown) => thrown);
}

const manyPairs = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `Q: Question ${i + 1}?\nA: Answer ${i + 1}`
  ).join('\n\n');

describe('a .txt with question and answer pairs', () => {
  it('turns Q: and A: lines into cards in a deck named after the file', async () => {
    const { deckName, cards } = await convert(
      'Geography.txt',
      questionAnswerLabels
    );

    expect(deckName).toBe('Geography');
    expect(cards).toEqual([
      { front: 'What is the capital of France?', back: 'Paris' },
      { front: 'What year did World War II end?', back: '1945' },
      { front: 'Who wrote Hamlet?', back: 'William Shakespeare' },
    ]);
  });

  it('turns numbered questions with the answer on the next line into cards', async () => {
    const { cards } = await convert('notes.txt', numberedQuestions);

    expect(cards).toEqual([
      {
        front: 'What is osmosis?',
        back: 'Movement of water across a semipermeable membrane.',
      },
      {
        front: 'What is diffusion?',
        back: 'Movement of particles from high to low concentration.',
      },
      {
        front: 'What is active transport?',
        back: 'Movement against the concentration gradient using ATP.',
      },
    ]);
  });

  it('keeps the cards of a .txt the plain-text reader already splits', async () => {
    const { cards } = await convert('notes.txt', termLines);

    expect(cards).toEqual([
      { front: 'Propranolol', back: 'non-selective beta blocker' },
      { front: 'Metoprolol', back: 'beta-1 selective blocker' },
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
        'What year did World War II end?',
        'Who wrote Hamlet?',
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

  it.each([
    [
      'a recipe',
      lines(
        'Pancakes',
        '',
        'Ingredients',
        '1. 2 eggs',
        '2. 1 cup flour',
        '3. 1 cup milk',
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
        'Appendix',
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
        '      - uses: actions/checkout@v4',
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
        '## also a comment',
        'x = [',
        '- 1,',
        ']'
      ),
    ],
    [
      'a numbered shopping list',
      lines('1. bread', '2. milk', '3. eggs', 'Remember the coupons'),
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
    const error = await emptyDeckErrorFor('notes.txt', text);

    expect(error).toBeInstanceOf(EmptyDeckError);
    expect(error).toMatchObject({
      reason: 'no_toggles',
      sourceFormat: undefined,
    });
  });
});

describe('card limits on question pairs from a .txt', () => {
  it('cuts a signed-out upload at the anonymous cap and holds the rest', async () => {
    const result = await convertFiles(
      [{ name: 'notes.txt', contents: manyPairs(25) }],
      {
        cardLimit: ANONYMOUS_CARD_CAP,
      }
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
      {
        cardLimit: 2,
      }
    );

    expect(result).toMatchObject({
      cardCount: 2,
      cardsHeldBack: 23,
      cardsLeftOut: 0,
    });
  });

  it('builds the whole deck for a free account with nothing left, for the monthly check to refuse', async () => {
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
