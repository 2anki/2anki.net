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

async function freeUserOverTheLimit(html: string, cardLimit: number) {
  const workspace = new Workspace(true, 'fs');
  workspaces.push(workspace);
  const parser = new DeckParser({
    name: 'notes.html',
    settings: new CardOption(CardOption.LoadDefaultOptions()),
    files: [{ name: 'notes.html', contents: html }],
    noLimits: false,
    cardLimit,
    workspace,
  });
  await parser.writeDeckInfo(workspace);
  expect(parser.parsePathSignature()).toBe('unclassified');
  return {
    fronts: parser.payload
      .flatMap((deck) => deck.cards)
      .map((card) => plainText(card.name)),
    heldBack: parser.cardsHeldBack,
    leftOut: parser.cardsLeftOut,
  };
}

const uploadedBody = [
  '<p>Cells are the unit of life</p>',
  '<ul><li>Mitochondria make energy</li></ul>',
  '<p>Ribosomes make protein</p>',
  '<ol><li>Define osmosis</li></ol>',
  '<p>Water moving across a membrane</p>',
  '<ul><li>The nucleus holds DNA</li></ul>',
].join('');

const notionBody = [
  '<p class="">Cells are the unit of life</p>',
  '<ul class="bulleted-list"><li style="list-style-type:disc">Mitochondria make energy</li></ul>',
  '<p class="">Ribosomes make protein</p>',
  '<ol class="numbered-list" start="1"><li>Define osmosis</li></ol>',
  '<p class="">Water moving across a membrane</p>',
  '<ul class="bulleted-list"><li style="list-style-type:disc">The nucleus holds DNA</li></ul>',
].join('');

const FIRST_FOUR_IN_DOCUMENT_ORDER = [
  'Cells are the unit of life',
  'Mitochondria make energy',
  'Ribosomes make protein',
  'Define osmosis',
];

describe('a free user over the card limit keeps the first cards of the page in document order', () => {
  it.each([
    ['an uploaded HTML page', uploadedPage(uploadedBody)],
    ['a Notion export', notionExportPage(notionBody)],
  ])('%s', async (_source, html) => {
    expect(await freeUserOverTheLimit(html, 4)).toEqual({
      fronts: FIRST_FOUR_IN_DOCUMENT_ORDER,
      heldBack: 0,
      leftOut: 2,
    });
  });
});
