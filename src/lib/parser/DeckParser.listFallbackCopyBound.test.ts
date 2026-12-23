import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Note from './Note';
import Workspace from './WorkSpace';

const PAYLOAD = 'PAYLOAD {{c1::x}}';

const page = (body: string) =>
  `<!DOCTYPE html><html><head><title>Lists</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;

function listsThenMenus(lists: number, menus: number): string {
  return page(
    '<ul>'.repeat(lists - 1) +
      '<ul><li>a' +
      '<menu><li>m'.repeat(menus) +
      `<p>${PAYLOAD}</p>` +
      '</li></menu>'.repeat(menus) +
      '</li></ul>' +
      '</ul>'.repeat(lists - 1)
  );
}

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

afterEach(() => {
  vi.restoreAllMocks();
});

function fallbackCardsCarryingPayload(html: string): number {
  const fallback = vi.spyOn(
    DeckParser.prototype as unknown as {
      extractCardsFromLists: (...args: unknown[]) => Note[];
    },
    'extractCardsFromLists'
  );
  new DeckParser({
    name: 'Lists.html',
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      cherry: 'true',
    }),
    files: [{ name: 'Lists.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  return fallback.mock.results
    .flatMap((result) => result.value as Note[])
    .filter((note) => note.name.includes('PAYLOAD')).length;
}

describe('copies of one subtree in the list fallback', () => {
  it.each([31, 60])(
    'reach 32 lists times 32 items for 32 lists around %i menu items',
    (menus) => {
      expect(fallbackCardsCarryingPayload(listsThenMenus(32, menus))).toBe(
        1024
      );
    }
  );
});
