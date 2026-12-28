import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import {
  buildDocx,
  docxParagraph,
  docxRun,
  docxTable,
} from '../../../test/fakes/buildDocx';

const PARAGRAPH_COUNT = 15_000;
const LONG_RUN_MS = 120_000;

const TABLE_ROWS: string[][] = [
  ['Osmosis', 'Water moving across a membrane'],
  ['Diffusion', 'Particles spreading from high to low concentration'],
];

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tableAboveManyParagraphs(rows: string[][]): Buffer {
  const paragraphs = Array.from({ length: PARAGRAPH_COUNT }, (_, index) =>
    docxParagraph(docxRun(`Line ${index}`))
  ).join('');
  return buildDocx({ body: docxTable(rows) + paragraphs });
}

describe('PrepareDeck: a long Word document with a table', () => {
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
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function fronts(contents: Buffer): Promise<string[]> {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name: 'notes.docx',
      files: [{ name: 'notes.docx', contents }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        cloze: 'true',
      }),
      workspace,
      noLimits: true,
    });
    return (result?.deck.flatMap((deck) => deck.cards) ?? []).map((card) =>
      plainText(card.name)
    );
  }

  it(
    'converts every paragraph when the table starts with content',
    async () => {
      const cards = await fronts(tableAboveManyParagraphs(TABLE_ROWS));
      expect(cards).toHaveLength(PARAGRAPH_COUNT + TABLE_ROWS.length * 2);
      expect(cards[cards.length - 1]).toBe(`Line ${PARAGRAPH_COUNT - 1}`);
    },
    LONG_RUN_MS
  );

  it(
    'converts every paragraph when the table starts with the field names',
    async () => {
      const rows = [['Term', 'Definition'], ...TABLE_ROWS];
      const cards = await fronts(tableAboveManyParagraphs(rows));
      expect(cards).toHaveLength(PARAGRAPH_COUNT + rows.length * 2);
      expect(cards[cards.length - 1]).toBe(`Line ${PARAGRAPH_COUNT - 1}`);
    },
    LONG_RUN_MS
  );
});
