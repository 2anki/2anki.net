import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';

import { detachedOutermostToggles } from './detachedOutermostToggles';

const LIVE_CHAIN =
  '<details class="toggle"><summary>A</summary><details class="toggle"><summary>B</summary><details class="toggle"><summary>C</summary></details></details></details>';

function load(html: string) {
  const dom = cheerio.load(html);
  return { dom, root: dom.root()[0] };
}

function summaries(dom: cheerio.CheerioAPI, toggles: Element[]): string[] {
  return toggles.map((toggle) =>
    dom(toggle).children('summary').first().text()
  );
}

describe('detachedOutermostToggles', () => {
  it('skips toggles that are still in the document', () => {
    const { dom, root } = load(LIVE_CHAIN);
    expect(detachedOutermostToggles(root, dom('.toggle').toArray())).toEqual(
      []
    );
  });

  it('keeps a wrapper built outside the document', () => {
    const { dom, root } = load(LIVE_CHAIN);
    const wrapper = dom('<ul class="toggle"><li></li></ul>');
    wrapper.find('li').append('<details><summary>Bare</summary></details>');
    expect(
      detachedOutermostToggles(root, [
        ...dom('.toggle').toArray(),
        wrapper[0] as Element,
      ])
    ).toEqual([wrapper[0]]);
  });

  it('keeps only the outermost of nested detached toggles', () => {
    const { dom, root } = load('<p>page</p>');
    const detached = dom(LIVE_CHAIN).filter('details');
    const nested = [detached[0], ...dom(detached).find('.toggle').toArray()];
    const found = detachedOutermostToggles(root, nested as Element[]);
    expect(summaries(dom, found)).toEqual(['A']);
  });

  it('keeps separate detached wrappers that each hold nested toggles', () => {
    const { dom, root } = load('<p>page</p>');
    const first = dom(LIVE_CHAIN).filter('details');
    const second = dom(LIVE_CHAIN.replace('>A<', '>X<')).filter('details');
    const all = [first, second].flatMap((wrapper) => [
      wrapper[0],
      ...wrapper.find('.toggle').toArray(),
    ]) as Element[];
    expect(summaries(dom, detachedOutermostToggles(root, all))).toEqual([
      'A',
      'X',
    ]);
  });
});
