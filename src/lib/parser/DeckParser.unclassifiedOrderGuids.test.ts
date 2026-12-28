import fs from 'node:fs';

import { setupTests } from '../../test/configure-jest';
import { extractApkg } from '../../services/ApkgPreviewService/extractApkg';
import { parseCollection } from '../../services/ApkgPreviewService/parseCollection';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

const BUILD_TIMEOUT_MS = 60_000;

const workspaces: Workspace[] = [];

beforeEach(() => setupTests());

afterEach(() => {
  for (const used of workspaces.splice(0)) {
    fs.rmSync(used.location, { recursive: true, force: true });
  }
});

function notionExportPage(blocks: string[]): string {
  return `<!DOCTYPE html><html><head><title>Notes</title></head><body><article class="page sans"><div class="page-body">${blocks.join('')}</div></article></body></html>`;
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const bullet = (text: string) =>
  `<ul class="bulleted-list"><li style="list-style-type:disc">${text}</li></ul>`;
const numbered = (text: string, start: number) =>
  `<ol class="numbered-list" start="${start}"><li>${text}</li></ol>`;
const paragraph = (text: string) => `<p class="">${text}</p>`;

const asWritten = [
  paragraph('Cells are the unit of life'),
  bullet('Mitochondria make energy'),
  numbered('Define osmosis', 1),
  paragraph('Water moving across a membrane'),
  bullet('The nucleus holds DNA'),
  numbered('Name the powerhouse of the cell', 2),
  paragraph('The mitochondrion'),
];

const inTheOrderMainGaveTheCards = [
  bullet('Mitochondria make energy'),
  bullet('The nucleus holds DNA'),
  numbered('Define osmosis', 1),
  numbered('Name the powerhouse of the cell', 2),
  paragraph('Cells are the unit of life'),
  paragraph('Water moving across a membrane'),
  paragraph('The mitochondrion'),
];

async function packagedNotes(html: string) {
  const workspace = new Workspace(true, 'fs');
  workspaces.push(workspace);
  const parser = new DeckParser({
    name: 'Notes.html',
    settings: new CardOption(CardOption.LoadDefaultOptions()),
    files: [{ name: 'Notes.html', contents: html }],
    noLimits: true,
    workspace,
  });
  const archive = await extractApkg(await parser.build(workspace));
  expect(parser.parsePathSignature()).toBe('unclassified');
  const notes = [
    ...parseCollection(archive.collectionBuffer, null).notes.values(),
  ];
  return {
    fronts: parser.payload
      .flatMap((deck) => deck.cards)
      .map((card) => plainText(card.name)),
    guids: notes.map((note) => note.guid ?? '').sort(),
  };
}

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

describeWithPython(
  'a Notion export whose cards now come in document order',
  () => {
    it(
      'packages the same guids as when its cards came lists first',
      async () => {
        const documentOrder = await packagedNotes(notionExportPage(asWritten));
        const mainOrder = await packagedNotes(
          notionExportPage(inTheOrderMainGaveTheCards)
        );

        expect(documentOrder.fronts).not.toEqual(mainOrder.fronts);
        expect(mainOrder.fronts).toEqual(
          inTheOrderMainGaveTheCards.map(plainText)
        );
        expect(documentOrder.guids).toHaveLength(asWritten.length);
        expect(new Set(documentOrder.guids).size).toBe(asWritten.length);
        expect(documentOrder.guids).toEqual(mainOrder.guids);
      },
      BUILD_TIMEOUT_MS
    );
  }
);
