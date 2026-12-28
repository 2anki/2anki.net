import { vi, type Mock } from 'vitest';
import fs from 'node:fs';
import { zipSync } from 'fflate';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/ClaudeService')
  >('../../../lib/claude/ClaudeService');
  return { ...actual, generateDeckInfo: vi.fn() };
});

vi.mock('../../../lib/claude/aiSpendGuard', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/aiSpendGuard')
  >('../../../lib/claude/aiSpendGuard');
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';
import { getPackagesFromZip } from '../../../usecases/uploads/getPackagesFromZip';
import {
  buildDocx,
  docxImageRun,
  docxParagraph,
  docxRun,
} from '../../../test/fakes/buildDocx';
import { setupTests } from '../../../test/configure-jest';
import { PrepareDeck } from './PrepareDeck';

const generateDeckInfo = generateDeckInfoImport as unknown as Mock;

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const CAPITALS: [string, string][] = [
  ['What is the capital of Norway?', 'Oslo'],
  ['What is the capital of Japan?', 'Tokyo'],
  ['What is the capital of Kenya?', 'Nairobi'],
  ['What is the capital of Peru?', 'Lima'],
  ['What is the capital of Canada?', 'Ottawa'],
];

function heading(text: string): string {
  return docxParagraph(docxRun(text), { style: 'Heading1' });
}

function bullet(text: string, level = 0): string {
  return docxParagraph(docxRun(text), { listId: '1', level });
}

function struckBullet(text: string, level = 0): string {
  return docxParagraph(docxRun(text, { strike: true }), { listId: '1', level });
}

function front(html: string): string {
  return `<div class='toggle'>${html}</div>`;
}

describe('PrepareDeck: Word bullets with bullets nested under them', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => setupTests());

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function convert(
    contents: Buffer,
    options: Record<string, string> = {},
    cardLimit?: number
  ) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name: 'notes.docx',
      files: [{ name: 'notes.docx', contents }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        ...options,
      }),
      noLimits: cardLimit == null,
      cardLimit,
      workspace,
    });
    const cards = result?.deck.flatMap((deck) => deck.cards) ?? [];
    return {
      cards,
      faces: cards.map((card) => [card.name, card.back]),
      blankBackCount: result?.blankBackCount,
    };
  }

  const capitalsDocx = () =>
    buildDocx({
      body:
        heading('Capitals') +
        CAPITALS.map(
          ([question, answer]) => bullet(question) + bullet(answer, 1)
        ).join(''),
    });

  it('asks each top-level bullet and answers with its nested bullet', async () => {
    const { faces } = await convert(capitalsDocx());

    expect(faces).toEqual(
      CAPITALS.map(([question, answer]) => [
        front(question),
        `<ul><li>${answer}</li></ul>`,
      ])
    );
  });

  it.each([
    ['one bullet', ['Holds other elements']],
    ['several bullets', ['Holds other elements', 'Has no meaning of its own']],
  ])('shows markup typed in a heading as text over %s', async (_, answers) => {
    const { faces } = await convert(
      buildDocx({
        body:
          heading('What does <div> do in R&D pages?') +
          answers.map((answer) => bullet(answer)).join(''),
      })
    );

    expect(faces).toHaveLength(answers.length);
    for (const [name] of faces) {
      expect(name).toContain('What does &lt;div&gt; do in R&amp;D pages?');
    }
  });

  it('keeps quotes and ampersands in a heading as they were', async () => {
    const { faces } = await convert(
      buildDocx({
        body:
          heading(`Who's behind "R&D" & 'QA'?`) + bullet('The product team'),
      })
    );

    expect(faces.map(([name]) => name)).toEqual([
      `<div class='toggle'>Who's behind "R&amp;D" &amp; 'QA'?</div>`,
    ]);
  });

  it('leaves nothing for the Word layout picker to ask about', async () => {
    const { faces, blankBackCount } = await convert(capitalsDocx(), {
      'ask-word-layout': 'true',
    });

    expect(faces).toHaveLength(CAPITALS.length);
    expect(blankBackCount).toBe(0);
  });

  it('keeps deeper levels on the back and plain bullets on their heading cue', async () => {
    const { faces } = await convert(
      buildDocx({
        body:
          heading('Cells') +
          bullet('Cells divide') +
          bullet('What do mitochondria do?') +
          bullet('Make ATP', 1) +
          bullet('Through respiration', 2) +
          bullet('Membranes are bilayers'),
      })
    );

    expect(faces).toEqual([
      [front('Cells — 1/3'), 'Cells divide'],
      [
        front('What do mitochondria do?'),
        '<ul><li>Make ATP<ul><li>Through respiration</li></ul></li></ul>',
      ],
      [front('Cells — 3/3'), 'Membranes are bilayers'],
    ]);
  });

  describe('with a card filter marker in the section heading', () => {
    const twoSections = (marker: string, markedQuestion: string) =>
      buildDocx({
        body:
          heading(`Capitals ${marker}`) +
          bullet(markedQuestion) +
          bullet('Oslo', 1) +
          bullet('Capitals are cities') +
          heading('Cells') +
          bullet('What do mitochondria do?') +
          bullet('Make ATP', 1),
      });
    const capitalOfNorway = 'What is the capital of Norway?';
    const oslo = '<ul><li>Oslo</li></ul>';
    const mitochondria = [
      front('What do mitochondria do?'),
      '<ul><li>Make ATP</li></ul>',
    ];

    it('keeps the cards under a 🍒 heading with cherry-pick on', async () => {
      const { faces } = await convert(twoSections('🍒', capitalOfNorway), {
        cherry: 'true',
      });

      expect(faces).toEqual([
        [front(`${capitalOfNorway} 🍒`), oslo],
        [front('Capitals 🍒 — 2/2'), 'Capitals are cities'],
      ]);
    });

    it('skips the cards under a 🥑 heading with avocado on', async () => {
      const { faces } = await convert(twoSections('🥑', capitalOfNorway), {
        avocado: 'true',
      });

      expect(faces).toEqual([mitochondria]);
    });

    it('does not repeat a marker the question already has', async () => {
      const { faces } = await convert(
        twoSections('🍒', `${capitalOfNorway} 🍒`),
        { cherry: 'true' }
      );

      expect(faces[0]).toEqual([front(`${capitalOfNorway} 🍒`), oslo]);
    });
  });

  describe('with struck-through text', () => {
    const struckQuestion = () =>
      buildDocx({
        body:
          heading('Cells') + struckBullet('biology') + bullet('Make ATP', 1),
      });
    const struckAnswer = () =>
      buildDocx({
        body:
          heading('Cells') +
          bullet('What do mitochondria do?') +
          struckBullet('biology', 1),
      });

    it('keeps the heading cue when the whole question becomes a tag', async () => {
      const { cards, faces } = await convert(struckQuestion());

      expect(faces).toEqual([[front('Cells'), '<ul><li>Make ATP</li></ul>']]);
      expect(cards[0].tags).toEqual(['biology']);
    });

    it('keeps the heading cue when the whole nested list becomes a tag', async () => {
      const { cards, faces } = await convert(struckAnswer(), {
        'ask-word-layout': 'true',
      });

      expect(faces).toEqual([
        [front('Cells'), 'What do mitochondria do?<ul><li></li></ul>'],
      ]);
      expect(cards[0].tags).toEqual(['biology']);
    });

    it('asks a struck-through question with tags off', async () => {
      const { faces } = await convert(struckQuestion(), { tags: 'false' });

      expect(faces).toEqual([
        [front('<del>biology</del>'), '<ul><li>Make ATP</li></ul>'],
      ]);
    });
  });

  describe('with Treat Bold Text as Input on', () => {
    it.each([
      [
        'a bold word',
        docxRun('The ') + docxRun('heart', { bold: true }) + docxRun(' pumps'),
        'The {{type:Input}} pumps',
      ],
      [
        'an all-bold question',
        docxRun('heart', { bold: true }),
        '{{type:Input}}',
      ],
    ])('types %s on the front', async (_name, question, expected) => {
      const { cards } = await convert(
        buildDocx({
          body:
            heading('Organs') +
            docxParagraph(question, { listId: '1' }) +
            bullet('Blood', 1),
        }),
        { 'enable-input': 'true' }
      );

      expect(cards).toHaveLength(1);
      expect(cards[0].name).toBe(front(expected));
      expect(cards[0].answer).toBe('heart');
    });
  });

  it.each(['su', 'a', 'mm', 'sum'])(
    'keeps the back whole for the short question "%s"',
    async (question) => {
      const { faces } = await convert(
        buildDocx({
          body: heading('Latin') + bullet(question) + bullet('Meaning', 1),
        })
      );

      expect(faces).toEqual([[front(question), '<ul><li>Meaning</li></ul>']]);
    }
  );

  it('packages a picture in the question bullet with the front', async () => {
    const { cards } = await convert(
      buildDocx({
        body:
          heading('Bones') +
          docxParagraph(
            docxRun('Name ', { bold: true }) + docxImageRun('img1'),
            { listId: '1' }
          ) +
          bullet('Femur', 1),
        images: [{ id: 'img1', bytes: PNG_BYTES }],
      })
    );

    expect(cards).toHaveLength(1);
    expect(cards[0].name).toMatch(/<strong>Name <\/strong><img src="[^"]+"/);
    expect(cards[0].back).toBe('<ul><li>Femur</li></ul>');
    expect(cards[0].media).toHaveLength(1);
  });

  it('delivers question and answer cards up to the limit of a free account', async () => {
    const { faces } = await convert(capitalsDocx(), {}, 3);

    expect(faces).toEqual(
      CAPITALS.slice(0, 3).map(([question, answer]) => [
        front(question),
        `<ul><li>${answer}</li></ul>`,
      ])
    );
  });

  it('counts one card per question for a Word file in a zip', async () => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const zip = Buffer.from(
      zipSync({ 'notes.docx': new Uint8Array(capitalsDocx()) })
    );

    const { packages } = await getPackagesFromZip(
      zip,
      true,
      new CardOption(CardOption.LoadDefaultOptions()),
      workspace
    );

    expect(
      packages.map(({ cardCount, blankBackCount }) => ({
        cardCount,
        blankBackCount,
      }))
    ).toEqual([{ cardCount: CAPITALS.length, blankBackCount: 0 }]);
  });

  it('hands Claude each question with its nested answer', async () => {
    generateDeckInfo.mockResolvedValueOnce([]);

    await convert(capitalsDocx(), { 'claude-ai-flashcards': 'true' });

    expect(generateDeckInfo).toHaveBeenCalledTimes(1);
    expect(generateDeckInfo.mock.calls[0][0]).toContain(
      '<details><summary>What is the capital of Norway?</summary><ul><li>Oslo</li></ul></details>'
    );
  });

  it('gives a free account that asked for Claude the same question and answer cards', async () => {
    generateDeckInfo.mockClear();

    const { faces } = await convert(
      capitalsDocx(),
      { 'claude-ai-flashcards': 'true' },
      CAPITALS.length
    );

    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(faces).toEqual(
      CAPITALS.map(([question, answer]) => [
        front(question),
        `<ul><li>${answer}</li></ul>`,
      ])
    );
  });

  it('keeps one cloze card per top-level bullet with overlapping cloze on', async () => {
    const { faces } = await convert(capitalsDocx(), {
      'overlapping-cloze': 'show-all',
    });

    expect(faces).toHaveLength(CAPITALS.length);
    expect(faces[0]).toEqual([
      [
        '{{c1::What is the capital of Norway?}}',
        ...CAPITALS.slice(1).map(([question]) => question),
      ].join('<br />'),
      '',
    ]);
  });
});
