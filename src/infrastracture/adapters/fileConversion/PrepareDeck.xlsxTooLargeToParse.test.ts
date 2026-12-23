import { vi } from 'vitest';
import fs from 'node:fs';
import * as XLSX from 'xlsx';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { HtmlTooLargeToParseError } from '../../../lib/parser/htmlTooLargeToParse';
import { setupTests } from '../../../test/configure-jest';

const LINE_BREAKS_A_CELL_HOLDS = 30_000;

function spreadsheetOfCardsWithLineBreaks(
  cardCount: number,
  lineBreaksOnEachBack: number
): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(
      Array.from({ length: cardCount }, (_, index) => [
        `question ${index}`,
        `answer${'\n'.repeat(lineBreaksOnEachBack)}${index}`,
      ])
    ),
    'Sheet1'
  );
  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
    compression: true,
  });
}

describe('PrepareDeck: a spreadsheet whose page is too large to parse', () => {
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

  function prepare(contents: Buffer) {
    return PrepareDeck({
      name: 'cards.xlsx',
      files: [{ name: 'cards.xlsx', contents }],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: true,
      workspace,
    });
  }

  it('refuses a converted page whose line breaks build too many elements', async () => {
    await expect(
      prepare(spreadsheetOfCardsWithLineBreaks(40, LINE_BREAKS_A_CELL_HOLDS))
    ).rejects.toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it('still converts a spreadsheet whose line breaks fit', async () => {
    const result = await prepare(
      spreadsheetOfCardsWithLineBreaks(4, LINE_BREAKS_A_CELL_HOLDS)
    );

    expect(result?.cardCount).toBe(4);
  });
});
