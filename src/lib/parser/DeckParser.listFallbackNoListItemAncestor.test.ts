import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Note from './Note';
import Workspace from './WorkSpace';

const DEEPEST_ITEM =
  '<li>The {{c1::mitochondria}} make energy <img src="x.png"></li>';

const DEEP_TEXT = 'DEEPTEXT {{c1::ribosome}}';

const page = (body: string) =>
  `<!DOCTYPE html><html><head><title>Lists</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;

function wrapped(open: string, close: string, levels: number): string {
  return page(`${open.repeat(levels)}${DEEPEST_ITEM}${close.repeat(levels)}`);
}

function listsInsideBareItem(levels: number): string {
  return `<li>outer${'<ul>'.repeat(levels)}<li>${DEEP_TEXT}</li>${'</ul>'.repeat(levels)}</li>`;
}

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

afterEach(() => {
  vi.restoreAllMocks();
});

function parse(html: string): { fronts: string[]; fallbackCards: Note[] } {
  const fallback = vi.spyOn(
    DeckParser.prototype as unknown as {
      extractCardsFromLists: (...args: unknown[]) => Note[];
    },
    'extractCardsFromLists'
  );
  const parser = new DeckParser({
    name: 'Lists.html',
    settings: new CardOption(CardOption.LoadDefaultOptions()),
    files: [{ name: 'Lists.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  return {
    fronts: parser.payload.flatMap((deck) =>
      deck.cards.map((card) => card.name)
    ),
    fallbackCards: fallback.mock.results.flatMap(
      (result) => result.value as Note[]
    ),
  };
}

function cardFronts(html: string): string[] {
  return parse(html).fronts;
}

describe('an item past the list depth cap with no list item above it', () => {
  it.each([
    ['40 nested lists', wrapped('<ul>', '</ul>', 40)],
    ['33 nested lists', wrapped('<ul>', '</ul>', 33)],
    ['40 lists each behind a wrapper', wrapped('<ul><div>', '</div></ul>', 40)],
  ])('keeps its text, cloze and image in one card under %s', (_name, html) => {
    const fronts = cardFronts(html);

    expect(fronts).toHaveLength(1);
    expect(fronts[0]).toContain('The {{c1::mitochondria}} make energy');
    expect(fronts[0]).toMatch(/<img[^>]*x\.png/);
  });

  it('still gives an item at depth 32 one card per enclosing list, as main does', () => {
    expect(cardFronts(wrapped('<ul>', '</ul>', 32))).toHaveLength(32);
  });
});

describe('deep lists inside a list item that makes no card', () => {
  it.each([
    ['33 lists inside an item in no list', page(listsInsideBareItem(33)), 1],
    ['40 lists inside an item in no list', page(listsInsideBareItem(40)), 1],
    [
      '40 lists inside an item in no list behind a div',
      page(`<div>${listsInsideBareItem(40)}</div>`),
      1,
    ],
    [
      'one list under 33 items that sit in no list',
      page(
        `${'<li>s<section>'.repeat(33)}<ul><li>${DEEP_TEXT}</li></ul>${'</section></li>'.repeat(33)}`
      ),
      1,
    ],
    ['32 lists inside an item in no list', page(listsInsideBareItem(32)), 32],
  ])(
    'keeps the deep text in a card under %s',
    (_name, html, expectedFallbackCards) => {
      const { fronts, fallbackCards } = parse(html);

      expect(fallbackCards).toHaveLength(expectedFallbackCards);
      expect(fallbackCards.every((card) => card.name.includes(DEEP_TEXT))).toBe(
        true
      );
      expect(fronts.some((front) => front.includes(DEEP_TEXT))).toBe(true);
    }
  );
});
