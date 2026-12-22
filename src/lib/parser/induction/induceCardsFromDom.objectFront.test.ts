import * as cheerio from 'cheerio';

import { setupTests } from '../../../test/configure-jest';
import { induceCardsFromDom } from './induceCardsFromDom';

beforeEach(() => setupTests());

const OBJECT_IN_SPAN = '<span><object data="f.pdf"></object></span>';

function guessedCards(body: string): [string, string][] {
  const dom = cheerio.load(
    `<html><body><div class="page-body">${body}</div></body></html>`
  );
  return induceCardsFromDom(dom, 'guess').map((card) => [card.name, card.back]);
}

describe('a wrapped embedded object beside the text of a card front', () => {
  it('keeps the object off the front when it is the whole definition', () => {
    expect(guessedCards(`<p>Mitochondria :: ${OBJECT_IN_SPAN}</p>`)).toEqual([
      ['Mitochondria', OBJECT_IN_SPAN],
    ]);
  });

  it('leaves the term front as it was when the object leads the paragraph', () => {
    expect(
      guessedCards(`<p>${OBJECT_IN_SPAN} Mitochondria :: powerhouse</p>`)
    ).toEqual([['Mitochondria', 'powerhouse']]);
  });

  it('leaves the Q: front as it was when the object trails the question', () => {
    expect(
      guessedCards(`<p>Q: What is this? ${OBJECT_IN_SPAN}</p><p>A: a pdf</p>`)
    ).toEqual([['What is this?', 'a pdf']]);
  });
});
