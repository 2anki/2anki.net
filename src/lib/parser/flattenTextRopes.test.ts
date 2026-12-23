import * as cheerio from 'cheerio';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { flattenTextRopes } from './flattenTextRopes';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

function heldHeapBytes(): number {
  collectGarbage();
  collectGarbage();
  return process.memoryUsage().heapUsed;
}

function prosePage(paragraphs: number): string {
  const sentence = 'A plain sentence of prose for a study page. '.repeat(40);
  return `<html><body>${`<p>${sentence}</p>`.repeat(paragraphs)}</body></html>`;
}

describe('flattenTextRopes', () => {
  it('frees most of the heap parse5 holds for the text of a page', () => {
    const html = prosePage(2_500);
    const before = heldHeapBytes();
    const dom = cheerio.load(html);
    const loaded = heldHeapBytes() - before;

    flattenTextRopes(dom.root()[0]);
    const flattened = heldHeapBytes() - before;

    expect(loaded).toBeGreaterThan(html.length * 8);
    expect(flattened).toBeLessThan(loaded / 2);
    expect(dom('p').length).toBe(2_500);
  });

  it('leaves the text and markup of the page as they were', () => {
    const html =
      '<html><head></head><body><p>One <b>bold</b> line, &amp; more</p><!-- note --><ul><li>Two</li></ul></body></html>';
    const dom = cheerio.load(html);
    const before = dom.html();

    flattenTextRopes(dom.root()[0]);

    expect(dom.html()).toBe(before);
    expect(dom('p').text()).toBe('One bold line, & more');
  });
});
