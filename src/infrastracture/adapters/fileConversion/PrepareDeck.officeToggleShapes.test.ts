import * as xlsx from 'xlsx';

import CardOption from '../../../lib/parser/Settings/CardOption';
import { DeckParser } from '../../../lib/parser/DeckParser';
import Workspace from '../../../lib/parser/WorkSpace';
import { studyNotes } from '../../../test/fakes/studyNotesDocx';
import { convertDocxToHTML } from './convertDocxToHTML';
import { convertXLSXToHTML } from './convertXLSXToHTML';

const ROWS = [
  ['Question one', 'Answer one'],
  ['Question two', 'Answer two'],
  ['Question three', 'Answer three'],
];

function workbook(): Buffer {
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(ROWS), 'Cards');
  return xlsx.write(book, { type: 'buffer', bookType: 'xlsx' });
}

async function cardsFor(html: string) {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'notes.html',
    settings: new CardOption(CardOption.LoadDefaultOptions()),
    files: [{ name: 'notes.html', contents: html }],
    noLimits: true,
    workspace,
  });
  await parser.build(workspace);
  return parser.payload.flatMap((deck) => deck.cards);
}

describe('converted Office files keep one card per toggle', () => {
  it('spreadsheet rows', async () => {
    const cards = await cardsFor(convertXLSXToHTML(workbook(), 'Cards'));

    expect(cards).toHaveLength(ROWS.length);
    expect(cards[1].name).toContain('Question two');
    expect(cards[1].back).toContain('Answer two');
  });

  it('Word study notes', async () => {
    const html = await convertDocxToHTML(studyNotes(), undefined, {
      bulletFanOut: true,
    });
    const toggles = html.split('<details>').length - 1;
    const cards = await cardsFor(html);

    expect(toggles).toBeGreaterThan(1);
    expect(cards).toHaveLength(toggles);
  });
});
