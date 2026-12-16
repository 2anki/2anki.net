import { vi } from 'vitest';
import fs from 'node:fs';
import * as XLSX from 'xlsx';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';

const LAST_SHEET_ROW = 1048576;

function spreadsheetDeclaredToLastRow(cardCount: number): Buffer {
  const worksheet = XLSX.utils.aoa_to_sheet([
    ['front', 'back'],
    ...Array.from({ length: cardCount }, (_, index) => [
      `question ${index}`,
      `answer ${index}`,
    ]),
  ]);
  worksheet['!ref'] = `A1:B${LAST_SHEET_ROW}`;
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
    compression: true,
  });
}

describe('PrepareDeck: a spreadsheet whose declared range runs to the last row', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  let workspace: Workspace;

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
    workspace = new Workspace(true, 'fs');
  });

  afterEach(() => {
    fs.rmSync(workspace.location, { recursive: true, force: true });
  });

  it('builds a deck of its filled rows', async () => {
    const result = await PrepareDeck({
      name: 'cards.xlsx',
      files: [
        { name: 'cards.xlsx', contents: spreadsheetDeclaredToLastRow(88) },
      ],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: true,
      workspace,
    });

    expect(result?.cardCount).toBe(88);
    expect(result?.deck[0].cards[0].back).toContain('answer 0');
  });

  it('keeps the cards on both sides of blank rows', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ['hola', 'hello'],
        [],
        [],
        ['adios', 'goodbye'],
      ]),
      'Sheet1'
    );
    const result = await PrepareDeck({
      name: 'gaps.xlsx',
      files: [
        {
          name: 'gaps.xlsx',
          contents: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        },
      ],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: true,
      workspace,
    });

    expect(result?.cardCount).toBe(2);
    expect(result?.deck[0].cards.map((card) => card.name)).toEqual([
      expect.stringContaining('hola'),
      expect.stringContaining('adios'),
    ]);
  });
});
