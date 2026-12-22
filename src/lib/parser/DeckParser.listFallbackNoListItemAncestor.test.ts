import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

const DEEPEST_ITEM =
  '<li>The {{c1::mitochondria}} make energy <img src="x.png"></li>';

const page = (body: string) =>
  `<!DOCTYPE html><html><head><title>Lists</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;

function wrapped(open: string, close: string, levels: number): string {
  return page(`${open.repeat(levels)}${DEEPEST_ITEM}${close.repeat(levels)}`);
}

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

function cardFronts(html: string): string[] {
  const parser = new DeckParser({
    name: 'Lists.html',
    settings: new CardOption(CardOption.LoadDefaultOptions()),
    files: [{ name: 'Lists.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  return parser.payload.flatMap((deck) => deck.cards.map((card) => card.name));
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
