import { vi, type Mock } from 'vitest';
import fs from 'node:fs';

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

import { PrepareDeck } from './PrepareDeck';
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import {
  buildDocx,
  docxParagraph,
  docxRun,
  docxTable,
} from '../../../test/fakes/buildDocx';
import { WordLayoutChoiceError } from '../../../lib/upload/wordLayoutChoice';

const generateDeckInfo = generateDeckInfoImport as unknown as Mock;

const NUMBERED_LIST = '2';

const PROMPTS_AND_ANSWERS: readonly (readonly [string, string])[] = [
  ['Define osmosis', 'Water moving across a membrane'],
  ['Name the powerhouse of the cell', 'The mitochondrion'],
  ['State the function of ribosomes', 'Protein synthesis'],
  ['Give the site of photosynthesis', 'The chloroplast'],
];

const TABLE_ROWS: string[][] = [
  ['Osmosis', 'Water moving across a membrane'],
  ['Diffusion', 'Particles spreading from high to low concentration'],
  ['Active transport', 'Movement that uses ATP'],
];

function numberedPromptsWithAnswersBelow(): Buffer {
  return buildDocx({
    body: PROMPTS_AND_ANSWERS.map(
      ([prompt, answer]) =>
        docxParagraph(docxRun(prompt), { listId: NUMBERED_LIST }) +
        docxParagraph(docxRun(answer))
    ).join(''),
  });
}

function tableMarkedWithRepeatHeaderRow(rows: string[][]): string {
  const [header, ...body] = rows;
  const row = (cells: string[], properties: string) =>
    `<w:tr>${properties}${cells.map((cell) => `<w:tc>${docxParagraph(docxRun(cell))}</w:tc>`).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr>${row(header, '<w:trPr><w:tblHeader/></w:trPr>')}${body.map((cells) => row(cells, '')).join('')}</w:tbl>`;
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function paragraph(text: string): string {
  return `<p>${text}</p>`;
}

describe('PrepareDeck: Word card order and table header rows', () => {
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

  beforeEach(() => {
    setupTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function convert(
    contents: Buffer,
    options: Record<string, string> = {},
    access: { noLimits: boolean; cardLimit?: number } = { noLimits: true }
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
      workspace,
      ...access,
    });
    const cards = result?.deck.flatMap((deck) => deck.cards) ?? [];
    return {
      fronts: cards.map((card) => plainText(card.name)),
      faces: cards.map((card) => [card.name, card.back]),
      wordLayout: result?.wordLayout,
    };
  }

  describe('a numbered list with the answer as the paragraph below each item', () => {
    const inDocumentOrder = PROMPTS_AND_ANSWERS.flat();

    it('keeps the cards in the order of the document', async () => {
      const { fronts } = await convert(numberedPromptsWithAnswersBelow());
      expect(fronts).toEqual(inDocumentOrder);
    });

    it('keeps the order when the deck is downloaded as it is', async () => {
      const { fronts, wordLayout } = await convert(
        numberedPromptsWithAnswersBelow(),
        { 'word-layout': 'as-is' }
      );
      expect(wordLayout).toEqual({ layout: 'as-is', source: 'picked' });
      expect(fronts).toEqual(inDocumentOrder);
    });

    it('keeps the first cards of the document under a card limit', async () => {
      const { fronts } = await convert(
        numberedPromptsWithAnswersBelow(),
        {},
        { noLimits: false, cardLimit: 4 }
      );
      expect(fronts).toEqual(inDocumentOrder.slice(0, 4));
    });

    it('keeps the order when Claude is asked for but comes back empty', async () => {
      generateDeckInfo.mockResolvedValueOnce([]);
      const { fronts } = await convert(numberedPromptsWithAnswersBelow(), {
        'claude-ai-flashcards': 'true',
      });
      expect(generateDeckInfo).toHaveBeenCalledTimes(1);
      expect(fronts).toEqual(inDocumentOrder);
    });

    it('still pairs each item with its answer when next line is picked', async () => {
      const { faces } = await convert(numberedPromptsWithAnswersBelow(), {
        'rescue-rule': 'next-line',
      });
      expect(faces.map(([front, back]) => [plainText(front), back])).toEqual(
        PROMPTS_AND_ANSWERS.map(([prompt, answer]) => [
          prompt,
          paragraph(answer),
        ])
      );
    });
  });

  describe('a two-column table whose first row names the columns', () => {
    const tableCards = TABLE_ROWS.map(([front, back]) => [
      paragraph(front),
      paragraph(back),
    ]);

    it.each([
      ['Term', 'Definition'],
      ['Question', 'Answer'],
      ['Front', 'Back'],
      ['Frage', 'Antwort'],
    ])('drops an unmarked %s | %s row', async (front, back) => {
      const document = buildDocx({
        body: docxTable([[front, back], ...TABLE_ROWS]),
      });
      const { faces } = await convert(document);
      expect(faces).toEqual(tableCards);
    });

    it('drops it the same way when the picker is asked for', async () => {
      const document = buildDocx({
        body: docxTable([['Term', 'Definition'], ...TABLE_ROWS]),
      });
      const attempt = await convert(document, {
        'ask-word-layout': 'true',
      }).catch((thrown: unknown) => thrown);
      expect(attempt).not.toBeInstanceOf(WordLayoutChoiceError);
      expect(attempt).toMatchObject({ faces: tableCards });
    });

    it('drops a row Word marked as a header row as before', async () => {
      const document = buildDocx({
        body: tableMarkedWithRepeatHeaderRow([
          ['Term', 'Definition'],
          ...TABLE_ROWS,
        ]),
      });
      const { faces } = await convert(document);
      expect(faces).toEqual(tableCards);
    });

    it('keeps a first row of real content', async () => {
      const document = buildDocx({ body: docxTable(TABLE_ROWS) });
      const { faces } = await convert(document);
      expect(faces).toEqual(tableCards);
    });

    it('keeps a first row that only looks like a label', async () => {
      const rows = [['Definition', 'The meaning of a word'], ...TABLE_ROWS];
      const document = buildDocx({ body: docxTable(rows) });
      const { faces } = await convert(document);
      expect(faces).toEqual(
        rows.map(([front, back]) => [paragraph(front), paragraph(back)])
      );
    });

    it('sends Claude the table as Word wrote it', async () => {
      generateDeckInfo.mockResolvedValueOnce([]);
      const document = buildDocx({
        body: docxTable([['Term', 'Definition'], ...TABLE_ROWS]),
      });
      const { faces } = await convert(document, {
        'claude-ai-flashcards': 'true',
      });
      expect(generateDeckInfo).toHaveBeenCalledTimes(1);
      const sent = String(generateDeckInfo.mock.calls[0][0]);
      expect(sent).toContain('<td><p>Term</p></td>');
      expect(sent).not.toContain('<th>');
      expect(faces).toEqual(tableCards);
    });
  });
});
