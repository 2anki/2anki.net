import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';

import { setupTests } from '../../../test/configure-jest';
import { induceCardsFromDom, sliceElementHtml } from './induceCardsFromDom';

beforeEach(() => setupTests());

const OBJECT_IN_SPAN = '<span><object data="f.pdf"></object></span>';

describe('an embedded object left alone in an inline wrapper', () => {
  it('keeps the wrapper when the slice leaves no text around the object', () => {
    const marker = 'Answer: ';
    const dom = cheerio.load(`<p id="root">${marker}${OBJECT_IN_SPAN}</p>`);
    const root = dom('#root').get(0) as Element;
    expect(sliceElementHtml(dom, root, marker.length, marker.length)).toBe(
      OBJECT_IN_SPAN
    );
  });

  it('gives a guessed Q: and A: card the object as its back', () => {
    const dom = cheerio.load(
      `<html><body><div class="page-body"><p>Q: Which organelle makes energy?</p><p>A: ${OBJECT_IN_SPAN}</p></div></body></html>`
    );
    const cards = induceCardsFromDom(dom, 'guess');
    expect(cards.map((card) => [card.name, card.back])).toEqual([
      ['Which organelle makes energy?', OBJECT_IN_SPAN],
    ]);
  });
});
