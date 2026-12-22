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

describe('a card front that is only a wrapped embedded object', () => {
  it.each([
    ['term', `<p>${OBJECT_IN_SPAN} :: powerhouse</p>`, 'powerhouse'],
    ['Q:', `<p>Q: ${OBJECT_IN_SPAN}</p><p>A: a pdf</p>`, 'a pdf'],
  ])('keeps the object as the %s front', (_label, body, back) => {
    expect(guessedCards(body)).toEqual([[OBJECT_IN_SPAN, back]]);
  });
});
