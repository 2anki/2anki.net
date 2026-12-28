import fs from 'node:fs';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

const workspaces: Workspace[] = [];

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

afterEach(() => {
  for (const used of workspaces.splice(0)) {
    fs.rmSync(used.location, { recursive: true, force: true });
  }
});

function uploadedPage(body: string): string {
  return `<html><head><title>Notes</title></head><body>${body}</body></html>`;
}

function notionExportPage(body: string): string {
  return `<!DOCTYPE html><html><head><title>Notes</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fronts(
  html: string,
  options: Record<string, string> = {}
): Promise<string[]> {
  const workspace = new Workspace(true, 'fs');
  workspaces.push(workspace);
  const parser = new DeckParser({
    name: 'notes.html',
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      ...options,
    }),
    files: [{ name: 'notes.html', contents: html }],
    noLimits: true,
    workspace,
  });
  await parser.writeDeckInfo(workspace);
  expect(parser.parsePathSignature()).toBe('unclassified');
  return parser.payload
    .flatMap((deck) => deck.cards)
    .map((card) => plainText(card.name));
}

const numberedItemsWithParagraphs = [
  '<ol><li>Define osmosis</li></ol><p>Water moving across a membrane</p>',
  '<ol><li>Name the powerhouse of the cell</li></ol><p>The mitochondrion</p>',
  '<ol><li>State the function of ribosomes</li></ol><p>Protein synthesis</p>',
].join('');

const NUMBERED_IN_ORDER = [
  'Define osmosis',
  'Water moving across a membrane',
  'Name the powerhouse of the cell',
  'The mitochondrion',
  'State the function of ribosomes',
  'Protein synthesis',
];

describe('the unclassified fallback keeps list items and paragraphs in document order', () => {
  it('puts each paragraph after the numbered item above it in an uploaded page', async () => {
    expect(await fronts(uploadedPage(numberedItemsWithParagraphs))).toEqual(
      NUMBERED_IN_ORDER
    );
  });

  it('puts each paragraph after the numbered item above it in a Notion export', async () => {
    const body = [
      '<ol class="numbered-list" start="1"><li>Define osmosis</li></ol><p class="">Water moving across a membrane</p>',
      '<ol class="numbered-list" start="2"><li>Name the powerhouse of the cell</li></ol><p class="">The mitochondrion</p>',
      '<ol class="numbered-list" start="3"><li>State the function of ribosomes</li></ol><p class="">Protein synthesis</p>',
    ].join('');
    expect(await fronts(notionExportPage(body))).toEqual(NUMBERED_IN_ORDER);
  });

  it('keeps a numbered list that comes before a bulleted list first', async () => {
    const body =
      '<ol><li>First numbered step</li></ol><p>A note between the lists</p><ul><li>A bullet after the step</li></ul>';
    expect(await fronts(uploadedPage(body))).toEqual([
      'First numbered step',
      'A note between the lists',
      'A bullet after the step',
    ]);
  });

  it('keeps cloze lines in document order', async () => {
    const body =
      '<ul><li>The {{c1::heart}} pumps blood</li></ul><p>The {{c1::lungs}} hold air</p><ul><li>The {{c1::liver}} filters blood</li></ul>';
    expect(await fronts(uploadedPage(body))).toEqual([
      'The {{c1::heart}} pumps blood',
      'The {{c1::lungs}} hold air',
      'The {{c1::liver}} filters blood',
    ]);
  });
});

describe('the unclassified fallback keeps the order a page already had', () => {
  it('keeps a page of bullets only in order', async () => {
    const body =
      '<ul><li>First fact about cells</li><li>Second fact about cells</li><li>Third fact about cells</li></ul>';
    expect(await fronts(uploadedPage(body))).toEqual([
      'First fact about cells',
      'Second fact about cells',
      'Third fact about cells',
    ]);
  });

  it('keeps a page of paragraphs only in order', async () => {
    const body =
      '<p>The heart has four chambers.</p><p>The right side pumps blood to the lungs.</p><p>Valves stop blood flowing backwards.</p>';
    expect(await fronts(uploadedPage(body))).toEqual([
      'The heart has four chambers.',
      'The right side pumps blood to the lungs.',
      'Valves stop blood flowing backwards.',
    ]);
  });

  it('keeps a bullet list before the paragraphs under it', async () => {
    const body =
      '<ul><li>First fact about cells</li><li>Second fact about cells</li></ul><p>A closing remark about cells.</p>';
    expect(await fronts(uploadedPage(body))).toEqual([
      'First fact about cells',
      'Second fact about cells',
      'A closing remark about cells.',
    ]);
  });

  it('keeps the numbers of a Notion export whose empty description sits above the list', async () => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const html = `<!DOCTYPE html><html><head><title>Planets</title></head><body><article class="page sans"><header><h1 class="page-title">Planets</h1><p class="page-description"></p></header><div class="page-body"><ol class="numbered-list" start="1"><li>Mercury</li></ol><ol class="numbered-list" start="2"><li>Venus</li></ol></div></article></body></html>`;
    const parser = new DeckParser({
      name: 'planets.html',
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      files: [{ name: 'planets.html', contents: html }],
      noLimits: true,
      workspace,
    });
    await parser.writeDeckInfo(workspace);
    expect(
      parser.payload
        .flatMap((deck) => deck.cards)
        .map((card) => [card.name, card.number])
    ).toEqual([
      ['Mercury', 0],
      ['Venus', 1],
    ]);
  });

  it('keeps a paragraph inside a list item right after its item', async () => {
    const body =
      '<ul><li><p>Mitochondria make energy</p></li></ul><p>Ribosomes make protein</p>';
    expect(await fronts(uploadedPage(body))).toEqual([
      'Mitochondria make energy',
      'Mitochondria make energy',
      'Ribosomes make protein',
    ]);
  });
});
